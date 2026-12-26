-- TEST only. Opt-in ordered forwarding for new member bookings.
-- A missing preference means off. No lane activation, audience change,
-- historical replay or change to the member's booking/notification flow.
-- The existing per-shop quota and shared phone lease remain authoritative.

create table platform_private.mobilerun_force_room_settings (
 tenant_id uuid primary key references platform_private.tenants(id) on delete cascade,
 enabled boolean not null default false,
 revision uuid not null default gen_random_uuid()
);
alter table platform_private.mobilerun_force_room_settings enable row level security;
revoke all on platform_private.mobilerun_force_room_settings from public,anon,authenticated,service_role;

alter table platform_private.mobilerun_booking_relay_jobs
 add column pending_room_cancel jsonb,
 add column paired_original_id uuid,
 add column stop_review_pending boolean not null default false,
 add column review_terminal_status text,
 add column review_lease uuid,
 add column review_device_cycle uuid,
 add column review_cancel_version timestamptz,
 add constraint mobilerun_review_proof_complete check (
  (review_terminal_status is null and review_lease is null and review_device_cycle is null)
  or (review_terminal_status is not null and review_terminal_status in ('completed','failed','cancelled')
   and review_lease is not null and review_device_cycle is not null and provider_task_id is not null)
 ),
 drop constraint mobilerun_booking_relay_jobs_quota_state_check,
 add constraint mobilerun_booking_relay_jobs_quota_state_check
  check(quota_state in ('reserved','charged','released','included')),
 add constraint mobilerun_pair_direction check(
  (pending_room_cancel is null or (event_kind='created' and destination_id is not null
   and jsonb_typeof(pending_room_cancel)='object' and pending_room_cancel ?& array['version','payload','credit']
   and pending_room_cancel->>'credit' is not null and pending_room_cancel->>'credit' in ('reserved','included','unlimited')))
  and (paired_original_id is null or (event_kind='cancelled' and destination_id is not null and not acceptance_only))
  and (quota_state is distinct from 'included' or paired_original_id is not null));
comment on column platform_private.mobilerun_booking_relay_jobs.paired_original_id is
 'Exact same-room creation receipt. Included cancellations share only that charged receipt.';

create index mobilerun_review_origin_lease on platform_private.mobilerun_booking_relay_jobs(review_lease)
 where review_lease is not null and status='review';

-- Show only the count for the current dedicated route. A one-off booking grant
-- is not proof that a room can receive a future booking. No quota is spent here.
create function platform_private.mobilerun_force_room_view(p_tenant uuid)
returns jsonb language sql volatile set search_path='' as $$
 select jsonb_build_object('enabled',coalesce(s.enabled,false),'revision',s.revision,
  'eligibleRooms',case when l.enabled and t.status='active' and (t.expires_at is null or t.expires_at>clock_timestamp())
   then (select count(*) from platform_private.mobilerun_destination_targets(t.id) d
    where d.route_mode='dedicated' and platform_private.mobilerun_current_contact_grant(
      t.id,d.destination_id,d.route_epoch,null,clock_timestamp()))
   else 0 end)
 from platform_private.tenants t
 left join platform_private.mobilerun_force_room_settings s on s.tenant_id=t.id
 left join platform_private.mobilerun_booking_relay_lanes l on l.tenant_id=t.id
 where t.id=p_tenant
$$;
revoke all on function platform_private.mobilerun_force_room_view(uuid) from public,anon,authenticated,service_role;

-- Reuse the existing quota read (including root and tenant checks) in a single
-- service call. The original quota RPC and merchant usage response stay intact.
create function public.platform_mobilerun_delivery_controls(p_actor text,p_tenant uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare quota jsonb;
begin
 quota:=public.platform_mobilerun_quota_settings(p_actor,p_tenant,'read',null,null);
 return jsonb_build_object('quota',quota,'forceAllRooms',platform_private.mobilerun_force_room_view(p_tenant));
end $$;
revoke all on function public.platform_mobilerun_delivery_controls(text,uuid) from public,anon,authenticated,service_role;
grant execute on function public.platform_mobilerun_delivery_controls(text,uuid) to service_role;

create function public.platform_mobilerun_force_all_rooms(
 p_actor text,p_tenant uuid,p_enabled boolean,p_expected_revision uuid
) returns jsonb language plpgsql security definer set search_path='' as $$
begin
 perform platform_private.mobilerun_require_platform_root(p_actor);
 if p_tenant is null or not exists(select 1 from platform_private.tenants where id=p_tenant)
 then raise exception 'PLATFORM_TENANT_NOT_FOUND';end if;
 if p_enabled is null then raise exception 'RELAY_ROUTE_INVALID';end if;

 -- Serialize policy changes with the creation event that snapshots them.
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);

 -- A null expected version can only create a first row. An older writer
 -- cannot overwrite a newer version, even on simultaneous first saves.
 if p_expected_revision is null then
  insert into platform_private.mobilerun_force_room_settings(tenant_id,enabled)
   values(p_tenant,p_enabled) on conflict(tenant_id) do nothing;
 else
  update platform_private.mobilerun_force_room_settings set enabled=p_enabled,revision=gen_random_uuid()
   where tenant_id=p_tenant and revision=p_expected_revision;
 end if;
 if not found then raise exception 'RELAY_CONFIG_CONFLICT';end if;
 return platform_private.mobilerun_force_room_view(p_tenant);
end $$;
revoke all on function public.platform_mobilerun_force_all_rooms(text,uuid,boolean,uuid) from public,anon,authenticated,service_role;
grant execute on function public.platform_mobilerun_force_all_rooms(text,uuid,boolean,uuid) to service_role;

-- Pin the effective policy to the original event, never to the later
-- cancellation. Existing receipts keep false. Delivery still has to check
-- the original binding, current consent and credits at each dispatch.
alter table platform_private.mobilerun_dispatch_events
 add column force_all_rooms boolean not null default false
 check(not force_all_rooms or event_kind='created');

create function platform_private.mobilerun_snapshot_force_rooms()
returns trigger language plpgsql set search_path='' as $$
declare settings jsonb;
begin
 new.force_all_rooms:=false;
 if exists(select 1 from platform_private.mobilerun_force_room_settings s
   where s.tenant_id=new.tenant_id and s.enabled) then
  settings:=platform_private.mobilerun_force_room_view(new.tenant_id);
  new.force_all_rooms:=coalesce((settings->>'enabled')::boolean and (settings->>'eligibleRooms')::integer>=2,false);
 end if;
 return new;
end $$;
revoke all on function platform_private.mobilerun_snapshot_force_rooms() from public,anon,authenticated,service_role;
create trigger mobilerun_force_rooms_on_create
 before insert on platform_private.mobilerun_dispatch_events
 for each row when (new.event_kind='created') execute function platform_private.mobilerun_snapshot_force_rooms();

-- Revalidate the original authorization even on the legacy TEST tenant. A new
-- binding with the same name, or a new grant after creation, cannot revive it.
create function platform_private.mobilerun_pair_route_current(j platform_private.mobilerun_booking_relay_jobs)
returns boolean language sql volatile set search_path='' as $$
 select not j.acceptance_only and j.destination_id is not null and j.route_mode='dedicated'
  and exists(select 1 from platform_private.mobilerun_booking_relay_lanes l
   join platform_private.tenants t on t.id=l.tenant_id
   where l.tenant_id=j.tenant_id and l.enabled and t.status='active'
    and (t.expires_at is null or t.expires_at>clock_timestamp()))
  and platform_private.mobilerun_destination_is_current(j.tenant_id,j.route_epoch,j.destination_id)
  and platform_private.mobilerun_current_contact_grant(
   j.tenant_id,j.destination_id,j.route_epoch,j.booking_id,j.created_at)
$$;
revoke all on function platform_private.mobilerun_pair_route_current(platform_private.mobilerun_booking_relay_jobs)
 from public,anon,authenticated,service_role;

-- Under the existing enqueue/lane lock, reserve the second delivery before
-- returning to the worker. Only this booking's never-submitted, reserved
-- originals can be reprioritized. No credit is taken from another booking.
create function platform_private.mobilerun_allocate_room_pairs(p_tenant uuid,p_booking uuid)
returns void language plpgsql set search_path='' as $$
declare q platform_private.mobilerun_merchant_quotas; item record; spare integer; waiting integer;
begin
 select * into q from platform_private.mobilerun_merchant_quotas where tenant_id=p_tenant for update;
 if not found or q.unlimited then return;end if;
 select count(*) into waiting from platform_private.mobilerun_booking_relay_jobs
  where tenant_id=p_tenant and booking_id=p_booking and status='queued'
    and quota_state='reserved' and pending_room_cancel->>'credit'='unlimited';
 spare:=q.remaining-q.reserved+waiting;
 -- Preserve committed submissions first. Assign complete pairs in saved room
 -- order, allowing only the final unpaired point to include the second leg.
 for item in select j.id,j.status from platform_private.mobilerun_booking_relay_jobs j
  join platform_private.mobilerun_destination_bindings d on d.id=j.destination_id
  where j.tenant_id=p_tenant and j.booking_id=p_booking and j.quota_state='reserved'
   and j.pending_room_cancel->>'credit'='unlimited'
  order by (j.status='queued'),d.position,j.id for update of j
 loop
  if item.status='queued' then
   if spare=0 then
    update platform_private.mobilerun_booking_relay_jobs set status='cancelled',failure_reason='quota_exhausted',
     event_payload=null,updated_at=clock_timestamp() where id=item.id;
    continue;
   end if;
   spare:=spare-1;
  end if;
  update platform_private.mobilerun_booking_relay_jobs
   set pending_room_cancel=pending_room_cancel||jsonb_build_object('credit',case when spare>0 then 'reserved' else 'included' end)
   where id=item.id;
  spare:=greatest(0,spare-1);
 end loop;
 -- Settle skipped originals before increasing reserved, preserving coverage
 -- even when two outstanding originals become one fully paid pair.
 update platform_private.mobilerun_merchant_quotas
  set reserved=remaining-spare,revision=gen_random_uuid()
  where tenant_id=p_tenant and reserved<>remaining-spare;
end $$;
revoke all on function platform_private.mobilerun_allocate_room_pairs(uuid,uuid)
 from public,anon,authenticated,service_role;

-- A switch back to finite may have NO unreserved jobs. Revisit both new
-- reservations and those carried through unlimited with a pending second leg.
do $patch$
declare d text;
 anchor constant text:=$old$perform platform_private.mobilerun_quota_reserve(p_tenant,pending);$old$;
 extra constant text:=$new$
   declare pair_booking uuid;
   begin
    for pair_booking in select j.booking_id from platform_private.mobilerun_booking_relay_jobs j
     where j.tenant_id=p_tenant and j.quota_state='reserved' and j.pending_room_cancel->>'credit'='unlimited'
     group by j.booking_id order by min(j.created_at),j.booking_id
    loop
     perform platform_private.mobilerun_allocate_room_pairs(p_tenant,pair_booking);
    end loop;
   end;$new$;
begin
 select pg_get_functiondef('public.platform_mobilerun_quota_settings(text,uuid,text,integer,uuid)'::regprocedure) into strict d;
 if length(d)-length(replace(d,anchor,''))<>length(anchor) then raise exception 'MOBILERUN_PAIR_QUOTA_DRIFT';end if;
 execute replace(d,anchor,anchor||extra);
end $patch$;

-- Called only after successfully inserting the cancellation tombstone.
-- A pair does not enqueue a second send until the original is actually sent.
create function platform_private.mobilerun_arm_room_pairs(
 p_tenant uuid,p_booking uuid,p_version timestamptz,p_payload jsonb
) returns boolean language plpgsql set search_path='' as $$
begin
 if p_version is null or not exists(select 1 from platform_private.mobilerun_dispatch_events e
   where e.tenant_id=p_tenant and e.booking_id=p_booking and e.event_kind='created' and e.force_all_rooms)
  or (platform_private.mobilerun_force_room_view(p_tenant)->>'eligibleRooms')::integer<2
 then return false;end if;
 update platform_private.mobilerun_booking_relay_jobs j
 set pending_room_cancel=jsonb_build_object('version',p_version,'payload',p_payload,'credit','unlimited')
 where j.tenant_id=p_tenant and j.booking_id=p_booking and j.event_kind='created'
   and j.status in ('queued','submitting','running')
   and j.event_payload is not null and platform_private.mobilerun_pair_route_current(j);
 if not found then return false;end if;
 update platform_private.mobilerun_booking_relay_jobs set status='cancelled',
   failure_reason='booking_cancelled',event_payload=null,updated_at=clock_timestamp()
  where tenant_id=p_tenant and booking_id=p_booking and event_kind='created'
   and status='queued' and pending_room_cancel is null;
 -- Previously delivered rooms still pay the usual price. They cannot draw
 -- from a credit already held for an undelivered original.
 perform platform_private.mobilerun_enqueue_delivered_cancellations(p_tenant,p_booking,p_version,p_payload,false);
 perform platform_private.mobilerun_allocate_room_pairs(p_tenant,p_booking);
 return true;
end $$;
revoke all on function platform_private.mobilerun_arm_room_pairs(uuid,uuid,timestamptz,jsonb)
 from public,anon,authenticated,service_role;

-- The cancellation tombstone wins exactly once. Bind its version to any
-- earlier terminal review without creating a task or charging it. For a
-- forced pair keep the cancellation on its original until proven delivery.
do $patch$
declare d text;
 anchor constant text:=$old$values(p_tenant,p_booking,'cancelled') on conflict do nothing;
  if not found then return false;end if;$old$;
 extra constant text:=$new$
  update platform_private.mobilerun_booking_relay_jobs
   set review_cancel_version=p_version
   where tenant_id=p_tenant and booking_id=p_booking and event_kind='created'
    and acceptance_only=p_acceptance and status='review' and review_terminal_status is not null
    and review_cancel_version is null;
  if not p_acceptance and platform_private.mobilerun_arm_room_pairs(p_tenant,p_booking,p_version,p_payload)
  then return true;end if;$new$;
begin
 select pg_get_functiondef('platform_private.mobilerun_relay_enqueue_snapshot(uuid,uuid,timestamptz,text,jsonb,boolean)'::regprocedure) into strict d;
 if length(d)-length(replace(d,anchor,''))<>length(anchor) then raise exception 'MOBILERUN_PAIR_EVENT_DRIFT';end if;
 execute replace(d,anchor,anchor||extra);
end $patch$;

-- The exception applies only when BOTH the original event and new cancellation
-- exist, the booking itself is cancelled and the original grant remains valid.
create or replace function platform_private.mobilerun_booking_live_disposition(
 job platform_private.mobilerun_booking_relay_jobs
) returns text language plpgsql set search_path='' as $fn$
declare s text; booking_status text; legacy boolean; tombstone boolean;
begin
 tombstone:=exists(select 1 from platform_private.mobilerun_dispatch_events e
  where e.tenant_id=job.tenant_id and e.booking_id=job.booking_id and e.event_kind='cancelled');
 if job.event_kind='created' and tombstone and job.pending_room_cancel is null then return 'booking_cancelled';end if;
 legacy:=job.tenant_id is not distinct from public.mobilerun_relay_test_tenant();
 select t.runtime_schema into s from platform_private.tenants t
 where t.id=job.tenant_id and (
   (legacy and t.runtime_schema='business_0870f970075f444dba5388374ffc2706')
   or (not legacy and t.runtime_schema='business_'||replace(t.id::text,'-',''))
 );
 if s is null then return 'route_revoked';end if;
 execute format('select status from %I.bookings where id=$1',s) into booking_status using job.booking_id;
 if job.event_kind='cancelled' then
  if booking_status is distinct from 'cancelled' or not exists(
   select 1 from platform_private.mobilerun_booking_relay_jobs original
   where original.tenant_id=job.tenant_id and original.booking_id=job.booking_id
    and original.event_kind='created' and original.status='sent'
    and original.destination_id is not distinct from job.destination_id
    and original.chat_name is not distinct from job.chat_name
    and original.route_epoch is not distinct from job.route_epoch
    and original.acceptance_only=job.acceptance_only
    and (platform_private.mobilerun_pair_route_current(original)
      or (job.paired_original_id is null and not exists(
        select 1 from platform_private.mobilerun_dispatch_events e
         where e.tenant_id=job.tenant_id and e.booking_id=job.booking_id and e.event_kind='created' and e.force_all_rooms)))
    and (job.paired_original_id is null or (original.id=job.paired_original_id and tombstone
      and (job.quota_state is distinct from 'included' or original.quota_state='charged')))
  ) then return 'route_revoked';end if;
  return null;
 end if;
 if job.pending_room_cancel is not null then
  if tombstone and booking_status='cancelled' and platform_private.mobilerun_pair_route_current(job)
   and exists(select 1 from platform_private.mobilerun_dispatch_events e
    where e.tenant_id=job.tenant_id and e.booking_id=job.booking_id and e.event_kind='created' and e.force_all_rooms)
  then return null;end if;
  return 'route_revoked';
 end if;
 if booking_status='cancelled' then return 'booking_cancelled';end if;
 if booking_status in ('pending','confirmed') then return null;end if;
 return 'route_revoked';
exception when undefined_table or undefined_column or invalid_schema_name then
 return 'route_revoked';
end
$fn$;

-- Keep the scheduler's choice of shop and booking. Its usual preference for
-- the last open chat must not put a later room ahead of an eligible original
-- or cancellation of this same forced booking. Do not revive a skipped room.
create function platform_private.mobilerun_force_room_priority(p_tenant uuid,p_preferred uuid)
returns uuid language sql volatile set search_path='' as $$
 select coalesce((
  select j.id
  from platform_private.mobilerun_booking_relay_jobs chosen
  join platform_private.mobilerun_dispatch_events e on e.tenant_id=chosen.tenant_id
    and e.booking_id=chosen.booking_id and e.event_kind='created' and e.force_all_rooms
  join platform_private.mobilerun_destination_bindings current_room on current_room.id=chosen.destination_id
  join platform_private.mobilerun_booking_relay_jobs j on j.tenant_id=chosen.tenant_id
    and j.booking_id=chosen.booking_id and j.route_epoch=chosen.route_epoch
  join platform_private.mobilerun_destination_bindings d on d.id=j.destination_id
    and d.list_id=current_room.list_id and d.active and d.position<current_room.position
  where chosen.id=p_preferred and chosen.tenant_id=p_tenant and chosen.status='queued'
    and not chosen.acceptance_only and j.status='queued' and not j.acceptance_only
    and platform_private.mobilerun_queue_disposition(j) is null
  order by d.position,j.created_at,j.id limit 1
 ),p_preferred)
$$;
revoke all on function platform_private.mobilerun_force_room_priority(uuid,uuid) from public,anon,authenticated,service_role;

-- Both warm-chat and FIFO paths recheck eligibility at the original UPDATE.
do $claim$
declare d text;
 anchor constant text:='update platform_private.mobilerun_booking_relay_jobs j';
 priority constant text:='preferred:=platform_private.mobilerun_force_room_priority(p_tenant,preferred);';
begin
 d:=pg_get_functiondef('platform_private.mobilerun_relay_claim(uuid,uuid)'::regprocedure);
 if length(d)-length(replace(d,anchor,''))<>2*length(anchor) then raise exception 'MOBILERUN_ROOM_PRIORITY_DRIFT';end if;
 execute replace(d,anchor,priority||chr(10)||' '||anchor);
end $claim$;

-- A definite failure or cleanup returns the second reservation. Unknown
-- outcomes hold it without generating another task. Use OLD for the handoff,
-- so the original payload marker can be cleared in the same row update.
create function platform_private.mobilerun_finish_room_pair()
returns trigger language plpgsql set search_path='' as $$
declare credit text:=old.pending_room_cancel->>'credit';
begin
 if tg_when='BEFORE' then
  if new.status in ('sent','cancelled') or (new.status='review' and new.failure_reason in
   ('chat_not_found','chat_ambiguous','login_required','contact_authorization_missing','route_revoked'))
  then new.pending_room_cancel:=null;end if;
  return new;
 end if;
 if new.status='sent' and platform_private.mobilerun_pair_route_current(new) then
  -- A finite original stays chargeable even if the shop goes unlimited.
  -- The second leg admitted during unlimited must survive a return to zero.
  if credit='unlimited' and new.quota_state='charged' and exists(
    select 1 from platform_private.mobilerun_merchant_quotas q where q.tenant_id=new.tenant_id and q.unlimited)
  then credit:='included';end if;
  if credit='included' and new.quota_state is distinct from 'charged' then
   raise exception 'MOBILERUN_PAIR_CHARGE_MISSING';end if;
  insert into platform_private.mobilerun_booking_relay_jobs(
   tenant_id,booking_id,booking_version,event_kind,event_payload,acceptance_only,
   destination_id,chat_name,route_epoch,route_mode,quota_state,paired_original_id)
  values(new.tenant_id,new.booking_id,(old.pending_room_cancel->>'version')::timestamptz,
   'cancelled',old.pending_room_cancel->'payload',false,new.destination_id,new.chat_name,
   new.route_epoch,new.route_mode,nullif(credit,'unlimited'),new.id)
  on conflict on constraint mobilerun_event_destination_once do nothing;
  if found then
   update platform_private.mobilerun_booking_relay_lanes set idle_since=null where tenant_id=new.tenant_id;
   return null;
  end if;
 end if;
 if credit='reserved' then
  update platform_private.mobilerun_merchant_quotas set reserved=reserved-1,revision=gen_random_uuid()
   where tenant_id=new.tenant_id and reserved>0;
  if not found then raise exception 'MOBILERUN_PAIR_RESERVATION_MISSING';end if;
 end if;
 return null;
end $$;
revoke all on function platform_private.mobilerun_finish_room_pair() from public,anon,authenticated,service_role;
create trigger mobilerun_room_pair_clear before update of status,failure_reason
 on platform_private.mobilerun_booking_relay_jobs for each row
 when(old.pending_room_cancel is not null) execute function platform_private.mobilerun_finish_room_pair();
create trigger mobilerun_room_pair_finish after update of status,failure_reason
 on platform_private.mobilerun_booking_relay_jobs for each row
 when(old.pending_room_cancel is not null and new.pending_room_cancel is null)
 execute function platform_private.mobilerun_finish_room_pair();

-- Only new uncertain outcomes block shutdown. No existing receipt is
-- rewritten, and a no-op update cannot revive an old review.
create index mobilerun_relay_stop_reviews on platform_private.mobilerun_booking_relay_jobs(id)
 where stop_review_pending;
create function platform_private.mobilerun_relay_track_stop_review()
returns trigger language plpgsql set search_path='' as $$
begin
 if tg_op='INSERT' or new.status is distinct from old.status or new.failure_reason is distinct from old.failure_reason then
  new.stop_review_pending:=new.status='review' and new.failure_reason is not distinct from 'uncertain';
 end if;
 return new;
end $$;
revoke all on function platform_private.mobilerun_relay_track_stop_review() from public,anon,authenticated,service_role;
create trigger mobilerun_relay_track_stop_review before insert or update of status,failure_reason
 on platform_private.mobilerun_booking_relay_jobs for each row
 execute function platform_private.mobilerun_relay_track_stop_review();

-- Only the worker which inspected the exact task on the configured device
-- may attest its terminal status. Keep the usual review trigger and outcome
-- effects. Never expose a gap between durable quarantine and the stop fence.
create function public.mobilerun_relay_quarantine_terminal(
 p_tenant uuid,p_lease uuid,p_job uuid,p_task text,p_terminal_status text
) returns boolean language plpgsql security definer set search_path='' as $$
declare
 cycle_id uuid;
 job platform_private.mobilerun_booking_relay_jobs;
 cancel_version timestamptz;
begin
 if p_terminal_status is null or p_terminal_status not in ('completed','failed','cancelled')
  or nullif(btrim(p_task),'') is null then return false;end if;
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 perform 1 from platform_private.mobilerun_booking_relay_lanes
  where tenant_id=p_tenant and phase in ('owned','off') and lease_id=p_lease and lease_until>clock_timestamp() for update;
 if not found then return false;end if;
 select * into job from platform_private.mobilerun_booking_relay_jobs
  where tenant_id=p_tenant and id=p_job and status='running' and provider_task_id=p_task for update;
 if not found then return false;end if;

 select phone_cycle into cycle_id from platform_private.mobilerun_reply_runtime where singleton for update;
 if job.event_kind='created' then
  select (deferred_cancel->>'version')::timestamptz into cancel_version
   from platform_private.mobilerun_dispatch_events
   where tenant_id=p_tenant and booking_id=job.booking_id and event_kind='cancelled';
 end if;
 if public.mobilerun_relay_record_outcome(p_tenant,p_lease,p_job,'review','uncertain') is not true
 then return false;end if;
 -- Missing cycle identity leaves a manual review with the original stop block.
 if cycle_id is null then return true;end if;
 update platform_private.mobilerun_booking_relay_jobs
  set review_terminal_status=p_terminal_status,review_lease=p_lease,review_device_cycle=cycle_id,
   review_cancel_version=coalesce((job.pending_room_cancel->>'version')::timestamptz,cancel_version),
   stop_review_pending=false
  where tenant_id=p_tenant and id=p_job and status='review' and failure_reason='uncertain'
   and provider_task_id=p_task and stop_review_pending;
 if not found then raise exception 'MOBILERUN_TERMINAL_REVIEW_NOT_RECORDED';end if;
 return true;
end $$;
revoke all on function public.mobilerun_relay_quarantine_terminal(uuid,uuid,uuid,text,text) from public,anon,authenticated;
grant execute on function public.mobilerun_relay_quarantine_terminal(uuid,uuid,uuid,text,text) to service_role;

-- All callers have already checked their own live lease under the global
-- fence. An originating lease must end before a subsequent tick can stop.
-- An external ready cycle is released without a stop by the existing caller.
create function platform_private.mobilerun_relay_stop_blocked()
returns boolean language sql volatile set search_path='' as $$
 select exists(select 1 from platform_private.mobilerun_booking_relay_jobs where stop_review_pending)
 or exists(select 1 from platform_private.mobilerun_booking_relay_lanes
   where lease_until>clock_timestamp() offset 1)
 or exists(select 1 from platform_private.mobilerun_booking_relay_jobs j
   join platform_private.mobilerun_booking_relay_lanes l on j.review_lease=l.lease_id
   where j.status='review' and j.review_lease is not null and l.lease_until>clock_timestamp())
 or (exists(select 1 from platform_private.mobilerun_booking_relay_jobs where status='review' and review_lease is not null)
   and not exists(select 1 from platform_private.mobilerun_reply_runtime where singleton and phone_cycle is not null))
 or exists(select 1 from platform_private.mobilerun_booking_relay_jobs j
  join platform_private.mobilerun_booking_relay_lanes l using(tenant_id)
  where j.status in ('submitting','running') or
   (l.enabled and j.status='queued' and platform_private.mobilerun_queue_disposition(j) is null))
$$;
revoke all on function platform_private.mobilerun_relay_stop_blocked() from public,anon,authenticated,service_role;

-- Give a managed owner an immediate stop opportunity when an original is
-- retracted during its current owned phase. The cancellation can belong to
-- another shop. The snapshot is only a hint; reserve_stop repeats all checks.
create index mobilerun_relay_retracted_originals on platform_private.mobilerun_booking_relay_jobs(updated_at)
 where event_kind='created' and status='cancelled' and failure_reason='booking_cancelled';
create function platform_private.mobilerun_relay_stop_due(lane platform_private.mobilerun_booking_relay_lanes)
returns boolean language sql volatile set search_path='' as $$
 select coalesce(lane.idle_since<=clock_timestamp()-interval '12 seconds',false)
 or (lane.phase='owned' and exists(select 1 from platform_private.mobilerun_booking_relay_jobs j
   where j.event_kind='created' and j.status='cancelled' and j.failure_reason='booking_cancelled'
    and j.updated_at>=lane.phase_changed_at))
$$;
revoke all on function platform_private.mobilerun_relay_stop_due(platform_private.mobilerun_booking_relay_lanes)
 from public,anon,authenticated,service_role;

do $worker$
declare d text;
 marker constant text:=$m$'idleGraceElapsed',coalesce(lane.idle_since<=clock_timestamp()-interval '12 seconds',false)$m$;
begin
 d:=pg_get_functiondef('public.mobilerun_relay_worker(uuid,text,uuid,uuid,text)'::regprocedure);
 if length(d)-length(replace(d,marker,''))<>length(marker) then raise exception 'MOBILERUN_STOP_SNAPSHOT_DRIFT';end if;
 execute replace(d,marker,$m$'idleGraceElapsed',platform_private.mobilerun_relay_stop_due(lane)$m$);
end $worker$;

create or replace function platform_private.mobilerun_relay_reserve_stop(p_tenant uuid,p_lease uuid)
returns boolean language plpgsql set search_path='' as $$
declare lane platform_private.mobilerun_booking_relay_lanes;
begin
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 select * into lane from platform_private.mobilerun_booking_relay_lanes
 where tenant_id=p_tenant and phase='owned' and lease_id=p_lease and lease_until>clock_timestamp() for update;
 if not found or not platform_private.mobilerun_relay_stop_due(lane) then return false;end if;
 if platform_private.mobilerun_relay_stop_blocked() then return false;end if;
 if exists(select 1 from platform_private.mobilerun_reply_runtime where singleton and phone_cycle is not null and not cycle_managed) then
  update platform_private.mobilerun_booking_relay_lanes set phase='off',idle_since=null where tenant_id=p_tenant;
  return false;
 end if;
 update platform_private.mobilerun_booking_relay_lanes set phase='stopping' where tenant_id=p_tenant;
 return true;
end $$;

create or replace function public.mobilerun_relay_stop_after_receipt(p_tenant uuid,p_lease uuid,p_finished uuid)
returns boolean language plpgsql security definer set search_path='' as $$
declare until_at timestamptz;
begin
 if p_tenant is null or p_lease is null or p_finished is null then return false;end if;
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 select l.lease_until into until_at from platform_private.mobilerun_booking_relay_lanes l
 where l.tenant_id=p_tenant and l.phase='owned' and l.lease_id=p_lease and l.lease_until>clock_timestamp() for update;
 if not found then return false;end if;
 if not exists(select 1 from platform_private.mobilerun_booking_relay_jobs j
   where j.id=p_finished and j.tenant_id=p_tenant and j.status='sent'
    and j.provider_task_id is not null and j.updated_at>=until_at-interval '45 seconds')
 then return false;end if;
 if platform_private.mobilerun_relay_stop_blocked() then return false;end if;
 if exists(select 1 from platform_private.mobilerun_reply_runtime where singleton and phone_cycle is not null and not cycle_managed) then
  update platform_private.mobilerun_booking_relay_lanes set phase='off',idle_since=null where tenant_id=p_tenant;
  return false;
 end if;
 update platform_private.mobilerun_booking_relay_lanes set phase='stopping' where tenant_id=p_tenant;
 return true;
end $$;

create or replace function platform_private.mobilerun_relay_reconcile_start(p_tenant uuid,p_lease uuid)
returns text language plpgsql set search_path='' as $$
declare next_phase text;
begin
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 perform 1 from platform_private.mobilerun_booking_relay_lanes
 where tenant_id=p_tenant and phase='starting' and lease_id=p_lease and lease_until>clock_timestamp() for update;
 if not found then return null;end if;
 next_phase:=case when platform_private.mobilerun_relay_stop_blocked()
  or exists(select 1 from platform_private.mobilerun_reply_runtime where singleton and phone_cycle is not null and not cycle_managed)
  then 'owned' else 'stopping' end;
 update platform_private.mobilerun_booking_relay_lanes set phase=next_phase,idle_since=null where tenant_id=p_tenant;
 return next_phase;
end $$;

notify pgrst,'reload schema';

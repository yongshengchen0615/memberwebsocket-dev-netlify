-- TEST only. No historical jobs are marked. Only a new cancellation event
-- can arm an original job. No contact details are copied to the snapshot.
alter table platform_private.mobilerun_booking_relay_jobs
 add column pending_room_cancel jsonb,
 add column paired_original_id uuid,
 drop constraint mobilerun_booking_relay_jobs_quota_state_check,
 add constraint mobilerun_booking_relay_jobs_quota_state_check
  check(quota_state in ('reserved','charged','released','included')),
 add constraint mobilerun_pair_direction check(
  (pending_room_cancel is null or (event_kind='created' and destination_id is not null
   and jsonb_typeof(pending_room_cancel)='object' and pending_room_cancel ?& array['version','payload','credit']
   and pending_room_cancel->>'credit' in ('reserved','included','unlimited')))
  and (paired_original_id is null or (event_kind='cancelled' and destination_id is not null))
  and (quota_state is distinct from 'included' or paired_original_id is not null));
comment on column platform_private.mobilerun_booking_relay_jobs.paired_original_id is
 'Exact same-room creation receipt. Included cancellations share only that charged receipt.';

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

do $patch$
declare d text;
 anchor constant text:=$old$values(p_tenant,p_booking,'cancelled') on conflict do nothing;
  if not found then return false;end if;$old$;
 extra constant text:=$new$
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

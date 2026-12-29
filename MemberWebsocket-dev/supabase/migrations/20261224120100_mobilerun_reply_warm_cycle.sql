-- TEST-only warm opportunity cycle. The existing private runtime singleton
-- tracks physical ownership independently of a merchant/45-second lease.
-- No capability flag is changed and no new external request is scheduled.
alter table platform_private.mobilerun_reply_runtime
 add column phone_cycle uuid,
 add column cycle_started_at timestamptz,
 add column cycle_managed boolean not null default false,
 add column cycle_tenant uuid;
alter table platform_private.mobilerun_reply_scans add column phone_cycle uuid;
create index mobilerun_reply_scans_recent_terminal on platform_private.mobilerun_reply_scans(updated_at desc,id desc) where status in('done','review','cancelled') and provider_task_id is not null;
create index mobilerun_reply_scans_cycle_scope on platform_private.mobilerun_reply_scans(phone_cycle,tenant_id,destination_id) where phone_cycle is not null;


-- Recent verified successful send is only a room-ordering hint, never send
-- authority. Aged global FIFO (4m), any active task or unrelated later
-- terminal outcome defeats affinity; native header is independently checked
-- immediately before a reply can preempt a different room's normal queue.
alter table platform_private.mobilerun_reply_scans add column warm_priority_deferred boolean not null default false, add column room_verified_at timestamptz,
 add column priority_room_at_claim boolean not null default false,
 add column budget_deferrals smallint not null default 0 check(budget_deferrals between 0 and 1);
create function platform_private.mobilerun_warm_room()
returns table(tenant_id uuid,destination_id uuid,route_epoch uuid)
language sql set search_path='' as $$
 with last_task as (
  select j.id,j.tenant_id,j.destination_id,j.route_epoch,j.updated_at,j.status='sent' and j.provider_task_id is not null and j.route_mode='dedicated' as verified
  from platform_private.mobilerun_booking_relay_jobs j where j.status in('sent','review') and j.updated_at>=clock_timestamp()-interval '45 seconds'
  union all
  select x.id,x.tenant_id,x.destination_id,x.route_epoch,x.updated_at,x.room_verified_at is not null and x.status in ('done','review') as verified
  from platform_private.mobilerun_reply_scans x where x.status in('done','review','cancelled') and x.provider_task_id is not null and x.updated_at>=clock_timestamp()-interval '45 seconds'
 ), recent as (select * from last_task order by updated_at desc,id desc limit 1)
 select j.tenant_id,j.destination_id,j.route_epoch from recent j
 join platform_private.mobilerun_reply_runtime r on r.singleton and r.phone_cycle is not null and j.updated_at>=r.cycle_started_at
 where j.verified and j.updated_at>=clock_timestamp()-interval '45 seconds'
 and platform_private.mobilerun_destination_is_current(j.tenant_id,j.route_epoch,j.destination_id)
 and exists(select 1 from platform_private.mobilerun_booking_relay_lanes l where l.tenant_id=j.tenant_id and l.phase='owned' and l.enabled)
 and not exists(select 1 from platform_private.mobilerun_booking_relay_jobs x join platform_private.mobilerun_booking_relay_lanes l using(tenant_id)
 where x.status in('submitting','running') or (l.enabled and x.status='queued' and x.created_at<=clock_timestamp()-interval '4 minutes' and platform_private.mobilerun_queue_disposition(x) is null))
$$;
revoke all on function platform_private.mobilerun_warm_room() from public,anon,authenticated,service_role;
create function platform_private.mobilerun_reply_priority_room(p_tenant uuid,p_destination uuid,p_epoch uuid)
returns boolean language sql set search_path='' as $$
 select coalesce(platform_private.mobilerun_reply_verified(),false) and exists(select 1 from platform_private.mobilerun_warm_room() r where r.tenant_id=p_tenant and r.destination_id=p_destination and r.route_epoch=p_epoch)
 and not exists(select 1 from platform_private.mobilerun_booking_relay_jobs j join platform_private.mobilerun_booking_relay_lanes l using(tenant_id)
  where j.status in('submitting','running') or (l.enabled and j.status='queued' and j.tenant_id=p_tenant and j.destination_id=p_destination and j.route_epoch=p_epoch and platform_private.mobilerun_queue_disposition(j) is null))
$$;
revoke all on function platform_private.mobilerun_reply_priority_room(uuid,uuid,uuid) from public,anon,authenticated,service_role;
create function platform_private.mobilerun_relay_ordinary_candidate()
returns uuid language sql set search_path='' as $$
 select j.tenant_id from platform_private.mobilerun_booking_relay_jobs j join platform_private.mobilerun_booking_relay_lanes l using(tenant_id)
 left join lateral platform_private.mobilerun_warm_room() r on r.tenant_id=j.tenant_id and r.destination_id=j.destination_id and r.route_epoch=j.route_epoch
 where l.enabled and j.status='queued' and platform_private.mobilerun_queue_disposition(j) is null
 order by (r.tenant_id is not null) desc,j.created_at,j.id limit 1
$$;
revoke all on function platform_private.mobilerun_relay_ordinary_candidate() from public,anon,authenticated,service_role;

create function platform_private.mobilerun_reply_cycle_start()
returns trigger language plpgsql set search_path='' as $$
begin
 if old.phase is distinct from 'starting' and new.phase='starting' then
  update platform_private.mobilerun_reply_runtime set phone_cycle=pg_catalog.gen_random_uuid(),cycle_started_at=clock_timestamp(),cycle_managed=true,cycle_tenant=new.tenant_id where singleton;
 end if;
 return new;
end $$;
revoke all on function platform_private.mobilerun_reply_cycle_start() from public,anon,authenticated,service_role;
create trigger mobilerun_reply_cycle_start before update on platform_private.mobilerun_booking_relay_lanes for each row execute function platform_private.mobilerun_reply_cycle_start();

-- Only previously authorized exact tenant/room/epoch candidates, with optional
-- reference subset and cycle exclusion applied BEFORE the existing 20 limit.
create function platform_private.mobilerun_reply_candidates_scoped(p_tenant uuid,p_destination uuid,p_limit integer,p_cycle uuid,p_refs uuid[])
returns table(reference uuid,booking_id uuid,booking_version timestamptz)
language plpgsql set search_path='' as $$
declare s text; current_epoch uuid;
begin
 if p_tenant is null or p_destination is null or p_limit is null or p_limit not between 1 and 20 then return;end if;
 select t.runtime_schema,d.route_epoch into s,current_epoch from platform_private.tenants t
 join platform_private.mobilerun_reply_settings cfg on cfg.tenant_id=t.id
 join platform_private.mobilerun_booking_relay_lanes l on l.tenant_id=t.id
 join lateral platform_private.mobilerun_destination_targets(p_tenant) d
  on d.destination_id=p_destination and d.route_mode='dedicated'
 where t.id=p_tenant and t.status='active' and t.features->>'booking'='true'
 and (t.expires_at is null or t.expires_at>clock_timestamp()) and l.enabled and cfg.enabled

 and (t.runtime_schema='business_'||replace(t.id::text,'-','') or
  (t.id=public.mobilerun_relay_test_tenant() and t.runtime_schema='business_0870f970075f444dba5388374ffc2706'));
 if s is null then return;end if;
 return query execute format($query$
 select e.reply_reference,j.booking_id,j.booking_version
 from platform_private.mobilerun_booking_relay_jobs j
 join platform_private.mobilerun_dispatch_events e on e.tenant_id=j.tenant_id and e.booking_id=j.booking_id and e.event_kind='created'
 join %I.bookings b on b.id=j.booking_id
 where j.tenant_id=$1 and j.destination_id=$2 and j.event_kind='created' and j.status='sent'
 and j.provider_task_id is not null and e.reply_reference is not null
 and j.route_mode='dedicated' and j.route_epoch=$4
 and ($6::uuid[] is null or e.reply_reference=any($6))
 and ($5::uuid is null or not exists(select 1 from platform_private.mobilerun_reply_scans x
  where x.phone_cycle=$5 and x.tenant_id=j.tenant_id and x.destination_id=j.destination_id
   and x.route_epoch=j.route_epoch and e.reply_reference=any(x.refs)))
 and platform_private.mobilerun_current_contact_grant(j.tenant_id,j.destination_id,j.route_epoch,j.booking_id,j.created_at)
 and b.status='pending' and b.contact_source='member' and b.member_id is not null
 and left(b.request_id,5)='BOOK-' and to_jsonb(b)->>'receipt_submission_id' is null
 and b.updated_at=j.booking_version and b.start_at>timezone('Asia/Taipei',clock_timestamp())
 and (b.cancellation_requested_at is null or b.cancellation_reviewed_at is not null)
 order by j.reply_last_checked_at nulls first,b.start_at,j.id limit $3
 $query$,s) using p_tenant,p_destination,p_limit,current_epoch,p_cycle,p_refs;
exception when undefined_table or undefined_column or invalid_schema_name then return;
end $$;

revoke all on function platform_private.mobilerun_reply_candidates_scoped(uuid,uuid,integer,uuid,uuid[]) from public,anon,authenticated,service_role;
create or replace function platform_private.mobilerun_reply_candidates(p_tenant uuid,p_destination uuid,p_limit integer default 20)
returns table(reference uuid,booking_id uuid,booking_version timestamptz) language sql set search_path='' as $$
 select * from platform_private.mobilerun_reply_candidates_scoped(p_tenant,p_destination,p_limit,null,null)
$$;

-- Existing scheduled scans created before boot belong to this warm cycle.
-- A terminal/uncertain scan counts once, including no-reply and failed reads;
-- only newly eligible references (or a genuinely new cycle) can queue again.
create function platform_private.mobilerun_reply_plan_warm()
returns boolean language plpgsql set search_path='' as $$
declare cyc uuid; owner_id uuid; cfg platform_private.mobilerun_reply_settings; d record; ids uuid[];
begin
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 if not coalesce(platform_private.mobilerun_reply_verified(),false) then return false;end if;
 select tenant_id into owner_id from platform_private.mobilerun_booking_relay_lanes where phase in ('starting','owned') limit 1;
 if owner_id is null then return false;end if;
 select phone_cycle into cyc from platform_private.mobilerun_reply_runtime where singleton for update;
 if cyc is null then
  update platform_private.mobilerun_reply_runtime set phone_cycle=pg_catalog.gen_random_uuid(),cycle_started_at=clock_timestamp(),cycle_managed=true,cycle_tenant=owner_id where singleton returning phone_cycle into cyc;
 end if;
 update platform_private.mobilerun_reply_scans set phone_cycle=cyc,warm_priority_deferred=false where status='queued' and phone_cycle is distinct from cyc
  and platform_private.mobilerun_reply_scan_scope(id) is not null;
 -- At most one bounded scan per current room. Iterate configured shops and
 -- use the established candidate authority; no provider work is performed here.
 for cfg in select s.* from platform_private.mobilerun_reply_settings s join platform_private.mobilerun_booking_relay_lanes l using(tenant_id)
  where s.enabled and l.enabled order by s.next_check_at,s.tenant_id for update of s
 loop
  for d in select destination_id,route_epoch from platform_private.mobilerun_destination_targets(cfg.tenant_id) where route_mode='dedicated' loop
   if exists(select 1 from platform_private.mobilerun_reply_scans where tenant_id=cfg.tenant_id and destination_id=d.destination_id and status in ('queued','submitting','running')) then continue;end if;
   select array_agg(c.reference) into ids from platform_private.mobilerun_reply_candidates_scoped(cfg.tenant_id,d.destination_id,20,cyc,null) c;
   if cardinality(ids)>0 then
    insert into platform_private.mobilerun_reply_scans(tenant_id,destination_id,revision,route_epoch,refs,phone_cycle)
    values(cfg.tenant_id,d.destination_id,cfg.revision,d.route_epoch,ids,cyc) on conflict do nothing;
    if found then update platform_private.mobilerun_reply_settings set next_check_at=clock_timestamp()+make_interval(mins=>cfg.interval_minutes) where tenant_id=cfg.tenant_id;end if;
   end if;
  end loop;
 end loop;
 return exists(select 1 from platform_private.mobilerun_reply_scans where status in('queued','submitting','running') and platform_private.mobilerun_reply_scan_scope(id) is not null);
end $$;
revoke all on function platform_private.mobilerun_reply_plan_warm() from public,anon,authenticated,service_role;

create or replace function platform_private.mobilerun_reply_scan_scope(p_scan uuid)
returns jsonb language plpgsql set search_path='' as $$
declare r platform_private.mobilerun_reply_scans; target text; refs uuid[];
begin
 select * into r from platform_private.mobilerun_reply_scans where id=p_scan and status in('queued','submitting','running');
 if not found then return null;end if;
 if r.status in('submitting','running') and r.phone_cycle is not null and not exists(select 1 from platform_private.mobilerun_reply_runtime where singleton and phone_cycle=r.phone_cycle) then return null;end if;
 select d.chat_name into target
 from platform_private.mobilerun_reply_settings cfg
 join lateral platform_private.mobilerun_destination_targets(cfg.tenant_id) d on d.destination_id=r.destination_id and d.route_epoch=r.route_epoch and d.route_mode='dedicated'
 where cfg.tenant_id=r.tenant_id and cfg.enabled and cfg.revision=r.revision;
 if target is null then return null;end if;
 select array_agg(c.reference) into refs from platform_private.mobilerun_reply_candidates_scoped(r.tenant_id,r.destination_id,20,null,r.refs) c
  where c.reference=any(r.refs);
 if cardinality(refs)>0 then return jsonb_build_object('chat',target,'references',refs);end if;
 return null;
end $$;


create or replace function platform_private.mobilerun_reply_next_due_tenant()
returns uuid language plpgsql set search_path='' as $$
declare scan platform_private.mobilerun_reply_scans; normal_work boolean;
begin
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 -- Existing sends and any active scan retain exclusive device priority.
 if exists(select 1 from platform_private.mobilerun_booking_relay_lanes where lease_until>clock_timestamp())
 or exists(select 1 from platform_private.mobilerun_reply_scans where status in('submitting','running'))
 or exists(select 1 from platform_private.mobilerun_booking_relay_jobs j where j.status in('submitting','running'))
 then return null;end if;
 normal_work:=platform_private.mobilerun_relay_ordinary_candidate() is not null;
 if exists(select 1 from platform_private.mobilerun_booking_relay_lanes where phase in ('starting','stopping','review')) then return null;end if;
 if exists(select 1 from platform_private.mobilerun_booking_relay_lanes where phase='owned') then
  perform platform_private.mobilerun_reply_plan_warm();
 elsif normal_work then return null;else perform platform_private.mobilerun_reply_plan_due();end if;
 for scan in select * from platform_private.mobilerun_reply_scans
 where status='queued' and (not normal_work or (not warm_priority_deferred and platform_private.mobilerun_reply_priority_room(tenant_id,destination_id,route_epoch)))
 order by platform_private.mobilerun_reply_priority_room(tenant_id,destination_id,route_epoch) desc,created_at,id limit 20 for update loop
  if platform_private.mobilerun_reply_scan_scope(scan.id) is null then
   update platform_private.mobilerun_reply_scans set status='cancelled',updated_at=clock_timestamp()
    where id=scan.id;
   continue;
  end if;
  -- Existing ownership and transition gates are not overridden by
  -- reply checks. A different tenant's ready phone drains normally.
  if exists(select 1 from platform_private.mobilerun_booking_relay_lanes l
   where l.phase<>'off' and l.phase<>'owned') then return null;end if;
  return scan.tenant_id;
 end loop;
 return null;
end $$;

create or replace function platform_private.mobilerun_relay_acquire(p_tenant uuid)
returns uuid language plpgsql set search_path='' as $$
declare
 owners uuid[];
 owner_phase text;
 result uuid;
 target platform_private.mobilerun_booking_relay_lanes%rowtype;
begin
 perform pg_catalog.pg_advisory_xact_lock(1936588913, 1);
 if exists(select 1 from platform_private.mobilerun_booking_relay_lanes where lease_until>clock_timestamp())
  or exists(select 1 from platform_private.mobilerun_booking_relay_jobs
   where tenant_id<>p_tenant and status in ('submitting','running')) then return null;end if;
 select * into target from platform_private.mobilerun_booking_relay_lanes where tenant_id=p_tenant and (
  enabled or phase<>'off' or exists(select 1 from platform_private.mobilerun_booking_relay_jobs
   where tenant_id=p_tenant and status in ('submitting','running'))) for update;
 if not found then return null;end if;
 select array(select tenant_id from platform_private.mobilerun_booking_relay_lanes where phase<>'off' limit 2) into owners;
 if cardinality(owners)>1 then return null;end if;
 if owners[1] is not null and owners[1]<>p_tenant then
  select phase into owner_phase from platform_private.mobilerun_booking_relay_lanes where tenant_id=owners[1];
  if owner_phase<>'owned' or not target.enabled or (not exists(
   select 1 from platform_private.mobilerun_booking_relay_jobs j where j.tenant_id=p_tenant and j.status='queued' and platform_private.mobilerun_queue_disposition(j) is null
  ) and not (coalesce(platform_private.mobilerun_reply_verified(),false) and exists(select 1 from platform_private.mobilerun_reply_scans x where x.tenant_id=p_tenant and x.status='queued' and platform_private.mobilerun_reply_scan_scope(x.id) is not null)
   and not exists(select 1 from platform_private.mobilerun_booking_relay_jobs j join platform_private.mobilerun_booking_relay_lanes l using(tenant_id) where j.status in('submitting','running') or (l.enabled and j.status='queued' and platform_private.mobilerun_queue_disposition(j) is null)))) then return null;end if;
  update platform_private.mobilerun_booking_relay_lanes set phase='off',lease_id=null,lease_until=null,idle_since=null
   where tenant_id=owners[1];
  target.phase:='owned';
 end if;
 update platform_private.mobilerun_booking_relay_lanes set phase=target.phase,
  lease_id=gen_random_uuid(),lease_until=clock_timestamp()+interval '45 seconds'
 where tenant_id=p_tenant returning lease_id into result;
 return result;
end $$;


create or replace function platform_private.mobilerun_relay_reserve_stop(p_tenant uuid,p_lease uuid)
returns boolean language plpgsql set search_path='' as $$
begin
 perform pg_catalog.pg_advisory_xact_lock(1936588913, 1);
 perform 1 from platform_private.mobilerun_booking_relay_lanes
 where tenant_id=p_tenant and phase='owned' and lease_id=p_lease
   and lease_until>clock_timestamp() and idle_since<=clock_timestamp()-interval '12 seconds' for update;
 if not found then return false;end if;
 if exists(select 1 from platform_private.mobilerun_booking_relay_jobs j
  join platform_private.mobilerun_booking_relay_lanes l using(tenant_id)
  where j.status in ('submitting','running') or (l.enabled and j.status='queued' and platform_private.mobilerun_queue_disposition(j) is null))then return false;end if;
 if exists(select 1 from platform_private.mobilerun_reply_scans where status in('submitting','running')) or platform_private.mobilerun_reply_plan_warm() then return false;end if;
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
 -- Match existing stop/enqueue/acquire lock order. New work that arrives after
 -- this transaction commits stays queued until the managed phone is stopped.
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 select l.lease_until into until_at from platform_private.mobilerun_booking_relay_lanes l
 where l.tenant_id=p_tenant and l.phase='owned' and l.lease_id=p_lease
   and l.lease_until>clock_timestamp() for update;
 if not found then return false;end if;
 -- Keep the same lease-window proof as our verified warm continuation.
 if not exists(select 1 from platform_private.mobilerun_booking_relay_jobs j
   where j.id=p_finished and j.tenant_id=p_tenant and j.status='sent'
     and j.provider_task_id is not null and j.updated_at>=until_at-interval '45 seconds')
 then return false;end if;
 -- This is the existing global ordinary-stop eligibility predicate, not just
 -- the caller's shop or the pre-receipt snapshot. Deferred cancellations
 -- inserted by record_outcome and all active jobs must block shutdown.
 if exists(select 1 from platform_private.mobilerun_booking_relay_jobs j
   join platform_private.mobilerun_booking_relay_lanes l using(tenant_id)
   where j.status in ('submitting','running') or
     (l.enabled and j.status='queued' and platform_private.mobilerun_queue_disposition(j) is null))
 then return false;end if;
 if exists(select 1 from platform_private.mobilerun_reply_scans where status in('submitting','running')) or platform_private.mobilerun_reply_plan_warm() then return false;end if;
 if exists(select 1 from platform_private.mobilerun_reply_runtime where singleton and phone_cycle is not null and not cycle_managed) then
  update platform_private.mobilerun_booking_relay_lanes set phase='off',idle_since=null where tenant_id=p_tenant;return false;
 end if;
 update platform_private.mobilerun_booking_relay_lanes
 set phase='stopping' where tenant_id=p_tenant;
 return true;
end $$;

create or replace function platform_private.mobilerun_relay_reconcile_start(p_tenant uuid,p_lease uuid)
returns text language plpgsql set search_path='' as $$
declare next_phase text;
begin
 perform pg_catalog.pg_advisory_xact_lock(1936588913, 1);
 perform 1 from platform_private.mobilerun_booking_relay_lanes
 where tenant_id=p_tenant and phase='starting' and lease_id=p_lease
   and lease_until>clock_timestamp() for update;
 if not found then return null;end if;
 next_phase:=case when exists(select 1 from platform_private.mobilerun_booking_relay_jobs j
   join platform_private.mobilerun_booking_relay_lanes l using(tenant_id)
   where j.status in ('submitting','running')
     or (l.enabled and j.status='queued' and platform_private.mobilerun_queue_disposition(j) is null))
   then 'owned' else 'stopping' end;
 if next_phase='stopping' and platform_private.mobilerun_reply_plan_warm() then next_phase:='owned';end if;
 update platform_private.mobilerun_booking_relay_lanes
 set phase=next_phase,idle_since=null where tenant_id=p_tenant;
 return next_phase;
end $$;

create or replace function platform_private.mobilerun_relay_reconcile_device(p_tenant uuid,p_lease uuid,p_observed text)
returns boolean language plpgsql set search_path='' as $$
declare changed boolean;
begin
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 update platform_private.mobilerun_booking_relay_lanes
 set phase=case when p_observed='ready' then 'owned' else 'off' end,idle_since=null
 where tenant_id=p_tenant and lease_id=p_lease and lease_until>clock_timestamp()
 and ((phase='starting' and p_observed='ready') or
      (phase in ('stopping','owned') and p_observed='stopped'));
 changed:=found;
 if changed and p_observed='stopped' then
  update platform_private.mobilerun_reply_runtime set phone_cycle=null,cycle_started_at=null,cycle_managed=false,cycle_tenant=null where singleton;
 end if;
 return changed;
end $$;


DO $source$
DECLARE d text; marker constant text:='platform_private.mobilerun_reply_candidates(p_tenant,scan.destination_id,20)';
 room_anchor constant text:='results=review,updated_at=clock_timestamp() where id=p_scan;';
BEGIN
 d:=pg_get_functiondef('public.mobilerun_reply_finish_verified(uuid,uuid,uuid,text,uuid[],uuid[])'::regprocedure);
 IF length(d)-length(replace(d,marker,''))<>length(marker) THEN RAISE EXCEPTION 'RELAY_REPLY_WARM_CONFIRMATION_DRIFT';END IF;
 d:=replace(d,marker,'platform_private.mobilerun_reply_candidates_scoped(p_tenant,scan.destination_id,20,null,scan.refs)');
 IF length(d)-length(replace(d,room_anchor,''))<>length(room_anchor) THEN RAISE EXCEPTION 'RELAY_REPLY_WARM_ROOM_DRIFT';END IF;
 EXECUTE replace(d,room_anchor,'results=review,updated_at=clock_timestamp(),room_verified_at=clock_timestamp() where id=p_scan;');
END $source$;

create or replace function public.mobilerun_reply_worker(
 p_tenant uuid,p_lease uuid,p_action text,p_scan uuid default null,p_task text default null,
 p_outcome text default null,p_chat text default null,p_refs uuid[] default null
) returns jsonb language plpgsql security definer set search_path='' as $$
declare lane platform_private.mobilerun_booking_relay_lanes; scan platform_private.mobilerun_reply_scans;
 scope jsonb; eligible boolean; verified boolean; normal_work boolean; priority_room boolean; scheduled_round boolean;
begin
 if p_tenant is null or p_lease is null then return null;end if;
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 select * into lane from platform_private.mobilerun_booking_relay_lanes where tenant_id=p_tenant
 and lease_id=p_lease and lease_until>clock_timestamp() for update;
 if not found then return null;end if;
 verified:=coalesce(platform_private.mobilerun_reply_verified(),false);
 select * into scan from platform_private.mobilerun_reply_scans where tenant_id=p_tenant and status in('submitting','running');
 if scan.id is not null and verified then scope:=platform_private.mobilerun_reply_scan_scope(scan.id);end if;
 normal_work:=exists(select 1 from platform_private.mobilerun_booking_relay_jobs j
 join platform_private.mobilerun_booking_relay_lanes l using(tenant_id)
 where j.status in('submitting','running') or (l.enabled and j.status='queued' and platform_private.mobilerun_queue_disposition(j) is null));
 priority_room:=verified and exists(select 1 from platform_private.mobilerun_reply_scans s where s.tenant_id=p_tenant and s.status='queued' and not s.warm_priority_deferred and platform_private.mobilerun_reply_priority_room(s.tenant_id,s.destination_id,s.route_epoch) and platform_private.mobilerun_reply_scan_scope(s.id) is not null);
 eligible:=verified and lane.enabled and (not normal_work or priority_room)
  and not exists(select 1 from platform_private.mobilerun_reply_scans where status in('submitting','running'))
  and exists(select 1 from platform_private.mobilerun_reply_scans s where s.tenant_id=p_tenant and s.status='queued'
   and platform_private.mobilerun_reply_scan_scope(s.id) is not null);
 case p_action
 when 'adopt_ready' then
  -- Only trusted server after fresh status of exact device, not a webhook
  -- status assertion. Never take an active or differently owned phone.
  scheduled_round:=verified and exists(select 1 from platform_private.mobilerun_reply_scans q where q.tenant_id=p_tenant and q.status='queued' and q.phone_cycle is null and platform_private.mobilerun_reply_scan_scope(q.id) is not null);
  if lane.phase<>'off' or not lane.enabled or scan.id is not null
   or (platform_private.mobilerun_relay_ordinary_candidate() is not null and platform_private.mobilerun_relay_ordinary_candidate() is distinct from p_tenant)
   or exists(select 1 from platform_private.mobilerun_booking_relay_lanes where phase<>'off')
   or exists(select 1 from platform_private.mobilerun_booking_relay_jobs where status in('submitting','running'))
   or not (exists(select 1 from platform_private.mobilerun_booking_relay_jobs j where j.tenant_id=p_tenant and j.status='queued' and platform_private.mobilerun_queue_disposition(j) is null)
    or scheduled_round or (verified and exists(select 1 from platform_private.mobilerun_destination_targets(p_tenant) d
      where d.route_mode='dedicated' and exists(select 1 from platform_private.mobilerun_reply_candidates_scoped(p_tenant,d.destination_id,20,(select phone_cycle from platform_private.mobilerun_reply_runtime where singleton),null)))))
  then return 'false'::jsonb;end if;
  update platform_private.mobilerun_reply_runtime set
   phone_cycle=case when scheduled_round then pg_catalog.gen_random_uuid() else coalesce(phone_cycle,pg_catalog.gen_random_uuid()) end,cycle_started_at=case when scheduled_round then clock_timestamp() else coalesce(cycle_started_at,clock_timestamp()) end,
   cycle_managed=false,cycle_tenant=p_tenant where singleton;
  update platform_private.mobilerun_booking_relay_lanes set phase='owned',idle_since=null where tenant_id=p_tenant;
  if verified then perform platform_private.mobilerun_reply_plan_warm();end if;
  return 'true'::jsonb;
 when 'reserve_stop_after_reply' then
  if lane.phase<>'owned' or normal_work or exists(select 1 from platform_private.mobilerun_reply_scans where status in('submitting','running')) or not exists(select 1 from platform_private.mobilerun_reply_scans x join platform_private.mobilerun_reply_runtime r on r.singleton and r.phone_cycle=x.phone_cycle
   where x.id=p_scan and x.tenant_id=p_tenant and x.status in('done','review','cancelled') and x.provider_task_id is not null and x.updated_at>=lane.lease_until-interval '45 seconds')
   or platform_private.mobilerun_reply_plan_warm() then return 'false'::jsonb;end if;
  if exists(select 1 from platform_private.mobilerun_reply_runtime where singleton and phone_cycle is not null and not cycle_managed) then
   update platform_private.mobilerun_booking_relay_lanes set phase='off',idle_since=null where tenant_id=p_tenant;
   return 'false'::jsonb;
  end if;
  update platform_private.mobilerun_booking_relay_lanes set phase='stopping' where tenant_id=p_tenant;
  return 'true'::jsonb;
 when 'release_external_idle' then
  if lane.phase<>'owned' or not exists(select 1 from platform_private.mobilerun_reply_runtime where singleton and phone_cycle is not null and not cycle_managed)
   or normal_work or scan.id is not null or platform_private.mobilerun_reply_plan_warm() then return 'false'::jsonb;end if;
  update platform_private.mobilerun_booking_relay_lanes set phase='off',idle_since=null where tenant_id=p_tenant;
  return 'true'::jsonb;
 when 'observe_external_stop' then
  if lane.phase<>'off' or not exists(select 1 from platform_private.mobilerun_reply_runtime where singleton and not cycle_managed and cycle_tenant=p_tenant)
   or exists(select 1 from platform_private.mobilerun_booking_relay_lanes where phase<>'off') then return 'false'::jsonb;end if;
  update platform_private.mobilerun_reply_runtime set phone_cycle=null,cycle_started_at=null,cycle_managed=false,cycle_tenant=null where singleton;
  return 'true'::jsonb;
 when 'snapshot' then
  return jsonb_build_object('eligible',eligible,'priorityRoom',priority_room,'active',case when scan.id is null then null else
   jsonb_build_object('id',scan.id,'status',scan.status,'taskId',scan.provider_task_id,
     'expired',scan.updated_at<clock_timestamp()-interval '3 minutes',
     'checkDue',scan.webhook_seen or scan.updated_at<clock_timestamp()-interval '3 minutes','scope',scope) end);
 when 'resume' then
  if not eligible or lane.phase<>'off' then return 'false'::jsonb;end if;
  update platform_private.mobilerun_booking_relay_lanes set phase='starting',idle_since=null where tenant_id=p_tenant;
  return 'true'::jsonb;
 when 'ready' then
  if not eligible or lane.phase<>'starting' then return 'false'::jsonb;end if;
  update platform_private.mobilerun_booking_relay_lanes set phase='owned',idle_since=null where tenant_id=p_tenant;
  return 'true'::jsonb;
 when 'claim' then
  if not eligible then return null;end if;
  return platform_private.mobilerun_reply_claim(p_tenant,p_lease);
 when 'authorize' then
  return to_jsonb(verified and platform_private.mobilerun_reply_authorize_scope(p_tenant,p_lease,p_scan,p_task,p_chat,p_refs));
 when 'submit_budget' then
  -- Exact existing submit authority; no lease extension, no provider task.
  if p_task is not null or not verified or not platform_private.mobilerun_reply_authorize_scope(p_tenant,p_lease,p_scan,null,p_chat,p_refs) then return null;end if;
  return to_jsonb(greatest(0,floor(extract(epoch from lane.lease_until-clock_timestamp())*1000)::integer));
 when 'bind' then
  return to_jsonb(platform_private.mobilerun_reply_bind_task(p_tenant,p_lease,p_scan,p_task));
 when 'finish' then
  -- Only opaque references reach this endpoint. Always review, never confirm.
  if not verified then return 'false'::jsonb;end if;
  return to_jsonb(platform_private.mobilerun_reply_record_review(p_tenant,p_lease,p_scan,p_task,p_outcome,p_refs));
 when 'defer_budget' then
  -- Only the trusted worker's proven no-POST budget refusal may use this
  -- path, under the current legal lease/scope. One requeue at most in this
  -- physical cycle; an expired or ambiguous accepted task is never requeued.
  if not verified or not lane.enabled or lane.phase<>'owned' or lane.lease_until<=clock_timestamp()
   or scan.id is distinct from p_scan or scan.status<>'submitting' or scan.claim_lease is distinct from p_lease
   or scan.provider_task_id is not null or scope is null then return 'false'::jsonb;end if;
  if scan.budget_deferrals>=1 then
   update platform_private.mobilerun_reply_scans set status='review',results=null,updated_at=clock_timestamp() where id=p_scan;
   return to_jsonb('review'::text);
  end if;
  update platform_private.mobilerun_reply_scans set status='queued',claim_lease=null,warm_priority_deferred=true,priority_room_at_claim=false,budget_deferrals=1,updated_at=clock_timestamp() where id=p_scan;
  return to_jsonb('queued'::text);
 when 'defer_late_normal' then
  -- Only a known pre-POST refusal caused by newly arrived ordinary work may
  -- requeue an unprioritized claim. Revoked or ambiguous work stays terminal.
  if not verified or not lane.enabled or lane.phase<>'owned' or not normal_work
   or scan.id is distinct from p_scan or scan.status<>'submitting' or scan.claim_lease is distinct from p_lease
   or scan.provider_task_id is not null or scan.priority_room_at_claim
   or scope is null then return 'false'::jsonb;end if;
  update platform_private.mobilerun_reply_scans set status='queued',claim_lease=null,warm_priority_deferred=true,priority_room_at_claim=false,updated_at=clock_timestamp() where id=p_scan;
  return 'true'::jsonb;
 when 'defer_room' then
  if not verified or scan.id is distinct from p_scan or scan.status<>'submitting' or scan.claim_lease is distinct from p_lease or scan.provider_task_id is not null then return 'false'::jsonb;end if;
  update platform_private.mobilerun_reply_scans set status='queued',claim_lease=null,warm_priority_deferred=true,priority_room_at_claim=false,updated_at=clock_timestamp() where id=p_scan;
  return 'true'::jsonb;
 when 'abandon' then
  -- Ambiguous submissions/receipts never queue themselves again.
  -- Caller observes device nonbusy before abandoning an in-flight task.
  if scan.id is distinct from p_scan or scan.id is null then return 'false'::jsonb;end if;
  update platform_private.mobilerun_reply_scans set status='review',results=null,updated_at=clock_timestamp() where id=scan.id;
  return 'true'::jsonb;
 else return null;
 end case;
end $$;

-- Signed device hints choose only legal work and are never permission to boot.
-- An extra status read for a manually opened idle phone is possible only when
-- there is a current eligible reference or managed work; the raw device state
-- is fetched again by the existing trusted worker after acquiring the lease.
create function public.mobilerun_relay_ready_hint_work(p_ready boolean)
returns jsonb language plpgsql security definer set search_path='' as $$
declare work jsonb; chosen uuid; cyc uuid;
begin
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 work:=public.mobilerun_relay_next_work();if work is not null then return work;end if;
 if exists(select 1 from platform_private.mobilerun_booking_relay_lanes where phase<>'off' or lease_until>clock_timestamp())
 or exists(select 1 from platform_private.mobilerun_reply_scans where status in('submitting','running'))
 or exists(select 1 from platform_private.mobilerun_booking_relay_jobs where status in('submitting','running')) then return null;end if;
 select phone_cycle into cyc from platform_private.mobilerun_reply_runtime where singleton;
 if p_ready=false then
  select r.cycle_tenant into chosen from platform_private.mobilerun_reply_runtime r join platform_private.mobilerun_booking_relay_lanes l on l.tenant_id=r.cycle_tenant where r.singleton and r.phone_cycle is not null and not r.cycle_managed and l.enabled;
 elsif p_ready and coalesce(platform_private.mobilerun_reply_verified(),false) then
  select cfg.tenant_id into chosen from platform_private.mobilerun_reply_settings cfg join platform_private.mobilerun_booking_relay_lanes l using(tenant_id)
   where cfg.enabled and l.enabled and exists(select 1 from platform_private.mobilerun_destination_targets(cfg.tenant_id) d where d.route_mode='dedicated'
    and exists(select 1 from platform_private.mobilerun_reply_candidates_scoped(cfg.tenant_id,d.destination_id,20,cyc,null))) order by cfg.next_check_at,cfg.tenant_id limit 1;
 end if;
 if chosen is null then return null;end if;
 return jsonb_build_object('tenantId',chosen,'replyRelevant',true);
end $$;
revoke all on function public.mobilerun_relay_ready_hint_work(boolean) from public,anon,authenticated,service_role;
grant execute on function public.mobilerun_relay_ready_hint_work(boolean) to service_role;

-- Preserve existing replay receipt namespace; the signed state hint only
-- controls whether to consider ready or stopped reconciliation.
create function public.mobilerun_relay_webhook_wake_device(p_event uuid,p_ready boolean)
returns boolean language plpgsql security definer set search_path='' as $$
begin
 if p_event is null or p_ready is null then return false;end if;
 delete from platform_private.mobilerun_device_webhook_receipts where received_at<clock_timestamp()-interval '25 hours';
 insert into platform_private.mobilerun_device_webhook_receipts(event_id) values(p_event) on conflict do nothing;
 if not found then return false;end if;
 return public.mobilerun_relay_ready_hint_work(p_ready) is not null;
end $$;
revoke all on function public.mobilerun_relay_webhook_wake_device(uuid,boolean) from public,anon,authenticated,service_role;
grant execute on function public.mobilerun_relay_webhook_wake_device(uuid,boolean) to service_role;

create or replace function platform_private.mobilerun_relay_next_tenant_normal()
returns uuid language plpgsql security definer set search_path='' as $$
declare owners uuid[]; active uuid[]; owner_phase text; candidate uuid;
begin
 if exists(select 1 from platform_private.mobilerun_booking_relay_lanes where lease_until>clock_timestamp()) then return null;end if;
 select array(select tenant_id from platform_private.mobilerun_booking_relay_lanes where phase<>'off' limit 2) into owners;
 select array(select tenant_id from platform_private.mobilerun_booking_relay_jobs where status in ('submitting','running') limit 2) into active;
 if cardinality(owners)>1 or cardinality(active)>1 then return null;end if;
 if owners[1] is not null then
  select phase into owner_phase from platform_private.mobilerun_booking_relay_lanes where tenant_id=owners[1];
  if owner_phase='review' or (active[1] is not null and active[1]<>owners[1]) then return null;end if;
  if owner_phase in ('starting','stopping') then return owners[1];end if;
 end if;
 if active[1] is not null then return active[1];end if;
 candidate:=platform_private.mobilerun_relay_ordinary_candidate();
 return coalesce(candidate,owners[1]);
end $$;


create or replace function platform_private.mobilerun_relay_claim(p_tenant uuid,p_lease uuid)
returns uuid language plpgsql set search_path='' as $$
declare
 oldest record;
 recent record;
 preferred uuid;
 claimed uuid;
 observed_at timestamptz:=clock_timestamp();
begin
 perform 1 from platform_private.mobilerun_booking_relay_lanes
 where tenant_id=p_tenant and enabled and phase='owned'
   and lease_id=p_lease and lease_until>clock_timestamp() for update;
 if not found then return null;end if;
 if exists(select 1 from platform_private.mobilerun_booking_relay_jobs j
   where j.tenant_id=p_tenant and j.status in ('submitting','running'))then return null;end if;

 select q.id,q.created_at into oldest from platform_private.mobilerun_booking_relay_jobs q
  where q.tenant_id=p_tenant and q.status='queued'
   and platform_private.mobilerun_queue_disposition(q) is null
  order by q.created_at,q.id limit 1;
 if not found then return null;end if;
 preferred:=oldest.id;
 select q.id into preferred from platform_private.mobilerun_booking_relay_jobs q join platform_private.mobilerun_warm_room() r
  on r.tenant_id=q.tenant_id and r.destination_id=q.destination_id and r.route_epoch=q.route_epoch
 where q.tenant_id=p_tenant and q.status='queued' and platform_private.mobilerun_queue_disposition(q) is null order by q.created_at,q.id limit 1;
 if preferred is not null then
  update platform_private.mobilerun_booking_relay_jobs j set status='submitting',updated_at=clock_timestamp()
  where j.id=preferred and j.tenant_id=p_tenant and j.status='queued' and platform_private.mobilerun_queue_disposition(j) is null returning j.id into claimed;
  return claimed;
 end if;
 preferred:=oldest.id;

 -- Retain the old receipt hint only for a lane already in flight at migration.
 -- Once a cycle exists, an invalid/moved room must fall back to FIFO rather
 -- than reusing an older ordinary receipt after a later reply moved it.
 if oldest.created_at>observed_at-interval '4 minutes' and not exists(
   select 1 from platform_private.mobilerun_reply_runtime where phone_cycle is not null) then
  select j.tenant_id,j.status,j.provider_task_id is not null as has_task,
   j.destination_id,j.route_mode,j.route_epoch,j.updated_at into recent from platform_private.mobilerun_booking_relay_jobs j
   where j.status in ('sent','review') and j.updated_at>=observed_at-interval '45 seconds'
   order by j.updated_at desc,j.id desc limit 1;
  if found and recent.tenant_id=p_tenant and recent.status='sent'
   and recent.has_task and recent.destination_id is not null
   and recent.route_mode='dedicated' and recent.route_epoch is not null then
   select q.id into preferred from platform_private.mobilerun_booking_relay_jobs q
    where q.tenant_id=p_tenant and q.status='queued'
     and q.destination_id=recent.destination_id and q.route_epoch=recent.route_epoch
     and q.route_mode='dedicated' and q.created_at<=recent.updated_at
     and platform_private.mobilerun_queue_disposition(q) is null
    order by q.created_at,q.id limit 1;
   preferred:=coalesce(preferred,oldest.id);
  end if;
 end if;

 update platform_private.mobilerun_booking_relay_jobs j
 set status='submitting',updated_at=clock_timestamp()
 where j.id=preferred and j.tenant_id=p_tenant and j.status='queued'
  and platform_private.mobilerun_queue_disposition(j) is null
 returning j.id into claimed;
 return claimed;
end $$;

create or replace function public.mobilerun_relay_claim_warm(p_tenant uuid,p_lease uuid,p_finished uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare next_tenant uuid; until_at timestamptz;
begin
 if p_tenant is null or p_lease is null or p_finished is null then return null;end if;
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 select l.lease_until into until_at from platform_private.mobilerun_booking_relay_lanes l
 where l.tenant_id=p_tenant and l.enabled and l.phase='owned' and l.lease_id=p_lease
  and l.lease_until>clock_timestamp() for update;
 if not found then return null;end if;
 -- A durable successful provider outcome from this lease, never an unknown
 -- submission or a historical receipt from another shop or prior lease.
 if not exists(select 1 from platform_private.mobilerun_booking_relay_jobs j
  where j.id=p_finished and j.tenant_id=p_tenant and j.status='sent'
    and j.provider_task_id is not null and j.updated_at>=until_at-interval '45 seconds')
 then return null;end if;
 if exists(select 1 from platform_private.mobilerun_booking_relay_jobs j
   where j.status in ('submitting','running')) then return null;end if;
 -- Exactly the scheduler's current global ordering. If another shop is
 -- older, release this lease and let the normal scheduler hand it over.
 -- Do not switch rooms while a safe exact same-room reply is awaiting inspection.
 if coalesce(platform_private.mobilerun_reply_verified(),false) then
  perform platform_private.mobilerun_reply_plan_warm();
  if exists(select 1 from platform_private.mobilerun_reply_scans x where x.status='queued' and x.tenant_id=p_tenant and not x.warm_priority_deferred and platform_private.mobilerun_reply_priority_room(x.tenant_id,x.destination_id,x.route_epoch) and platform_private.mobilerun_reply_scan_scope(x.id) is not null) then return null;end if;
 end if;
 next_tenant:=platform_private.mobilerun_relay_ordinary_candidate();
 if next_tenant is distinct from p_tenant then return null;end if;
 return public.mobilerun_relay_worker(p_tenant,'claim',p_lease,null,null);
end $$;

create or replace function platform_private.mobilerun_reply_claim(p_tenant uuid,p_lease uuid)
returns jsonb language plpgsql set search_path='' as $fn$
declare scan platform_private.mobilerun_reply_scans; scope jsonb; normal_work boolean;
begin
 if p_tenant is null or p_lease is null then return null;end if;
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 perform 1 from platform_private.mobilerun_booking_relay_lanes
 where tenant_id=p_tenant and enabled and phase='owned' and lease_id=p_lease
 and lease_until>clock_timestamp() for update;
 if not found then return null;end if;
 if exists(select 1 from platform_private.mobilerun_reply_scans where status in('submitting','running'))
 or exists(select 1 from platform_private.mobilerun_booking_relay_jobs j where j.status in('submitting','running'))
 then return null;end if;
 normal_work:=platform_private.mobilerun_relay_ordinary_candidate() is not null;
 for scan in select * from platform_private.mobilerun_reply_scans
 where tenant_id=p_tenant and status='queued' and (not normal_work or (not warm_priority_deferred and platform_private.mobilerun_reply_priority_room(tenant_id,destination_id,route_epoch)))
 order by platform_private.mobilerun_reply_priority_room(tenant_id,destination_id,route_epoch) desc,created_at,id limit 20 for update
 loop
  scope:=platform_private.mobilerun_reply_scan_scope(scan.id);
  if scope is null then
   update platform_private.mobilerun_reply_scans set status='cancelled',updated_at=clock_timestamp() where id=scan.id;
   continue;
  end if;
  if not exists(select 1 from platform_private.mobilerun_booking_relay_lanes
   where tenant_id=p_tenant and lease_id=p_lease and lease_until>clock_timestamp()) then return null;end if;
  update platform_private.mobilerun_reply_scans set status='submitting',claim_lease=p_lease,priority_room_at_claim=normal_work,updated_at=clock_timestamp() where id=scan.id;
  return scope||jsonb_build_object('id',scan.id,'dispatchLease',p_lease,'priorityRoom',normal_work);
 end loop;
 return null;
end $fn$;

create or replace function platform_private.mobilerun_reply_authorize_scope(
 p_tenant uuid,p_lease uuid,p_scan uuid,p_task text,p_chat text,p_refs uuid[]
) returns boolean language plpgsql set search_path='' as $$
declare scan platform_private.mobilerun_reply_scans; scope jsonb; refs uuid[];
begin
 if p_tenant is null or p_lease is null or p_scan is null or p_chat is null
 or p_refs is null or cardinality(p_refs) not between 1 and 20
 or array_position(p_refs,null) is not null
 or cardinality(p_refs)<>(select count(distinct r) from unnest(p_refs) r)
 or (p_task is not null and p_task !~ '^[A-Za-z0-9-]{1,100}$') then return false;end if;
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 perform 1 from platform_private.mobilerun_booking_relay_lanes
 where tenant_id=p_tenant and enabled and phase='owned' and lease_id=p_lease
 and lease_until>clock_timestamp() for update;
 if not found then return false;end if;
 select * into scan from platform_private.mobilerun_reply_scans
 where id=p_scan and tenant_id=p_tenant for update;
 if not found then return false;end if;
 if p_task is null then
  if scan.status<>'submitting' or scan.claim_lease is distinct from p_lease
  or scan.provider_task_id is not null
  or exists(select 1 from platform_private.mobilerun_booking_relay_jobs j
   join platform_private.mobilerun_booking_relay_lanes l using(tenant_id)
   where j.status in('submitting','running') or
   (l.enabled and j.status='queued' and platform_private.mobilerun_queue_disposition(j) is null and
    (not scan.priority_room_at_claim or scan.warm_priority_deferred or not platform_private.mobilerun_reply_priority_room(scan.tenant_id,scan.destination_id,scan.route_epoch))))
  then return false;end if;
 elsif scan.status<>'running' or scan.provider_task_id is distinct from p_task then return false;
 end if;
 scope:=platform_private.mobilerun_reply_scan_scope(p_scan);
 if scope is null or scope->>'chat' is distinct from p_chat then return false;end if;
 select array_agg(value::uuid) into refs from jsonb_array_elements_text(scope->'references');
 if refs is null or not (p_refs<@refs and refs<@p_refs) then return false;end if;
 return exists(select 1 from platform_private.mobilerun_booking_relay_lanes
  where tenant_id=p_tenant and lease_id=p_lease and lease_until>clock_timestamp());
end $$;

DO $worker_lock$
DECLARE d text; anchor constant text:=$anchor$ select * into lane from platform_private.mobilerun_booking_relay_lanes$anchor$;
 snapshot_anchor constant text:=$anchor$return jsonb_build_object('phase',lane.phase,'enabled',lane.enabled,'queued',queued,$anchor$;
BEGIN
 d:=pg_get_functiondef('public.mobilerun_relay_worker(uuid,text,uuid,uuid,text)'::regprocedure);
 IF length(d)-length(replace(d,anchor,''))<>length(anchor) THEN RAISE EXCEPTION 'RELAY_WARM_RECONCILE_LOCK_DRIFT';END IF;
 d:=replace(d,anchor,$new$ if p_action='reconcile' then perform pg_catalog.pg_advisory_xact_lock(1936588913,1);end if;
 select * into lane from platform_private.mobilerun_booking_relay_lanes$new$);
 IF length(d)-length(replace(d,snapshot_anchor,''))<>length(snapshot_anchor) THEN RAISE EXCEPTION 'RELAY_WARM_SNAPSHOT_DRIFT';END IF;
 EXECUTE replace(d,snapshot_anchor,$new$return jsonb_build_object('externalReadyOwner',exists(select 1 from platform_private.mobilerun_reply_runtime where singleton and phone_cycle is not null and not cycle_managed),'phase',lane.phase,'enabled',lane.enabled,'queued',queued,$new$);
END $worker_lock$;
revoke all on function public.mobilerun_relay_stop_after_receipt(uuid,uuid,uuid), public.mobilerun_relay_claim_warm(uuid,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.mobilerun_relay_stop_after_receipt(uuid,uuid,uuid), public.mobilerun_relay_claim_warm(uuid,uuid,uuid) to service_role;
revoke all on function platform_private.mobilerun_relay_reconcile_start(uuid,uuid) from public,anon,authenticated,service_role;
notify pgrst,'reload schema';

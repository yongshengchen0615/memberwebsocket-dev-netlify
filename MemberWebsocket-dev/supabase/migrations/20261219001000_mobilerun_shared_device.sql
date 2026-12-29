-- A single TEST phone can have only one live lease. Enqueue and stop share
-- a transaction lock taken before lane rows. Old leases never move shops.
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
  if owner_phase<>'owned' or not target.enabled or not exists(
   select 1 from platform_private.mobilerun_booking_relay_jobs where tenant_id=p_tenant and status='queued'
  ) then return null;end if;
  update platform_private.mobilerun_booking_relay_lanes set phase='off',lease_id=null,lease_until=null,idle_since=null
   where tenant_id=owners[1];
  target.phase:='owned';
 end if;
 update platform_private.mobilerun_booking_relay_lanes set phase=target.phase,
  lease_id=gen_random_uuid(),lease_until=clock_timestamp()+interval '45 seconds'
 where tenant_id=p_tenant returning lease_id into result;
 return result;
end $$;


create or replace function platform_private.mobilerun_relay_enqueue(p_tenant uuid,p_booking uuid,p_version timestamptz,p_kind text default 'created')
returns boolean language plpgsql set search_path='' as $$
declare v_count integer;
begin
 perform pg_catalog.pg_advisory_xact_lock(1936588913, 1);
 perform 1 from platform_private.mobilerun_booking_relay_lanes
 where tenant_id=p_tenant and enabled for update;
 if not found then return false;end if;
 -- This compatibility helper is for an unmigrated legacy route only.
 if exists(select 1 from platform_private.mobilerun_route_modes where tenant_id=p_tenant)
 or exists(select 1 from platform_private.mobilerun_dispatch_events
  where tenant_id=p_tenant and booking_id=p_booking and event_kind=p_kind) then return false;end if;
 insert into platform_private.mobilerun_booking_relay_jobs(tenant_id,booking_id,booking_version,event_kind)
 values(p_tenant,p_booking,p_version,p_kind) on conflict do nothing;
 get diagnostics v_count=row_count;
 if v_count=1 then
  update platform_private.mobilerun_booking_relay_lanes set idle_since=null where tenant_id=p_tenant;
 end if;
 return v_count=1;
end $$;

create or replace function platform_private.mobilerun_relay_enqueue_snapshot(
 p_tenant uuid,p_booking uuid,p_version timestamptz,p_kind text,p_payload jsonb,p_acceptance boolean
) returns boolean language plpgsql set search_path='' as $$
declare configured boolean; v_count integer;
begin
 perform pg_catalog.pg_advisory_xact_lock(1936588913, 1);
 if p_kind is null or p_kind not in ('created','cancelled') or p_payload is null
  or jsonb_typeof(p_payload)<>'object' or p_acceptance is null then return false;end if;

 -- One lane lock fences enqueue/stop and prevents racing event duplicates.
 perform 1 from platform_private.mobilerun_booking_relay_lanes
 where tenant_id=p_tenant and enabled for update;
 if not found then return false;end if;
 select exists(select 1 from platform_private.mobilerun_route_modes where tenant_id=p_tenant) into configured;
 if configured and p_acceptance then return false;end if;
 if exists(select 1 from platform_private.mobilerun_booking_relay_jobs
  where tenant_id=p_tenant and booking_id=p_booking and event_kind=p_kind) then return false;end if;
 insert into platform_private.mobilerun_dispatch_events(tenant_id,booking_id,event_kind)
 values(p_tenant,p_booking,p_kind) on conflict do nothing;
 if not found then return false;end if;

 if configured then
  insert into platform_private.mobilerun_booking_relay_jobs(tenant_id,booking_id,booking_version,event_kind,
   event_payload,destination_id,chat_name,route_epoch,route_mode)
  select p_tenant,p_booking,p_version,p_kind,p_payload,d.destination_id,d.chat_name,d.route_epoch,d.route_mode
  from platform_private.mobilerun_destination_targets(p_tenant) d;
 else
  insert into platform_private.mobilerun_booking_relay_jobs(tenant_id,booking_id,booking_version,event_kind,event_payload,acceptance_only)
  values(p_tenant,p_booking,p_version,p_kind,p_payload,p_acceptance);
 end if;
 get diagnostics v_count=row_count;
 if v_count>0 then
  update platform_private.mobilerun_booking_relay_lanes set idle_since=null where tenant_id=p_tenant;
 end if;
 return v_count>0;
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
  where j.status in ('submitting','running') or (l.enabled and j.status='queued'))then return false;end if;
 update platform_private.mobilerun_booking_relay_lanes set phase='stopping' where tenant_id=p_tenant;
 return true;
end $$;

create or replace function public.mobilerun_relay_worker(p_tenant uuid,p_action text,p_lease uuid default null,
 p_job uuid default null,p_value text default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
 lane platform_private.mobilerun_booking_relay_lanes%rowtype;
 active platform_private.mobilerun_booking_relay_jobs%rowtype;
 matched boolean;
 queued integer;
 new_id uuid;
begin
 if p_tenant is null then return null;end if;
 if p_action='acquire' then return to_jsonb(platform_private.mobilerun_relay_acquire(p_tenant));end if;
 if p_lease is null then return null;end if;
 if p_action='reserve_stop' then
   return to_jsonb(platform_private.mobilerun_relay_reserve_stop(p_tenant,p_lease));
 end if;
 select * into lane from platform_private.mobilerun_booking_relay_lanes
 where tenant_id=p_tenant and lease_id=p_lease and lease_until>clock_timestamp() for update;
 if not found then return null;end if;
 case p_action
 when 'snapshot' then
   select count(*)::int into queued from platform_private.mobilerun_booking_relay_jobs
   where tenant_id=p_tenant and status='queued';
   select * into active from platform_private.mobilerun_booking_relay_jobs
   where tenant_id=p_tenant and status in ('submitting','running');
   return jsonb_build_object('phase',lane.phase,'enabled',lane.enabled,'queued',queued,
    'idleGraceElapsed',coalesce(lane.idle_since<=clock_timestamp()-interval '12 seconds',false),
    'active',case when active.id is not null then jsonb_build_object('id',active.id,'state',active.status,
     'destination',coalesce(active.chat_name,'櫃檯通知(測試)'),
     'taskId',active.provider_task_id,'expired',active.updated_at<clock_timestamp()-interval '3 minutes',
     'checkDue',active.webhook_seen or active.updated_at<clock_timestamp()-interval '3 minutes') end);
 when 'resume' then
   return to_jsonb(platform_private.mobilerun_relay_reserve_start(p_tenant,p_lease));
 when 'claim' then
   new_id:=platform_private.mobilerun_relay_claim(p_tenant,p_lease);
   select * into active from platform_private.mobilerun_booking_relay_jobs where id=new_id and tenant_id=p_tenant;
   if not found then return null;end if;
   return jsonb_build_object('id',active.id,'bookingId',active.booking_id,'bookingVersion',active.booking_version,'eventKind',active.event_kind,
    'destination',coalesce(active.chat_name,'櫃檯通知(測試)'));
 when 'record_task' then
   update platform_private.mobilerun_booking_relay_jobs set status='running',provider_task_id=p_value,updated_at=clock_timestamp()
   where tenant_id=p_tenant and id=p_job and status='submitting' and p_value ~ '^[a-zA-Z0-9-]{1,100}$';
   matched:=found;
 when 'finish' then
   update platform_private.mobilerun_booking_relay_jobs set status=p_value,updated_at=clock_timestamp()
   where tenant_id=p_tenant and id=p_job and ((status='running' and p_value in ('sent','review')) or
      (status='submitting' and p_value in ('review','cancelled')));
   matched:=found;
 when 'mark_idle' then
   return to_jsonb(platform_private.mobilerun_relay_mark_idle(p_tenant,p_lease));
 when 'reconcile' then
   return to_jsonb(platform_private.mobilerun_relay_reconcile_device(p_tenant,p_lease,p_value));
 when 'release' then
   update platform_private.mobilerun_booking_relay_lanes set lease_id=null,lease_until=null where tenant_id=p_tenant;
   matched:=found;
 else
   return null;
 end case;
 return to_jsonb(matched);
end $$;

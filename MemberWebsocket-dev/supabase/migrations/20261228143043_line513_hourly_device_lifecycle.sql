-- TEST hourly boot policy, off by default. Recognition may also inspect an
-- already-ready approved route, without implicitly taking ownership of a
-- manually opened phone or enabling any retired recognition mechanism.
create table platform_private.mobilerun_llm_hourly_policy(
 singleton boolean primary key default true check(singleton),
 enabled boolean not null default false, revision uuid not null default gen_random_uuid(),
 next_due_at timestamptz, cycle_tenant uuid,cycle_device uuid,cycle_until timestamptz
);
insert into platform_private.mobilerun_llm_hourly_policy(singleton) values(true);
alter table platform_private.mobilerun_llm_hourly_policy enable row level security;
revoke all on platform_private.mobilerun_llm_hourly_policy from public,anon,authenticated,service_role;
-- A device which reaches its bounded cycle limit must not keep selecting
-- the same earlier tenant indefinitely on subsequent hourly cycles.
create table platform_private.mobilerun_llm_hourly_visits(
 tenant_id uuid not null,device_id uuid not null,last_visit_at timestamptz not null,
 primary key(tenant_id,device_id)
);
alter table platform_private.mobilerun_llm_hourly_visits enable row level security;
revoke all on platform_private.mobilerun_llm_hourly_visits from public,anon,authenticated,service_role;

create function public.platform_mobilerun_llm_hourly_settings(p_actor text,p_action text,p_enabled boolean default null,p_revision uuid default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare policy platform_private.mobilerun_llm_hourly_policy;
begin
 perform platform_private.mobilerun_require_platform_root(p_actor);
 if p_action not in ('read','save') or p_action is null then return null;end if;
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 select * into strict policy from platform_private.mobilerun_llm_hourly_policy where singleton for update;
 if p_action='save' then
  if p_enabled is null or p_revision is distinct from policy.revision then return null;end if;
  if p_enabled is distinct from policy.enabled then
   update platform_private.mobilerun_llm_hourly_policy set enabled=p_enabled,revision=gen_random_uuid(),
    next_due_at=case when p_enabled then clock_timestamp() else null end
    where singleton returning * into policy;
  end if;
 end if;
 return jsonb_build_object('enabled',policy.enabled,'revision',policy.revision,'intervalMinutes',60);
end $$;
revoke all on function public.platform_mobilerun_llm_hourly_settings(text,text,boolean,uuid) from public,anon,authenticated,service_role;
grant execute on function public.platform_mobilerun_llm_hourly_settings(text,text,boolean,uuid) to service_role;

-- A source, not a room name, determines whether a recognition cycle can
-- use an existing approved device. No eligible sealed future booking => no boot.
create function platform_private.mobilerun_llm_boot_candidate(p_device uuid,p_tenant uuid)
returns uuid language sql volatile set search_path='' as $$
 select j.tenant_id from platform_private.mobilerun_booking_relay_jobs j
 join platform_private.mobilerun_booking_relay_lanes lane on lane.tenant_id=j.tenant_id
 join platform_private.mobilerun_llm_backend_original_receipts r on r.job_id=j.id
 join platform_private.mobilerun_llm_backend_route_identity i on i.id=r.route_identity_id
 where lane.enabled and (p_tenant is null or j.tenant_id=p_tenant)
 and (p_device is null or i.device_id=p_device)
 and j.event_kind='created' and j.status='sent' and r.sealed_at is not null
 and r.provider_task_id=j.provider_task_id and r.expires_at>clock_timestamp()+interval '2 minutes'
 and platform_private.mobilerun_llm_source_current_route(j,i.device_id,i.official_account_id)=i.id
 and platform_private.mobilerun_llm_configured_source_matches(r.reference,j.tenant_id,j.booking_id,j.destination_id,j.route_epoch,j.chat_name,j.booking_version)
 and not exists(select 1 from platform_private.mobilerun_llm_backend_scans s where s.job_id=j.id
   and s.created_at>clock_timestamp()-interval '5 minutes')
 and not exists(select 1 from platform_private.mobilerun_llm_backend_scans s where s.device_id=i.device_id
   and s.status in ('claimed','navigating','running') and s.expires_at>clock_timestamp())
 order by coalesce((select visit.last_visit_at from platform_private.mobilerun_llm_hourly_visits visit
  where visit.tenant_id=j.tenant_id and visit.device_id=i.device_id),'-infinity'::timestamptz),
 r.expires_at,j.id limit 1
$$;
revoke all on function platform_private.mobilerun_llm_boot_candidate(uuid,uuid) from public,anon,authenticated,service_role;

create function platform_private.mobilerun_llm_hourly_due(p_device uuid,p_external boolean)
returns uuid language plpgsql set search_path='' as $$
begin
 if p_external is null or exists(select 1 from platform_private.mobilerun_booking_relay_lanes
  where phase<>'off' or lease_until>clock_timestamp())
 or exists(select 1 from platform_private.mobilerun_booking_relay_jobs where status in ('queued','submitting','running')) then return null;end if;
 if not p_external and not exists(select 1 from platform_private.mobilerun_llm_hourly_policy where singleton and enabled
  and next_due_at<=clock_timestamp()) then return null;end if;
 return platform_private.mobilerun_llm_boot_candidate(p_device,null);
end $$;
revoke all on function platform_private.mobilerun_llm_hourly_due(uuid,boolean) from public,anon,authenticated,service_role;

create function public.mobilerun_llm_hourly_next_work(p_device uuid,p_external boolean)
returns jsonb language plpgsql security definer set search_path='' as $$
declare tenant uuid;
begin
 if p_device is null or p_external is null then return null;end if;
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 if public.mobilerun_relay_next_tenant() is not null then return null;end if;
 tenant:=platform_private.mobilerun_llm_hourly_due(p_device,p_external);
 return case when tenant is not null then jsonb_build_object('tenantId',tenant,'llmHourly',not p_external,'llmExternal',p_external) else null end;
end $$;
revoke all on function public.mobilerun_llm_hourly_next_work(uuid,boolean) from public,anon,authenticated,service_role;
grant execute on function public.mobilerun_llm_hourly_next_work(uuid,boolean) to service_role;

-- Only the authenticated Edge worker can call this, after fresh device
-- status. All mutations use the existing shared lane and advisory lock.
create function public.mobilerun_llm_hourly_worker(p_tenant uuid,p_lease uuid,p_device uuid,p_action text)
returns boolean language plpgsql security definer set search_path='' as $$
declare lane platform_private.mobilerun_booking_relay_lanes; policy platform_private.mobilerun_llm_hourly_policy; next_tenant uuid;
begin
 if p_action is null or p_action not in ('reserve','adopt','ready','handoff') or p_device is null then return false;end if;
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 select * into strict lane from platform_private.mobilerun_booking_relay_lanes where tenant_id=p_tenant and enabled
  and lease_id=p_lease and lease_until>clock_timestamp() for update nowait;
 if exists(select 1 from platform_private.mobilerun_booking_relay_lanes where tenant_id<>p_tenant
  and (phase<>'off' or lease_until>clock_timestamp()))
 or exists(select 1 from platform_private.mobilerun_booking_relay_jobs where status in ('queued','submitting','running'))
 then return false;end if;
 select * into strict policy from platform_private.mobilerun_llm_hourly_policy where singleton for update;
 if p_action='handoff' then
  -- Only the already-managed scheduled cycle, current live owner lease and
  -- globally idle device can hand off. No caller-selected tenant/room.
  -- The old lease stays held until its normal worker finally releases it.
  if lane.phase<>'owned' or not policy.enabled or policy.cycle_tenant is distinct from p_tenant
    or policy.cycle_device is distinct from p_device or policy.cycle_until<=clock_timestamp()
    or platform_private.mobilerun_llm_scan_pending(p_tenant,p_lease,p_device)
    or exists(select 1 from platform_private.mobilerun_llm_backend_scans s where s.device_id=p_device
       and s.status in ('claimed','navigating','running') and s.expires_at>clock_timestamp())
    or not exists(select 1 from platform_private.mobilerun_reply_runtime where singleton and phone_cycle is not null
       and cycle_managed and cycle_tenant=p_tenant for update nowait) then return false;end if;
  next_tenant:=platform_private.mobilerun_llm_boot_candidate(p_device,null);
  if next_tenant is null or next_tenant=p_tenant then return false;end if;
  perform 1 from platform_private.mobilerun_booking_relay_lanes where tenant_id=next_tenant and enabled
    and phase='off' and (lease_until is null or lease_until<=clock_timestamp()) for update nowait;
  if not found then return false;end if;
  update platform_private.mobilerun_booking_relay_lanes set phase='off',idle_since=null where tenant_id=p_tenant;
  update platform_private.mobilerun_booking_relay_lanes set phase='owned',idle_since=null where tenant_id=next_tenant;
  update platform_private.mobilerun_reply_runtime set cycle_tenant=next_tenant where singleton;
  update platform_private.mobilerun_llm_hourly_policy set cycle_tenant=next_tenant where singleton;
  insert into platform_private.mobilerun_llm_hourly_visits(tenant_id,device_id,last_visit_at)
   values(next_tenant,p_device,clock_timestamp()) on conflict(tenant_id,device_id) do update set last_visit_at=excluded.last_visit_at;
  return true;
 end if;
 if platform_private.mobilerun_llm_boot_candidate(p_device,p_tenant) is distinct from p_tenant then return false;end if;
 if p_action='ready' then
  if lane.phase<>'starting' or not policy.enabled or policy.cycle_tenant is distinct from p_tenant
  or policy.cycle_device is distinct from p_device or policy.cycle_until<=clock_timestamp() then return false;end if;
  update platform_private.mobilerun_booking_relay_lanes set phase='owned',idle_since=null where tenant_id=p_tenant;
  return true;
 end if;
 if lane.phase<>'off' then return false;end if;
 if p_action='reserve' then
  if not policy.enabled or policy.next_due_at is null or policy.next_due_at>clock_timestamp() then return false;end if;
  update platform_private.mobilerun_llm_hourly_policy set next_due_at=clock_timestamp()+interval '1 hour',
   cycle_tenant=p_tenant,cycle_device=p_device,cycle_until=clock_timestamp()+interval '3 minutes' where singleton;
  -- Existing starting transition trigger owns and tracks this managed cycle.
  insert into platform_private.mobilerun_llm_hourly_visits(tenant_id,device_id,last_visit_at)
   values(p_tenant,p_device,clock_timestamp()) on conflict(tenant_id,device_id) do update set last_visit_at=excluded.last_visit_at;
  update platform_private.mobilerun_booking_relay_lanes set phase='starting',idle_since=null where tenant_id=p_tenant;
  return true;
 end if;
 -- A physically ready, idle phone was opened outside this worker. We may
 -- inspect the approved room, but normal external-idle release will not
 -- stop that phone. No retired reply capability is re-enabled.
 update platform_private.mobilerun_reply_runtime set phone_cycle=gen_random_uuid(),cycle_started_at=clock_timestamp(),
  cycle_managed=false,cycle_tenant=p_tenant where singleton;
 if not found then return false;end if;
 update platform_private.mobilerun_booking_relay_lanes set phase='owned',idle_since=null where tenant_id=p_tenant;
 if policy.enabled and policy.next_due_at<=clock_timestamp() then
  update platform_private.mobilerun_llm_hourly_policy set next_due_at=clock_timestamp()+interval '1 hour' where singleton;
 end if;
 return true;
exception when no_data_found or lock_not_available then return false;
end $$;
revoke all on function public.mobilerun_llm_hourly_worker(uuid,uuid,uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.mobilerun_llm_hourly_worker(uuid,uuid,uuid,text) to service_role;

-- Use existing cron and signed device wake. A wake is only a hint; the
-- deployment gate and fresh provider status still precede every boot/read.
do $patch$
declare d text; marker text:='if public.mobilerun_relay_next_tenant() is null then return;end if;';
begin
 d:=pg_get_functiondef('platform_private.mobilerun_relay_tick_when_needed()'::regprocedure);
 if length(d)-length(replace(d,marker,''))<>length(marker) then raise exception 'LINE513_HOURLY_CRON_DRIFT';end if;
 execute replace(d,marker,'if public.mobilerun_relay_next_tenant() is null and platform_private.mobilerun_llm_hourly_due(null,false) is null then return;end if;');
 marker:='return public.mobilerun_relay_ready_hint_work(p_ready) is not null;';
 d:=pg_get_functiondef('public.mobilerun_relay_webhook_wake_device(uuid,boolean)'::regprocedure);
 if length(d)-length(replace(d,marker,''))<>length(marker) then raise exception 'LINE513_HOURLY_WAKE_DRIFT';end if;
 execute replace(d,marker,'return public.mobilerun_relay_ready_hint_work(p_ready) is not null or (p_ready is true and platform_private.mobilerun_llm_hourly_due(null,true) is not null);');
end $patch$;

-- Reuse the existing root settings read; no extra user consent or identifier.
create or replace function public.platform_mobilerun_delivery_controls(p_actor text,p_tenant uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare quota jsonb;
begin
 quota:=public.platform_mobilerun_quota_settings(p_actor,p_tenant,'read',null,null);
 return jsonb_build_object('quota',quota,'forceAllRooms',platform_private.mobilerun_force_room_view(p_tenant),
 'llmHourly',public.platform_mobilerun_llm_hourly_settings(p_actor,'read',null,null));
end $$;

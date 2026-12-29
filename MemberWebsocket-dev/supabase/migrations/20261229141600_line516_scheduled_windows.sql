-- #516. Only the cold recognition schedule changes. The existing singleton
-- starts in legacy mode (SQL NULL), without moving its next tick, revision,
-- active cycle or switch. No cron, wake-up or booking mutation on install.

-- Compile one repeating Taipei day to its eligible minutes. A minute may
-- belong to only one window, even when two intervals would never fire at
-- the same time. Check half-open ranges, then iterate only the actual
-- ticks. Keep the original order of the settings for the editor.
create function platform_private.mobilerun_llm_window_minutes(p_windows jsonb)
returns integer[] language plpgsql immutable strict set search_path='' as $$
declare
 w jsonb;
 first_min integer; end_min integer; stride integer;
 occupied int4multirange:='{}'; segment int4multirange;
 ticks integer[]:='{}';
 time_pattern constant text:='^([01][0-9]|2[0-3]):[0-5][0-9]$';
begin
 if jsonb_typeof(p_windows)<>'array' then return null;end if;
 if jsonb_array_length(p_windows) not between 1 and 1440 then return null;end if;
 for w in select value from jsonb_array_elements(p_windows) loop
  if jsonb_typeof(w)<>'object' then return null;end if;
  if (w-array['start','end','intervalHours'])<>'{}'::jsonb
     or jsonb_typeof(w->'start') is distinct from 'string'
     or jsonb_typeof(w->'end') is distinct from 'string'
     or jsonb_typeof(w->'intervalHours') is distinct from 'number'
     or w->>'start' !~ time_pattern or w->>'end' !~ time_pattern
     or w->>'intervalHours' !~ '^([1-9]|1[0-9]|2[0-4])$' then return null;end if;
  first_min:=left(w->>'start',2)::integer*60+right(w->>'start',2)::integer;
  end_min:=left(w->>'end',2)::integer*60+right(w->>'end',2)::integer;
  if first_min=end_min then return null;end if;
  if end_min<first_min then end_min:=end_min+1440;end if;
  -- Split only the occupancy check at midnight. Keep a single origin
  -- for the interval, including all ticks on the following morning.
  segment:=int4multirange(int4range(first_min,least(end_min,1440)),
                          int4range(0,greatest(end_min-1440,0)));
  if occupied && segment then return null;end if;
  occupied:=occupied+segment;
  stride:=(w->>'intervalHours')::integer*60;
  for m in first_min..end_min-1 by stride loop
   ticks:=array_append(ticks,m%1440);
  end loop;
 end loop;
 return ticks;
end $$;
revoke all on function platform_private.mobilerun_llm_window_minutes(jsonb)
 from public,anon,authenticated,service_role;

alter table platform_private.mobilerun_llm_hourly_policy
 add column schedule_windows jsonb,
 add column last_slot_at timestamptz,
 add constraint mobilerun_llm_windows_valid check(schedule_windows is null
  or platform_private.mobilerun_llm_window_minutes(schedule_windows) is not null);

-- Inclusive of the current minute. The scheduled worker can tick several
-- times within it. Use wall-clock Taipei minutes, not the session timezone.
create function platform_private.mobilerun_llm_window_next(p_windows jsonb,p_at timestamptz)
returns timestamptz language plpgsql immutable strict set search_path='' as $$
declare
 moment timestamp:=date_trunc('minute',p_at at time zone 'Asia/Taipei');
 minute_of_day integer:=extract(hour from moment)::integer*60+extract(minute from moment)::integer;
 ticks integer[]:=platform_private.mobilerun_llm_window_minutes(p_windows);
 tick integer; distance integer:=1440;
begin
 if ticks is null then return null;end if;
 foreach tick in array ticks loop
  distance:=least(distance,(tick+1440-minute_of_day)%1440);
  exit when distance=0;
 end loop;
 return (moment+make_interval(mins=>distance)) at time zone 'Asia/Taipei';
end $$;
revoke all on function platform_private.mobilerun_llm_window_next(jsonb,timestamptz)
 from public,anon,authenticated,service_role;

-- next_due_at is a lower bound. An idle or missed tick must neither make a
-- later off-window minute eligible nor prevent the following scheduled tick.
create function platform_private.mobilerun_llm_window_due(
 p_windows jsonb,p_next_due_at timestamptz,p_last_slot_at timestamptz,p_at timestamptz
) returns boolean language plpgsql immutable set search_path='' as $$
begin
 if p_at is null or p_next_due_at is null or p_next_due_at>p_at then return false;end if;
 if p_last_slot_at>=date_trunc('minute',p_at,'UTC') then return false;end if;
 if p_windows is null then return true;end if;
 return coalesce(platform_private.mobilerun_llm_window_next(p_windows,p_at)=date_trunc('minute',p_at,'UTC'),false);
end $$;
revoke all on function platform_private.mobilerun_llm_window_due(jsonb,timestamptz,timestamptz,timestamptz)
 from public,anon,authenticated,service_role;

-- The existing delivery-controls read uses the original four-argument RPC.
-- Its old save action changes only the switch, preserving custom windows.
-- Use one lock and revision for an atomic switch + windows update.
create function platform_private.mobilerun_llm_schedule_settings(
 p_actor text,p_action text,p_enabled boolean,p_revision uuid,p_replace_windows boolean,p_windows jsonb
) returns jsonb language plpgsql set search_path='' as $$
declare
 policy platform_private.mobilerun_llm_hourly_policy;
 at_time timestamptz; next_tick timestamptz;
begin
 perform platform_private.mobilerun_require_platform_root(p_actor);
 if p_action is null or p_action not in ('read','save') then return null;end if;
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 select * into strict policy from platform_private.mobilerun_llm_hourly_policy where singleton for update;
 if p_action='save' then
  if p_enabled is null or p_revision is distinct from policy.revision then return null;end if;
  if not p_replace_windows then p_windows:=policy.schedule_windows;end if;
  if p_windows is not null and platform_private.mobilerun_llm_window_minutes(p_windows) is null then return null;end if;
  if p_enabled is distinct from policy.enabled or p_windows is distinct from policy.schedule_windows then
   at_time:=clock_timestamp();
   next_tick:=case
    when not p_enabled then null
    when p_windows is null then greatest(at_time,policy.last_slot_at+interval '1 hour')
    else platform_private.mobilerun_llm_window_next(p_windows,greatest(at_time,policy.last_slot_at+interval '1 minute'))
   end;
   update platform_private.mobilerun_llm_hourly_policy
   set enabled=p_enabled,schedule_windows=p_windows,revision=gen_random_uuid(),next_due_at=next_tick
   where singleton returning * into policy;
  end if;
 end if;
 return jsonb_build_object('enabled',policy.enabled,'revision',policy.revision,
  'intervalMinutes',60,'windows',policy.schedule_windows);
end $$;
revoke all on function platform_private.mobilerun_llm_schedule_settings(text,text,boolean,uuid,boolean,jsonb)
 from public,anon,authenticated,service_role;

create or replace function public.platform_mobilerun_llm_hourly_settings(
 p_actor text,p_action text,p_enabled boolean default null,p_revision uuid default null
) returns jsonb language sql security definer set search_path='' as $$
 select platform_private.mobilerun_llm_schedule_settings(p_actor,p_action,p_enabled,p_revision,false,null)
$$;
revoke all on function public.platform_mobilerun_llm_hourly_settings(text,text,boolean,uuid)
 from public,anon,authenticated,service_role;
grant execute on function public.platform_mobilerun_llm_hourly_settings(text,text,boolean,uuid) to service_role;

create function public.platform_mobilerun_llm_window_settings(
 p_actor text,p_enabled boolean,p_revision uuid,p_windows jsonb
) returns jsonb language sql security definer set search_path='' as $$
 select platform_private.mobilerun_llm_schedule_settings(p_actor,'save',p_enabled,p_revision,true,p_windows)
$$;
revoke all on function public.platform_mobilerun_llm_window_settings(text,boolean,uuid,jsonb)
 from public,anon,authenticated,service_role;
grant execute on function public.platform_mobilerun_llm_window_settings(text,boolean,uuid,jsonb) to service_role;

-- Preserve ordinary relay priority and externally owned ready-phone handling.
create or replace function platform_private.mobilerun_llm_hourly_due(p_device uuid,p_external boolean)
returns uuid language plpgsql set search_path='' as $$
begin
 if p_external is null or exists(select 1 from platform_private.mobilerun_booking_relay_lanes
  where phase<>'off' or lease_until>clock_timestamp())
 or exists(select 1 from platform_private.mobilerun_booking_relay_jobs where status in ('queued','submitting','running')) then return null;end if;
 -- Filter future ticks in the query before loading a potential TOASTed schedule.
 if not p_external and not exists(select 1 from platform_private.mobilerun_llm_hourly_policy
  where singleton and enabled and next_due_at<=clock_timestamp()
  and platform_private.mobilerun_llm_window_due(schedule_windows,next_due_at,last_slot_at,clock_timestamp())) then return null;end if;
 return platform_private.mobilerun_llm_boot_candidate(p_device,null);
end $$;
revoke all on function platform_private.mobilerun_llm_hourly_due(uuid,boolean)
 from public,anon,authenticated,service_role;

-- Keep the existing handoff and ready transitions independent of the minute
-- in which the device was started. Recheck only new reservations here.
create or replace function public.mobilerun_llm_hourly_worker(p_tenant uuid,p_lease uuid,p_device uuid,p_action text)
returns boolean language plpgsql security definer set search_path='' as $$
declare lane platform_private.mobilerun_booking_relay_lanes; policy platform_private.mobilerun_llm_hourly_policy; next_tenant uuid;
 at_time timestamptz; next_tick timestamptz; due_now boolean;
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
 at_time:=clock_timestamp();
 due_now:=policy.enabled and platform_private.mobilerun_llm_window_due(
  policy.schedule_windows,policy.next_due_at,policy.last_slot_at,at_time);
 if due_now then
  next_tick:=case when policy.schedule_windows is null then at_time+interval '1 hour'
   else platform_private.mobilerun_llm_window_next(policy.schedule_windows,at_time+interval '1 minute') end;
 end if;
 if p_action='reserve' then
  if not due_now then return false;end if;
  update platform_private.mobilerun_llm_hourly_policy
  set next_due_at=next_tick,last_slot_at=date_trunc('minute',at_time,'UTC'),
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
 if due_now then
  update platform_private.mobilerun_llm_hourly_policy
  set next_due_at=next_tick,last_slot_at=date_trunc('minute',at_time,'UTC') where singleton;
 end if;
 return true;
exception when no_data_found or lock_not_available then return false;
end $$;
revoke all on function public.mobilerun_llm_hourly_worker(uuid,uuid,uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.mobilerun_llm_hourly_worker(uuid,uuid,uuid,text) to service_role;

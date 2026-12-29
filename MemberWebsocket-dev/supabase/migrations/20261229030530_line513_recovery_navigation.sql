-- A successful original may have left the foreground before an idle tick.
-- Reserve at most one navigation POST for this receipt, even if the response
-- is lost. Its result is never evidence of an original, a reply or a booking.
alter table platform_private.mobilerun_llm_backend_original_receipts
 add column navigation_cycle uuid,
 add column navigation_initial_lease uuid,
 add column navigation_attempt integer,
 add column navigation_task_id text check(navigation_task_id~'^[A-Za-z0-9-]{1,100}$'),
 add column navigation_bound_at timestamptz,
 add column navigation_status text check(navigation_status in ('reserved','navigating','completed','discarded')),
 add column navigation_recheck_armed_at timestamptz,
 add column navigation_recheck_claimed_at timestamptz,
 add constraint mobilerun_llm_recovery_navigation_state check(
  (navigation_status is null)=(navigation_initial_lease is null)
  and (navigation_status is null)=(navigation_attempt is null)
  and (navigation_status is null or (terminal_observed_at is not null and navigation_cycle is not null
   and navigation_attempt between 1 and recovery_attempts))
  and (navigation_status is null or navigation_status='reserved')=(navigation_task_id is null)
  and (navigation_task_id is null)=(navigation_bound_at is null)
  and (navigation_task_id is null or navigation_task_id<>terminal_task_id)),
 add constraint mobilerun_llm_navigation_recheck_order check(
  (navigation_recheck_armed_at is null or (recovery_attempts=2 and terminal_observed_at is not null
   and clock_recheck_armed_at is null))
  and (navigation_recheck_claimed_at is null or (navigation_recheck_armed_at is not null
   and navigation_recheck_claimed_at>=navigation_recheck_armed_at)));
create unique index mobilerun_llm_single_navigation_recheck
 on platform_private.mobilerun_llm_backend_original_receipts ((true)) where navigation_recheck_armed_at is not null;
create unique index mobilerun_llm_recovery_navigation_task
 on platform_private.mobilerun_llm_backend_original_receipts (navigation_task_id) where navigation_task_id is not null;
create index mobilerun_llm_recovery_navigation_cycle
 on platform_private.mobilerun_llm_backend_original_receipts (navigation_cycle,navigation_bound_at) where navigation_status='navigating';

-- Explicit TEST operator opt-in only. Neither deploy nor an ordinary worker
-- can nominate an exhausted job. Preserve the original attempts and witness.
create function platform_private.mobilerun_llm_arm_navigation_recheck(p_job uuid,p_prepared_at timestamptz)
returns boolean language plpgsql security invoker set search_path='' as $$
declare target uuid;
begin
 if p_job is null or p_prepared_at is null or not isfinite(p_prepared_at) then return false;end if;
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 select r.job_id into strict target
 from platform_private.mobilerun_llm_backend_original_receipts r
 join platform_private.mobilerun_booking_relay_jobs j on j.id=r.job_id
 join platform_private.mobilerun_llm_backend_route_identity i on i.id=r.route_identity_id
 join platform_private.mobilerun_booking_relay_lanes l on l.tenant_id=j.tenant_id
 where r.job_id=p_job and r.prepared_at=p_prepared_at and r.recovery_attempts=2 and r.recovery_attempted_at is not null
 and r.navigation_recheck_armed_at is null and r.clock_recheck_armed_at is null and r.navigation_status is null
 and r.terminal_task_id=j.provider_task_id and r.terminal_observed_at between r.prepared_at and j.updated_at
 and j.updated_at<=r.prepared_at+interval '5 minutes'
 and l.enabled and platform_private.mobilerun_llm_recovery_eligible(j.id,i.device_id)
 and exists(select 1 from platform_private.mobilerun_llm_hourly_policy where singleton and enabled)
 for update of r,j nowait;
 update platform_private.mobilerun_llm_backend_original_receipts
 set navigation_recheck_armed_at=clock_timestamp() where job_id=target and navigation_recheck_armed_at is null;
 return found;
exception when no_data_found or too_many_rows or lock_not_available or unique_violation then return false;
end $$;
revoke all on function platform_private.mobilerun_llm_arm_navigation_recheck(uuid,timestamptz) from public,anon,authenticated,service_role;

-- Only the explicit, unclaimed opt-in can join a scheduled boot. A bound
-- navigation is continued exclusively on the already-owned warm lane below.
create or replace function platform_private.mobilerun_llm_recovery_candidate(p_device uuid,p_tenant uuid)
returns uuid language sql volatile set search_path='' as $$
 select j.id from platform_private.mobilerun_booking_relay_jobs j
 join platform_private.mobilerun_llm_backend_original_receipts r on r.job_id=j.id
 join platform_private.mobilerun_llm_backend_route_identity i on i.id=r.route_identity_id
 join platform_private.mobilerun_booking_relay_lanes l on l.tenant_id=j.tenant_id
 where l.enabled and (p_tenant is null or j.tenant_id=p_tenant) and (p_device is null or i.device_id=p_device)
 and ((r.recovery_attempts<2 and (r.recovery_attempted_at is null or r.recovery_attempted_at<=clock_timestamp()-interval '5 minutes'))
  or (r.clock_recheck_armed_at>clock_timestamp()-interval '2 hours' and r.clock_recheck_claimed_at is null
   and exists(select 1 from platform_private.mobilerun_llm_hourly_policy where singleton and enabled))
  or (r.navigation_recheck_armed_at>clock_timestamp()-interval '2 hours' and r.navigation_recheck_claimed_at is null
   and r.navigation_status is null and r.terminal_task_id=j.provider_task_id
   and r.terminal_observed_at between r.prepared_at and j.updated_at and j.updated_at<=r.prepared_at+interval '5 minutes'
   and exists(select 1 from platform_private.mobilerun_llm_hourly_policy h where h.singleton and h.enabled
    and ((l.phase='off' and h.next_due_at<=clock_timestamp())
     or (l.phase in ('starting','owned') and h.cycle_device=i.device_id and h.cycle_tenant=j.tenant_id and h.cycle_until>clock_timestamp()
      and exists(select 1 from platform_private.mobilerun_reply_runtime u where u.singleton and u.cycle_managed
       and u.cycle_tenant=j.tenant_id and u.phone_cycle is not null and u.cycle_started_at>=r.navigation_recheck_armed_at))))))
 and platform_private.mobilerun_llm_recovery_eligible(j.id,i.device_id)
 order by coalesce((select last_visit_at from platform_private.mobilerun_llm_hourly_visits v where v.tenant_id=j.tenant_id and v.device_id=i.device_id),'-infinity'::timestamptz),r.expires_at,j.id limit 1
$$;
revoke all on function platform_private.mobilerun_llm_recovery_candidate(uuid,uuid) from public,anon,authenticated,service_role;

create or replace function public.mobilerun_llm_recovery_worker(p_tenant uuid,p_lease uuid,p_device uuid,p_action text,
 p_job uuid default null,p_task text default null,p_reference uuid default null,p_digest text default null,p_conversation_digest text default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare j platform_private.mobilerun_booking_relay_jobs; r platform_private.mobilerun_llm_backend_original_receipts;
 target uuid; until_at timestamptz; ms integer; binding uuid; shop text; facts record;
 managed_cycle uuid; cycle_start timestamptz; witness boolean; can_navigate boolean; nav_current boolean; resuming boolean:=false;
begin
 if p_device is null or p_action is null or p_action not in ('pending','claim','scope','seal','reserve_navigation','bind_navigation','complete_navigation','discard_navigation') then return null;end if;
 if (p_action in ('pending','claim'))<>(p_job is null) then return null;end if;
 if p_action<>'seal' and (p_reference is not null or p_digest is not null or p_conversation_digest is not null) then return null;end if;
 if p_action in ('pending','claim','scope','reserve_navigation') and p_task is not null then return null;end if;
 if p_action in ('bind_navigation','complete_navigation','discard_navigation') and coalesce(p_task,'')!~'^[A-Za-z0-9-]{1,100}$' then return null;end if;
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 if not coalesce(platform_private.mobilerun_llm_scan_lane_live(p_tenant,p_lease),false) then return null;end if;
 select lease_until into strict until_at from platform_private.mobilerun_booking_relay_lanes where tenant_id=p_tenant and lease_id=p_lease;
 ms:=least(45000,greatest(0,floor(extract(epoch from (until_at-clock_timestamp()))*1000)))::integer;
 if ms<=0 then return null;end if;
 select phone_cycle,cycle_started_at into managed_cycle,cycle_start from platform_private.mobilerun_reply_runtime
 where singleton and cycle_managed and cycle_tenant=p_tenant and phone_cycle is not null for share nowait;
 if p_action in ('pending','claim') then
  if p_action='claim' and (ms<42000 or exists(select 1 from platform_private.mobilerun_llm_backend_original_receipts
    where recovery_lease=p_lease and sealed_at is null)) then return null;end if;
  select a.job_id into target from platform_private.mobilerun_llm_backend_original_receipts a
   join platform_private.mobilerun_llm_backend_route_identity i on i.id=a.route_identity_id
   where a.navigation_cycle=managed_cycle and a.navigation_status='navigating'
    and a.navigation_bound_at>clock_timestamp()-interval '2 minutes' and a.navigation_attempt=a.recovery_attempts
    and i.tenant_id=p_tenant and i.device_id=p_device
    and platform_private.mobilerun_llm_recovery_eligible(a.job_id,p_device)
   order by a.navigation_bound_at,a.job_id limit 1;
  resuming:=target is not null;
  if not resuming then
   target:=platform_private.mobilerun_llm_recovery_candidate(p_device,p_tenant);
   if p_action='pending' then return to_jsonb(target is not null);end if;
   if target is null then return null;end if;
  end if;
 else target:=p_job;end if;
 select * into strict j from platform_private.mobilerun_booking_relay_jobs where id=target and tenant_id=p_tenant for update nowait;
 select * into strict r from platform_private.mobilerun_llm_backend_original_receipts where job_id=j.id for update nowait;
 if not coalesce(platform_private.mobilerun_llm_recovery_eligible(j.id,p_device),false) then return null;end if;
 witness:=coalesce(r.terminal_task_id=j.provider_task_id and r.terminal_observed_at between r.prepared_at and j.updated_at,false);
 if r.navigation_recheck_armed_at is not null then
  if not witness or j.updated_at>r.prepared_at+interval '5 minutes' or managed_cycle is null
     or cycle_start is null or cycle_start<r.navigation_recheck_armed_at then return null;end if;
  -- Scope budgets must not outlive either the scheduled cycle or the opt-in.
  select least(until_at,h.cycle_until,r.navigation_recheck_armed_at+interval '2 hours') into strict until_at
   from platform_private.mobilerun_llm_hourly_policy h where h.singleton and h.enabled
   and h.cycle_tenant=p_tenant and h.cycle_device=p_device and h.cycle_until>clock_timestamp() for share nowait;
  if until_at<=clock_timestamp() or
    (p_action='claim' and not resuming and until_at<clock_timestamp()+interval '42 seconds') then return null;end if;
 end if;
 if p_action='pending' then return to_jsonb(witness);end if;
 -- Continue the same navigation without changing the ordinary attempt or
 -- cooldown. The lease that posted it cannot report its completion.
 if resuming then
  if not witness or r.navigation_initial_lease=p_lease or r.navigation_cycle is distinct from managed_cycle
   or r.navigation_bound_at<=clock_timestamp()-interval '2 minutes' then return null;end if;
  update platform_private.mobilerun_llm_backend_original_receipts set recovery_lease=p_lease
   where job_id=j.id and navigation_status='navigating' returning * into strict r;
 elsif r.navigation_recheck_armed_at is not null then
  if p_action='claim' then
   update platform_private.mobilerun_llm_backend_original_receipts
   set navigation_recheck_claimed_at=clock_timestamp(),recovery_lease=p_lease,navigation_cycle=managed_cycle
   where job_id=j.id and navigation_recheck_claimed_at is null and recovery_attempts=2 returning * into strict r;
  elsif r.navigation_recheck_claimed_at is null or r.recovery_lease is distinct from p_lease
   or r.navigation_cycle is distinct from managed_cycle then return null;end if;
 -- The approved clock check uses a fresh lease, leaving both ordinary
 -- attempts, the diagnostic claim and the original observation untouched.
 elsif r.clock_recheck_armed_at is not null then
  if r.clock_recheck_armed_at<=clock_timestamp()-interval '2 hours'
   or j.updated_at>r.prepared_at+interval '5 minutes'
   or not exists(select 1 from platform_private.mobilerun_llm_hourly_policy where singleton and enabled)
   then return null;end if;
  if p_action='claim' then
   update platform_private.mobilerun_llm_backend_original_receipts
   set clock_recheck_claimed_at=clock_timestamp(),recovery_lease=p_lease
   where job_id=j.id and clock_recheck_claimed_at is null and recovery_attempts=2 returning * into r;
   if not found then return null;end if;
  elsif r.clock_recheck_claimed_at is null or r.recovery_lease is distinct from p_lease then return null;end if;
 elsif p_action='claim' then
  update platform_private.mobilerun_llm_backend_original_receipts set recovery_attempts=recovery_attempts+1,recovery_lease=p_lease,recovery_attempted_at=clock_timestamp(),
   navigation_cycle=case when navigation_status is null and witness then managed_cycle else navigation_cycle end
   where job_id=j.id and recovery_attempts<2 and (recovery_attempted_at is null or recovery_attempted_at<=clock_timestamp()-interval '5 minutes') returning * into r;
  if not found then return null;end if;
 elsif r.recovery_lease is distinct from p_lease or r.recovery_attempted_at is null then return null;end if;
 nav_current:=coalesce(r.navigation_attempt=r.recovery_attempts,false);
 can_navigate:=witness and managed_cycle is not null and r.navigation_cycle=managed_cycle
   and (r.navigation_status is null or nav_current);
 if nav_current then
  if can_navigate is not true or r.navigation_status='discarded' then return null;end if;
  if r.navigation_bound_at is not null then
   until_at:=least(until_at,r.navigation_bound_at+interval '2 minutes');
   if until_at<=clock_timestamp() then return null;end if;
  end if;
 end if;
 if p_action='reserve_navigation' then
  if can_navigate is not true or r.navigation_status is not null then return 'false'::jsonb;end if;
  update platform_private.mobilerun_llm_backend_original_receipts
  set navigation_initial_lease=p_lease,navigation_attempt=recovery_attempts,navigation_status='reserved'
  where job_id=j.id and navigation_status is null and recovery_lease=p_lease;
  return to_jsonb(found);
 elsif p_action='bind_navigation' then
  if not nav_current or r.navigation_status<>'reserved' or r.navigation_initial_lease is distinct from p_lease
   or exists(select 1 from platform_private.mobilerun_booking_relay_jobs where provider_task_id=p_task)
   or exists(select 1 from platform_private.mobilerun_reply_scans where provider_task_id=p_task)
   or exists(select 1 from platform_private.mobilerun_llm_backend_scans where model_task_id=p_task or navigation_task_id=p_task)
  then return 'false'::jsonb;end if;
  update platform_private.mobilerun_llm_backend_original_receipts
  set navigation_task_id=p_task,navigation_bound_at=clock_timestamp(),navigation_status='navigating'
  where job_id=j.id and navigation_status='reserved' and recovery_lease=p_lease;
  return to_jsonb(found);
 elsif p_action in ('complete_navigation','discard_navigation') then
  if not nav_current or r.navigation_status<>'navigating' or r.navigation_task_id is distinct from p_task
   or r.navigation_initial_lease=p_lease then return 'false'::jsonb;end if;
  update platform_private.mobilerun_llm_backend_original_receipts
  set navigation_status=case when p_action='complete_navigation' then 'completed' else 'discarded' end
  where job_id=j.id and navigation_status='navigating' and recovery_lease=p_lease;
  return to_jsonb(found);
 end if;
 if p_action='seal' then
  if nav_current and r.navigation_status<>'completed' then return 'false'::jsonb;end if;
  if p_task is distinct from j.provider_task_id or p_reference is distinct from r.reference or coalesce(p_digest,'')!~'^[0-9a-f]{64}$'
   or coalesce(p_conversation_digest,'')!~'^[0-9a-f]{64}$' then return 'false'::jsonb;end if;
  binding:=platform_private.mobilerun_llm_source_current_route(j,p_device,null);
  if binding is null or binding is distinct from r.route_identity_id then return 'false'::jsonb;end if;
  update platform_private.mobilerun_llm_backend_original_receipts set provider_task_id=p_task,sealed_at=clock_timestamp(),conversation_sha256=p_conversation_digest,recovery_lease=null
   where job_id=j.id and sealed_at is null and recovery_lease=p_lease
    and prepared_fingerprint=platform_private.mobilerun_llm_source_fingerprint(j,p_reference,null,p_digest);
  return to_jsonb(found);
 end if;
 select runtime_schema into strict shop from platform_private.tenants where id=p_tenant;
 if shop is distinct from 'business_'||replace(p_tenant::text,'-','') then return null;end if;
 execute format('select to_char(start_at,''YYYY-MM-DD'') booking_date,to_char(start_at,''HH24:MI'') start_time from %I.bookings where id=$1 and updated_at=$2 and status=''pending''',shop)
 into strict facts using j.booking_id,j.booking_version;
 ms:=least(45000,floor(extract(epoch from (until_at-clock_timestamp()))*1000))::integer;
 if ms<=0 then return null;end if;
 return jsonb_build_object('jobId',j.id,'taskId',j.provider_task_id,'chat',j.chat_name,'reference',r.reference,
 'transportReference','TEST-'||upper(left(replace(j.id::text,'-',''),16)),'remainingMs',ms,
 'navTaskId',case when nav_current then r.navigation_task_id end,'canNavigate',can_navigate is true,
 'clockRecheck',r.clock_recheck_claimed_at is not null,
 'terminalWitness',witness,
 'terminalObservedAt',case when witness then to_char(r.terminal_observed_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') end,
 'bookingDate',facts.booking_date,'startTime',facts.start_time,
 'jobCreatedAt',to_char(r.prepared_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
 'jobSentAt',to_char(j.updated_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'));
exception when no_data_found or too_many_rows or lock_not_available or unique_violation then return null;
end $$;

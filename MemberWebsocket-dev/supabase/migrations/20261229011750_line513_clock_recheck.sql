-- One operator-authorized TEST recheck after the corrected Edge is live.
-- Deployment alone does not arm anything. Only the already diagnosed
-- rollout handoff can qualify. No new phone or notification entry point.
alter table platform_private.mobilerun_llm_backend_original_receipts
 add column clock_recheck_armed_at timestamptz,
 add column clock_recheck_claimed_at timestamptz,
 add constraint mobilerun_llm_clock_recheck_order check(
  (clock_recheck_armed_at is null or (recovery_attempts=2 and diagnostic_claimed_at is not null
   and diagnostic_activation_handoff_at is not null and terminal_observed_at is null))
  and (clock_recheck_claimed_at is null or
   (clock_recheck_armed_at is not null and clock_recheck_claimed_at>=clock_recheck_armed_at)));
create unique index mobilerun_llm_single_clock_recheck
 on platform_private.mobilerun_llm_backend_original_receipts ((true)) where clock_recheck_armed_at is not null;

create function platform_private.mobilerun_llm_arm_clock_recheck(p_diagnostic uuid)
returns boolean language plpgsql security invoker set search_path='' as $$
declare target uuid;
begin
 if p_diagnostic is null then return false;end if;
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 select r.job_id into strict target
 from platform_private.mobilerun_llm_backend_original_receipts r
 join platform_private.mobilerun_booking_relay_jobs j on j.id=r.job_id
 join platform_private.mobilerun_llm_backend_route_identity i on i.id=r.route_identity_id
 join platform_private.mobilerun_booking_relay_lanes l on l.tenant_id=j.tenant_id
 where r.diagnostic_claim_id=p_diagnostic and r.diagnostic_claimed_at>=r.diagnostic_activation_handoff_at
 and r.diagnostic_activation_handoff_at>=r.diagnostic_dispatched_at and r.diagnostic_dispatched_at>=r.recovery_attempted_at
 and r.recovery_attempts=2 and r.clock_recheck_armed_at is null and r.terminal_observed_at is null
 and j.updated_at<=r.prepared_at+interval '5 minutes'
 and l.enabled and platform_private.mobilerun_llm_recovery_eligible(j.id,i.device_id)
 and exists(select 1 from platform_private.mobilerun_llm_hourly_policy where singleton and enabled)
 for update of r,j nowait;
 update platform_private.mobilerun_llm_backend_original_receipts
 set clock_recheck_armed_at=clock_timestamp() where job_id=target and clock_recheck_armed_at is null;
 return found;
exception when no_data_found or too_many_rows or lock_not_available or unique_violation then return false;
end $$;
revoke all on function platform_private.mobilerun_llm_arm_clock_recheck(uuid) from public,anon,authenticated,service_role;

create or replace function platform_private.mobilerun_llm_recovery_candidate(p_device uuid,p_tenant uuid)
returns uuid language sql volatile set search_path='' as $$
 select j.id from platform_private.mobilerun_booking_relay_jobs j
 join platform_private.mobilerun_llm_backend_original_receipts r on r.job_id=j.id
 join platform_private.mobilerun_llm_backend_route_identity i on i.id=r.route_identity_id
 join platform_private.mobilerun_booking_relay_lanes l on l.tenant_id=j.tenant_id
 where l.enabled and (p_tenant is null or j.tenant_id=p_tenant) and (p_device is null or i.device_id=p_device)
 and ((r.recovery_attempts<2 and (r.recovery_attempted_at is null or r.recovery_attempted_at<=clock_timestamp()-interval '5 minutes'))
  or (r.clock_recheck_armed_at>clock_timestamp()-interval '2 hours' and r.clock_recheck_claimed_at is null
   and exists(select 1 from platform_private.mobilerun_llm_hourly_policy where singleton and enabled)))
 and platform_private.mobilerun_llm_recovery_eligible(j.id,i.device_id)
 order by coalesce((select last_visit_at from platform_private.mobilerun_llm_hourly_visits v where v.tenant_id=j.tenant_id and v.device_id=i.device_id),'-infinity'::timestamptz),r.expires_at,j.id limit 1
$$;
revoke all on function platform_private.mobilerun_llm_recovery_candidate(uuid,uuid) from public,anon,authenticated,service_role;

create or replace function public.mobilerun_llm_recovery_worker(p_tenant uuid,p_lease uuid,p_device uuid,p_action text,
 p_job uuid default null,p_task text default null,p_reference uuid default null,p_digest text default null,p_conversation_digest text default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare j platform_private.mobilerun_booking_relay_jobs; r platform_private.mobilerun_llm_backend_original_receipts;
 target uuid; until_at timestamptz; ms integer; binding uuid; shop text; facts record;
begin
 if p_action is null or p_action not in ('pending','claim','scope','seal') then return null;end if;
 if p_action in ('pending','claim') and p_job is not null then return null;end if;
 if p_action<>'seal' and (p_task is not null or p_reference is not null or p_digest is not null or p_conversation_digest is not null) then return null;end if;
 if p_action in ('scope','seal') and p_job is null then return null;end if;
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 if not coalesce(platform_private.mobilerun_llm_scan_lane_live(p_tenant,p_lease),false) then return null;end if;
 if p_action='pending' then return to_jsonb(platform_private.mobilerun_llm_recovery_candidate(p_device,p_tenant) is not null);end if;
 select lease_until into strict until_at from platform_private.mobilerun_booking_relay_lanes where tenant_id=p_tenant and lease_id=p_lease;
 ms:=least(45000,greatest(0,floor(extract(epoch from (until_at-clock_timestamp()))*1000)))::integer;
 if ms<=0 then return null;end if;
 if p_action='claim' then
  if ms<42000 or exists(select 1 from platform_private.mobilerun_llm_backend_original_receipts where recovery_lease=p_lease and sealed_at is null) then return null;end if;
  target:=platform_private.mobilerun_llm_recovery_candidate(p_device,p_tenant);
  if target is null then return null;end if;
 else target:=p_job;end if;
 select * into strict j from platform_private.mobilerun_booking_relay_jobs where id=target and tenant_id=p_tenant for update nowait;
 select * into strict r from platform_private.mobilerun_llm_backend_original_receipts where job_id=j.id for update nowait;
 if not coalesce(platform_private.mobilerun_llm_recovery_eligible(j.id,p_device),false) then return null;end if;
 -- The approved clock check uses a fresh lease, leaving both ordinary
 -- attempts, the diagnostic claim and the original observation untouched.
 if r.clock_recheck_armed_at is not null then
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
  update platform_private.mobilerun_llm_backend_original_receipts set recovery_attempts=recovery_attempts+1,recovery_lease=p_lease,recovery_attempted_at=clock_timestamp()
   where job_id=j.id and recovery_attempts<2 and (recovery_attempted_at is null or recovery_attempted_at<=clock_timestamp()-interval '5 minutes');
  if not found then return null;end if;
 elsif r.recovery_lease is distinct from p_lease or r.recovery_attempted_at is null then return null;end if;
 if p_action='seal' then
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
 return jsonb_build_object('jobId',j.id,'taskId',j.provider_task_id,'chat',j.chat_name,'reference',r.reference,
 'transportReference','TEST-'||upper(left(replace(j.id::text,'-',''),16)),'remainingMs',ms,
 'clockRecheck',r.clock_recheck_claimed_at is not null,
 'terminalWitness',coalesce(r.terminal_task_id=j.provider_task_id and r.terminal_observed_at>=r.prepared_at and r.terminal_observed_at<=j.updated_at,false),
 'terminalObservedAt',case when r.terminal_task_id=j.provider_task_id and r.terminal_observed_at>=r.prepared_at and r.terminal_observed_at<=j.updated_at then to_char(r.terminal_observed_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') end,
 'bookingDate',facts.booking_date,'startTime',facts.start_time,
 'jobCreatedAt',to_char(r.prepared_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
 'jobSentAt',to_char(j.updated_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'));
exception when no_data_found or too_many_rows or lock_not_available then return null;
end $$;

-- Preserve the consumed navigation handoff. The new reader gets one
-- separate operator-only handoff; installation never selects a job.
alter table platform_private.mobilerun_llm_backend_original_receipts
 add column direct_read_recheck boolean not null default false
 check(not direct_read_recheck or navigation_recheck_armed_at is not null);
create unique index mobilerun_llm_one_recheck_per_reader
 on platform_private.mobilerun_llm_backend_original_receipts(direct_read_recheck)
 where navigation_recheck_armed_at is not null;
drop index platform_private.mobilerun_llm_single_navigation_recheck;

-- Start the next managed cycle now for the explicitly selected TEST
-- receipt. No new credentials, device actions, confirmations or outbox
-- writes here. The signed worker must still verify the original and read
-- the live chat. Keep the two attempts, witness and scheduled interval.
create function platform_private.mobilerun_llm_arm_direct_recheck(
 p_tenant uuid,p_job uuid,p_prepared_at timestamptz
) returns boolean language plpgsql security invoker set search_path='' as $$
declare device uuid;
begin
 if p_tenant is null or p_job is null or p_prepared_at is null or not isfinite(p_prepared_at) then return false;end if;
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 perform 1 from platform_private.mobilerun_llm_hourly_policy
  where singleton and enabled and next_due_at is not null for update nowait;
 if not found or not exists(select 1 from platform_private.mobilerun_llm_backend_original_receipts
   where not direct_read_recheck and navigation_recheck_claimed_at is not null)
   or platform_private.mobilerun_llm_boot_candidate(null,null) is not null then return false;end if;
 select i.device_id into strict device
 from platform_private.mobilerun_llm_backend_original_receipts r
 join platform_private.mobilerun_booking_relay_jobs j on j.id=r.job_id
 join platform_private.mobilerun_llm_backend_route_identity i on i.id=r.route_identity_id
 join platform_private.mobilerun_booking_relay_lanes l on l.tenant_id=j.tenant_id
 where j.tenant_id=p_tenant and r.job_id=p_job and r.prepared_at=p_prepared_at
 and r.recovery_attempts=2 and r.recovery_attempted_at is not null
 and r.navigation_recheck_armed_at is null and r.clock_recheck_armed_at is null and r.navigation_status is null
 and r.terminal_task_id=j.provider_task_id and r.terminal_observed_at between r.prepared_at and j.updated_at
 and j.updated_at<=r.prepared_at+interval '5 minutes'
 and l.enabled and l.phase='off' and platform_private.mobilerun_llm_recovery_eligible(j.id,i.device_id)
 for update of r,j nowait;
 update platform_private.mobilerun_llm_backend_original_receipts
 set direct_read_recheck=true,navigation_recheck_armed_at=clock_timestamp() where job_id=p_job;
 update platform_private.mobilerun_llm_hourly_policy set next_due_at=clock_timestamp() where singleton and enabled;
 -- Roll back both writes if the shared worker cannot choose this exact job.
 if platform_private.mobilerun_llm_recovery_candidate(device,null) is distinct from p_job
    or platform_private.mobilerun_llm_hourly_due(device,false) is distinct from p_tenant then
  raise no_data_found;
 end if;
 return true;
exception when no_data_found or too_many_rows or lock_not_available or unique_violation then return false;
end $$;
revoke all on function platform_private.mobilerun_llm_arm_direct_recheck(uuid,uuid,timestamptz)
 from public,anon,authenticated,service_role;

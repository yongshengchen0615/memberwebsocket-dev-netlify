-- The authenticated scan may re-read the exact witnessed delivery task.
-- No caller-selected job or booking, raw message, or authority to confirm.
create function public.mobilerun_llm_vision_source(p_tenant uuid,p_lease uuid,p_device uuid,p_scan uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare s platform_private.mobilerun_llm_backend_scans; original record; facts record;
begin
 select * into strict s from platform_private.mobilerun_llm_backend_scans
 where id=p_scan and tenant_id=p_tenant and device_id=p_device
 -- Only a bound navigation or model task survives a lease rotation.
 and ((status='claimed' and claim_lease=p_lease and model_task_id is null)
  or (status='navigating' and navigation_task_id is not null and model_task_id is null)
  or (status='running' and model_task_id is not null and reply_fingerprint is not null))
 for share nowait;
 if platform_private.mobilerun_llm_scan_current(s,p_lease) is not true then return null;end if;
 select j.booking_id,j.booking_version,j.provider_task_id,j.chat_name,j.updated_at,
        r.prepared_at,r.terminal_observed_at,t.runtime_schema into strict original
 from platform_private.mobilerun_booking_relay_jobs j
 join platform_private.mobilerun_llm_backend_original_receipts r on r.job_id=j.id
 join platform_private.tenants t on t.id=j.tenant_id
 where j.id=s.job_id and j.tenant_id=p_tenant and r.reference=s.reference
 and r.terminal_task_id=j.provider_task_id and r.terminal_observed_at between r.prepared_at and j.updated_at
 and r.terminal_observed_at<=r.sealed_at
 and t.status='active' and (t.expires_at is null or t.expires_at>clock_timestamp())
 and t.runtime_schema='business_'||replace(p_tenant::text,'-','')
 for share of j,r,t nowait;
 execute format('select to_char(start_at,''YYYY-MM-DD'') booking_date,to_char(start_at,''HH24:MI'') start_time
   from %I.bookings where id=$1 and updated_at=$2 and status=''pending'' for share nowait',original.runtime_schema)
 into strict facts using original.booking_id,original.booking_version;
 return jsonb_build_object('jobId',s.job_id,'taskId',original.provider_task_id,
  'chat',original.chat_name,'reference',s.reference,'transportReference','TEST-'||upper(left(replace(s.job_id::text,'-',''),16)),
  'bookingDate',facts.booking_date,'startTime',facts.start_time,
  'jobCreatedAt',to_char(original.prepared_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
  'jobSentAt',to_char(original.updated_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
  'terminalWitness',true,'terminalObservedAt',to_char(original.terminal_observed_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'));
exception when no_data_found or too_many_rows or lock_not_available or undefined_table or undefined_column or invalid_schema_name then return null;
end $$;
revoke all on function public.mobilerun_llm_vision_source(uuid,uuid,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.mobilerun_llm_vision_source(uuid,uuid,uuid,uuid) to service_role;

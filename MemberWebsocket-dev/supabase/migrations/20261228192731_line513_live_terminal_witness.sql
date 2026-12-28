-- The provider's public Task schema permits missing createdAt/finishedAt.
-- Preserve an immutable *live* terminal observation before the normal job
-- becomes sent. Never backfill a sent job or reset its attempt budget.
alter table platform_private.mobilerun_llm_backend_original_receipts
 add column terminal_observed_at timestamptz,
 add column terminal_task_id text check(terminal_task_id~'^[A-Za-z0-9-]{1,100}$'),
 add constraint mobilerun_live_terminal_witness_pair check((terminal_observed_at is null)=(terminal_task_id is null));

create function public.mobilerun_llm_terminal_witness(p_tenant uuid,p_lease uuid,p_job uuid,p_device uuid,
 p_task text,p_reference uuid,p_digest text,p_created timestamptz default null,p_finished timestamptz default null)
returns boolean language plpgsql security definer set search_path='' as $$
declare j platform_private.mobilerun_booking_relay_jobs; binding uuid; shop text; eligible boolean; observed timestamptz;
begin
 if coalesce(p_task,'')!~'^[A-Za-z0-9-]{1,100}$' or p_reference is null or coalesce(p_digest,'')!~'^[0-9a-f]{64}$' then return false;end if;
 select j0.* into strict j from platform_private.mobilerun_booking_relay_jobs j0
 join platform_private.mobilerun_booking_relay_lanes l on l.tenant_id=j0.tenant_id
 where j0.tenant_id=p_tenant and l.lease_id=p_lease and l.lease_until>clock_timestamp()
 and j0.id=p_job and j0.event_kind='created' and j0.status='running' and j0.provider_task_id=p_task
 and j0.pending_room_cancel is null and not j0.stop_review_pending
 for update of j0,l nowait;
 binding:=platform_private.mobilerun_llm_source_current_route(j,p_device,null);
 if binding is null then return false;end if;
 select runtime_schema into strict shop from platform_private.tenants where id=p_tenant for share;
 if shop is distinct from 'business_'||replace(p_tenant::text,'-','') then return false;end if;
 execute format('select exists(select 1 from %I.bookings where id=$1 and updated_at=$2 and status=''pending'' and confirmed_at is null)',shop)
 into eligible using j.booking_id,j.booking_version;
 if not coalesce(eligible,false) then return false;end if;
 observed:=clock_timestamp();
 -- Any present provider timestamp must be finite and consistent. Compare at
 -- the transport's millisecond resolution; missing fields are not invented.
 if (p_created is not null and (not isfinite(p_created) or p_created>observed))
 or (p_finished is not null and (not isfinite(p_finished) or p_finished>observed))
 or (p_created is not null and p_finished is not null and p_finished<p_created) then return false;end if;
 update platform_private.mobilerun_llm_backend_original_receipts r
 set terminal_task_id=p_task,terminal_observed_at=observed
 where r.job_id=j.id and r.route_identity_id=binding and r.reference=p_reference
 and r.prepared_at<=j.updated_at and r.expires_at>observed and r.sealed_at is null
 and r.terminal_observed_at is null and r.terminal_task_id is null
 and (p_created is null or p_created>=date_trunc('milliseconds',r.prepared_at))
 and (p_finished is null or p_finished>=date_trunc('milliseconds',r.prepared_at))
 and r.prepared_fingerprint=platform_private.mobilerun_llm_source_fingerprint(j,p_reference,null,p_digest);
 return found;
exception when no_data_found or too_many_rows or lock_not_available or undefined_table or undefined_column then return false;
end $$;
revoke all on function public.mobilerun_llm_terminal_witness(uuid,uuid,uuid,uuid,text,uuid,text,timestamptz,timestamptz) from public,anon,authenticated,service_role;
grant execute on function public.mobilerun_llm_terminal_witness(uuid,uuid,uuid,uuid,text,uuid,text,timestamptz,timestamptz) to service_role;

-- Recovery observes this server-owned binding only after the original sent
-- outcome. Old receipts have no witness and retain strict provider times.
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
 if p_action='claim' then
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
 'terminalWitness',coalesce(r.terminal_task_id=j.provider_task_id and r.terminal_observed_at>=r.prepared_at and r.terminal_observed_at<=j.updated_at,false),
 'terminalObservedAt',case when r.terminal_task_id=j.provider_task_id and r.terminal_observed_at>=r.prepared_at and r.terminal_observed_at<=j.updated_at then to_char(r.terminal_observed_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') end,
 'bookingDate',facts.booking_date,'startTime',facts.start_time,
 'jobCreatedAt',to_char(r.prepared_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
 'jobSentAt',to_char(j.updated_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'));
exception when no_data_found or too_many_rows or lock_not_available then return null;
end $$;

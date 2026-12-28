-- TEST worker may inspect the newest exhausted, still-eligible original's
-- completed provider task once, without a phone cycle, recovery, or notice.
-- The marker is diagnostic metadata only; no proof or booking state is made.
alter table platform_private.mobilerun_llm_backend_original_receipts
 add column diagnostic_dispatched_at timestamptz,
 add column diagnostic_claim_id uuid,
 add column diagnostic_claimed_at timestamptz,
 add constraint mobilerun_llm_diagnostic_pair check((diagnostic_claim_id is null)=(diagnostic_claimed_at is null));

create function platform_private.mobilerun_llm_diagnostic_candidate(p_device uuid)
returns uuid language sql volatile set search_path='' as $$
 select case when r.diagnostic_claim_id is null and r.sealed_at is null and lane.enabled
   and platform_private.mobilerun_llm_recovery_eligible(j.id,i.device_id)
   and exists(select 1 from platform_private.mobilerun_llm_hourly_policy where singleton and enabled)
  then j.id end
 from platform_private.mobilerun_booking_relay_jobs j
 join platform_private.mobilerun_llm_backend_original_receipts r on j.id=r.job_id
 join platform_private.mobilerun_llm_backend_route_identity i on i.id=r.route_identity_id
 join platform_private.mobilerun_booking_relay_lanes lane on lane.tenant_id=j.tenant_id
 where r.recovery_attempts=2 and r.recovery_attempted_at>clock_timestamp()-interval '6 hours'
 and (p_device is null or i.device_id=p_device)
 order by r.recovery_attempted_at desc,j.id limit 1
$$;
revoke all on function platform_private.mobilerun_llm_diagnostic_candidate(uuid) from public,anon,authenticated,service_role;

-- Reserve one diagnostic-only cron dispatch as well as one claim. If the
-- Edge gate/provider config is off or the HTTP wake fails, idle cron does not
-- keep waking the endpoint. The marker is never confirmation/source proof.
create function platform_private.mobilerun_llm_diagnostic_dispatch_once(p_device uuid)
returns boolean language plpgsql set search_path='' as $$
declare target uuid;
begin
 target:=platform_private.mobilerun_llm_diagnostic_candidate(p_device);
 if target is null then return false;end if;
 update platform_private.mobilerun_llm_backend_original_receipts set diagnostic_dispatched_at=clock_timestamp()
 where job_id=target and diagnostic_dispatched_at is null and diagnostic_claim_id is null;
 return found;
end $$;
revoke all on function platform_private.mobilerun_llm_diagnostic_dispatch_once(uuid) from public,anon,authenticated,service_role;

create function public.mobilerun_llm_diagnostic_worker(p_device uuid,p_action text,p_job uuid default null,p_claim uuid default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare target uuid; j platform_private.mobilerun_booking_relay_jobs; r platform_private.mobilerun_llm_backend_original_receipts;
begin
 if p_device is null or p_action is null or p_action not in ('claim','scope') then return null; end if;
 if p_action='claim' then
  if p_job is not null or p_claim is not null then return null;end if;
  target:=platform_private.mobilerun_llm_diagnostic_candidate(p_device);
 else
  if p_job is null or p_claim is null then return null;end if;target:=p_job;
 end if;
 if target is null then return null;end if;
 select * into strict j from platform_private.mobilerun_booking_relay_jobs where id=target for update nowait;
 select * into strict r from platform_private.mobilerun_llm_backend_original_receipts where job_id=target for update nowait;
 if r.recovery_attempts<>2 or r.recovery_attempted_at<=clock_timestamp()-interval '6 hours'
 or not coalesce(platform_private.mobilerun_llm_recovery_eligible(j.id,p_device),false)
 or not exists(select 1 from platform_private.mobilerun_booking_relay_lanes where tenant_id=j.tenant_id and enabled)
 or not exists(select 1 from platform_private.mobilerun_llm_hourly_policy where singleton and enabled)
 then return null;end if;
 if p_action='claim' then
  if target is distinct from platform_private.mobilerun_llm_diagnostic_candidate(p_device) then return null;end if;
  update platform_private.mobilerun_llm_backend_original_receipts
   set diagnostic_claim_id=gen_random_uuid(),diagnostic_claimed_at=clock_timestamp()
   where job_id=target and diagnostic_claim_id is null returning * into r;
  if not found then return null;end if;
 elsif r.diagnostic_claim_id is distinct from p_claim or r.diagnostic_claimed_at<=clock_timestamp()-interval '30 seconds' then return null;
 end if;
 return jsonb_build_object('claimId',r.diagnostic_claim_id,'jobId',j.id,'taskId',j.provider_task_id,
  'jobCreatedAt',to_char(r.prepared_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
  'jobSentAt',to_char(j.updated_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'));
exception when no_data_found or too_many_rows or lock_not_available then return null;
end $$;
revoke all on function public.mobilerun_llm_diagnostic_worker(uuid,text,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.mobilerun_llm_diagnostic_worker(uuid,text,uuid,uuid) to service_role;

-- Existing cron may wake the authenticated edge for at most the one metadata
-- observation; no candidate is added to the phone boot/scan lane.
do $patch$
declare d text; marker text:='if public.mobilerun_relay_next_tenant() is null and platform_private.mobilerun_llm_hourly_due(null,false) is null then return;end if;';
begin
 d:=pg_get_functiondef('platform_private.mobilerun_relay_tick_when_needed()'::regprocedure);
 if length(d)-length(replace(d,marker,''))<>length(marker) then raise exception 'LINE513_DIAGNOSTIC_CRON_DRIFT';end if;
 execute replace(d,marker,'if public.mobilerun_relay_next_tenant() is null and platform_private.mobilerun_llm_hourly_due(null,false) is null then if not platform_private.mobilerun_llm_diagnostic_dispatch_once(null) then return;end if;end if;');
end $patch$;

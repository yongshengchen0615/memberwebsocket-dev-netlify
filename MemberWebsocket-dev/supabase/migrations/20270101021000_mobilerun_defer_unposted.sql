-- TEST #895. Only the service worker's local pre-POST cutoff may attest
-- that the current, still-owned claim has never reached the provider.
-- Never infer the claimant from timestamps or adopt a historical submission.
do $guard$
declare
 claim text:=pg_catalog.pg_get_functiondef('platform_private.mobilerun_relay_claim(uuid,uuid)'::regprocedure);
 worker text:=pg_catalog.pg_get_functiondef('public.mobilerun_relay_worker(uuid,text,uuid,uuid,text)'::regprocedure);
 take constant text:=$a$set status='submitting',updated_at=clock_timestamp()$a$;
 bind constant text:=$a$set status='running',provider_task_id=p_value$a$;
 action constant text:=$a$when 'record_task' then$a$;
 defer constant text:=$d$when 'defer_unposted' then
   -- The worker has already locked the lane. Take the exact row before
   -- reading the clock. A competing update must never extend the lease.
   perform 1 from platform_private.mobilerun_booking_relay_jobs j
    where j.tenant_id=p_tenant and j.id=p_job and j.preflight_lease=p_lease
     and j.status='submitting' for update skip locked;
   if not found or not lane.enabled or lane.phase<>'owned' or lane.lease_id is distinct from p_lease
      or lane.lease_until<=clock_timestamp() then return 'false'::jsonb;end if;
   update platform_private.mobilerun_booking_relay_jobs j
    set status='queued',preflight_lease=null,preflight_deferred_at=clock_timestamp(),updated_at=clock_timestamp()
    where j.tenant_id=p_tenant and j.id=p_job and j.preflight_lease=p_lease
      and j.status='submitting' and j.preflight_deferred_at is null and j.chat_name=p_value
      and j.provider_task_id is null and not j.webhook_seen and j.failure_reason is null
      and platform_private.mobilerun_pair_route_current(j)
      and platform_private.mobilerun_queue_disposition(j) is null
      and lane.lease_until>clock_timestamp();
   matched:=found;
   -- Roll back even if an eligibility check or trigger stalled after the
   -- earlier clock check. A timeout keeps the original claim reviewable.
   if matched and lane.lease_until<=clock_timestamp() then
     raise exception 'RELAY_PREFLIGHT_LEASE_EXPIRED';
   end if;
 $d$;
begin
 if length(claim)-length(replace(claim,take,''))<>2*length(take)
  or length(worker)-length(replace(worker,action,''))<>length(action)
  or length(worker)-length(replace(worker,bind,''))<>length(bind)
  or strpos(worker,'defer_unposted')>0
 then raise exception 'RELAY_PREFLIGHT_CONTRACT_DRIFT';end if;
 alter table platform_private.mobilerun_booking_relay_jobs
  add column preflight_lease uuid, add column preflight_deferred_at timestamptz;
 -- Both FIFO and warm claims capture their own actual lease in the existing
 -- atomic UPDATE. Neither a later touch nor a new lease issues a second pass.
 execute replace(claim,take,take||',preflight_lease=case when not j.acceptance_only and j.preflight_deferred_at is null then p_lease end');
 worker:=replace(worker,bind,bind||',preflight_lease=null');
 execute replace(worker,action,defer||action);
end $guard$;

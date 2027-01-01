-- #895 TEST only. Keep the operation behind the existing service-only
-- worker lease. Never retry a provider write or alter historical jobs.
do $patch$
declare
 worker text:=pg_catalog.pg_get_functiondef('public.mobilerun_relay_worker(uuid,text,uuid,uuid,text)'::regprocedure);
 snapshot_field constant text:=$old$'state',active.status,$old$;
 bind_action constant text:=$old$when 'record_task' then$old$;
 defer_action constant text:=$new$when 'defer_unposted' then
   -- Called exclusively at the local cutoff *before* the first POST.
   -- The locked lane must still own the original 45s claim. Preserve
   -- created_at, event identity and any reserved credit for normal FIFO.
   update platform_private.mobilerun_booking_relay_jobs j
     set status='queued',preflight_deferred_at=clock_timestamp(),updated_at=clock_timestamp()
   where j.tenant_id=p_tenant and j.id=p_job and j.status='submitting'
     and j.provider_task_id is null and not j.webhook_seen
     and j.chat_name=p_value and j.preflight_deferred_at is null
     and lane.enabled and lane.phase='owned' and lane.lease_id=p_lease
     and j.updated_at>=lane.lease_until-interval '45 seconds'
     and platform_private.mobilerun_pair_route_current(j)
     and platform_private.mobilerun_queue_disposition(j) is null
     and lane.lease_until>clock_timestamp();
   matched:=found;
 $new$;
begin
 if length(worker)-length(replace(worker,snapshot_field,''))<>length(snapshot_field)
    or pg_catalog.strpos(worker,snapshot_field||$event$'eventKind'$event$)>0
    or length(worker)-length(replace(worker,bind_action,''))<>length(bind_action)
    or pg_catalog.strpos(worker,'defer_unposted')>0
 then raise exception 'LINE895_CLAIM_CONTRACT_CHANGED';end if;
 alter table platform_private.mobilerun_booking_relay_jobs add column preflight_deferred_at timestamptz;
 -- Webhook and submitter may hold distinct leases. Match the receipt to
 -- the kind of the job still bound to this task, including cancellation.
 worker:=replace(worker,snapshot_field,snapshot_field||$new$'eventKind',active.event_kind,$new$);
 execute replace(worker,bind_action,defer_action||bind_action);
end $patch$;

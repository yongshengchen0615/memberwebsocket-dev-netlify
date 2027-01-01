-- #895 TEST only. The existing service-only claim selects the next job first.
-- This hint neither selects a room nor authorizes sending. Never consider an
-- older success after an ambiguous terminal task or a different room/owner.
do $patch$
declare
 d text:=pg_catalog.pg_get_functiondef('public.mobilerun_relay_worker(uuid,text,uuid,uuid,text)'::regprocedure);
 needle text:=$before$'queueElapsedMs',case when active.updated_at>=active.created_at then$before$;
 hint text:=$after$'sameRoom',exists(
      select 1 from (
        select j.tenant_id,j.destination_id,j.chat_name,j.route_epoch,j.route_mode,j.status,
               j.provider_task_id,j.updated_at,j.acceptance_only
        from platform_private.mobilerun_booking_relay_jobs j
        where j.status in ('sent','review') and j.updated_at>=clock_timestamp()-interval '45 seconds'
        order by j.updated_at desc,j.id desc limit 1
      ) last_job
      join platform_private.mobilerun_reply_runtime r on r.singleton and r.cycle_managed
       and r.phone_cycle is not null and r.cycle_tenant=p_tenant and r.cycle_started_at<=last_job.updated_at
      where not active.acceptance_only and not last_job.acceptance_only
       and last_job.status='sent' and last_job.provider_task_id is not null
       and last_job.tenant_id=p_tenant and last_job.route_mode='dedicated' and active.route_mode='dedicated'
       and last_job.destination_id=active.destination_id and last_job.route_epoch=active.route_epoch
       and last_job.chat_name=active.chat_name
       and platform_private.mobilerun_destination_is_current(p_tenant,active.route_epoch,active.destination_id)
    ),
    $after$;
begin
 if pg_catalog.strpos(d,'''sameRoom''')>0 or length(d)-length(replace(d,needle,''))<>length(needle)
 then raise exception 'LINE895_CLAIM_CONTRACT_CHANGED';end if;
 execute replace(d,needle,hint||needle);
end $patch$;

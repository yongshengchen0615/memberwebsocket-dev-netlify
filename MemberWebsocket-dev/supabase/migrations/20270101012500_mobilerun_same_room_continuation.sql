-- TEST #895. Preserve the existing lease, global scheduler and atomic claim.
-- A navigation hint is never authority to send. The Edge still needs the
-- claimed payload, a live dispatch grant and a fresh exact native header.
do $migration$
declare
  def text:=pg_catalog.pg_get_functiondef('public.mobilerun_relay_claim_warm(uuid,uuid,uuid)'::regprocedure);
  anchor constant text:=$old$return public.mobilerun_relay_worker(p_tenant,'claim',p_lease,null,null);$old$;
begin
  if length(def)-length(replace(def,anchor,''))<>length(anchor) then
    raise exception 'RELAY_WARM_CLAIM_DRIFT';
  end if;
  execute replace(def,anchor,$new$
  declare claimed jsonb;
  begin
    claimed:=public.mobilerun_relay_worker(p_tenant,'claim',p_lease,null,null);
    if claimed is not null and exists(
      select 1 from platform_private.mobilerun_booking_relay_jobs prev
      join platform_private.mobilerun_booking_relay_jobs nxt
        on nxt.id=(claimed->>'id')::uuid and nxt.id<>prev.id and nxt.status='submitting'
       and nxt.tenant_id=prev.tenant_id and nxt.destination_id=prev.destination_id
       and nxt.route_epoch=prev.route_epoch and nxt.chat_name=prev.chat_name
      join platform_private.mobilerun_reply_runtime r
        on r.singleton and r.cycle_managed and r.phone_cycle is not null
       and prev.updated_at>=r.cycle_started_at
      -- The shop that started the phone can have handed it over. Only the
      -- currently locked lane and that shop's own fresh receipt count.
      join platform_private.mobilerun_booking_relay_lanes l
        on l.tenant_id=p_tenant and l.enabled and l.phase='owned'
       and l.lease_id=p_lease and l.lease_until>clock_timestamp()
      where prev.id=p_finished and prev.tenant_id=p_tenant and prev.status='sent'
        and prev.provider_task_id is not null and prev.updated_at>=clock_timestamp()-interval '45 seconds'
        and prev.id=(select j.id from platform_private.mobilerun_booking_relay_jobs j
          where j.status in ('sent','review') order by j.updated_at desc,j.id desc limit 1)
        and platform_private.mobilerun_pair_route_current(prev)
        and platform_private.mobilerun_pair_route_current(nxt)
    ) then
      return claimed||jsonb_build_object('continueCurrentRoom',true);
    end if;
    return claimed;
  end;$new$);
end $migration$;

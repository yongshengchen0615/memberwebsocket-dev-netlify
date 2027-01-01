-- #895 TEST only. Bind a terminal receipt to its actual event even when
-- the webhook handler acquired a different lease from the submitter.
do $patch$
declare
 worker text:=pg_catalog.pg_get_functiondef('public.mobilerun_relay_worker(uuid,text,uuid,uuid,text)'::regprocedure);
 warm text:=pg_catalog.pg_get_functiondef('public.mobilerun_relay_claim_warm(uuid,uuid,uuid)'::regprocedure);
 snapshot_field constant text:=$old$'state',active.status,$old$;
 original_owner constant text:=$old$and r.cycle_tenant=p_tenant and prev.updated_at>=r.cycle_started_at$old$;
 current_owner constant text:=$new$and prev.updated_at>=r.cycle_started_at
      join platform_private.mobilerun_booking_relay_lanes lane
        on lane.tenant_id=p_tenant and lane.enabled and lane.phase='owned'
       and lane.lease_id=p_lease and lane.lease_until>clock_timestamp()$new$;
begin
 if length(worker)-length(replace(worker,snapshot_field,''))<>length(snapshot_field)
    or pg_catalog.strpos(worker,snapshot_field||$event$'eventKind'$event$)>0
    or length(warm)-length(replace(warm,original_owner,''))<>length(original_owner)
 then raise exception 'LINE895_CLAIM_CONTRACT_CHANGED';end if;
 execute replace(worker,snapshot_field,snapshot_field||$new$'eventKind',active.event_kind,$new$);
 -- The tenant that booted the device is not necessarily the current owner.
 -- Reuse only the recipient shop's OWN latest verified receipt and live
 -- lease. All previous/current route, room, grant and cycle checks remain.
 execute replace(warm,original_owner,current_owner);
end $patch$;

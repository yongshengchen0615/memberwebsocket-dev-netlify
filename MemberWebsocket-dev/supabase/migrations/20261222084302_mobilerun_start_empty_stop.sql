-- TEST-only. The worker has positively observed its own starting phone ready.
-- Reconcile and atomically reserve an immediate stop only if every enabled
-- merchant queue is empty and no provider submission is active. New jobs
-- admitted after the reservation remain queued for the existing next wake.
create function platform_private.mobilerun_relay_reconcile_start(p_tenant uuid,p_lease uuid)
returns text language plpgsql set search_path='' as $$
declare next_phase text;
begin
 perform pg_catalog.pg_advisory_xact_lock(1936588913, 1);
 perform 1 from platform_private.mobilerun_booking_relay_lanes
 where tenant_id=p_tenant and phase='starting' and lease_id=p_lease
   and lease_until>clock_timestamp() for update;
 if not found then return null;end if;
 next_phase:=case when exists(select 1 from platform_private.mobilerun_booking_relay_jobs j
   join platform_private.mobilerun_booking_relay_lanes l using(tenant_id)
   where j.status in ('submitting','running')
     or (l.enabled and j.status='queued' and platform_private.mobilerun_queue_disposition(j) is null))
   then 'owned' else 'stopping' end;
 update platform_private.mobilerun_booking_relay_lanes
 set phase=next_phase,idle_since=null where tenant_id=p_tenant;
 return next_phase;
end $$;
revoke all on function platform_private.mobilerun_relay_reconcile_start(uuid,uuid)
 from public,anon,authenticated,service_role;

-- Preserve the exact deployed worker/claim/observation contract. Add the
-- new startup-only action before the generic lane row lock, keeping the
-- existing lock ordering: global queue fence, then lane row.
do $source$
declare definition text;
 marker constant text := $old$ if p_action='reserve_stop' then$old$;
 addition constant text := $new$ if p_action='reconcile_start' then
   if p_value is distinct from 'ready' then return null;end if;
   return to_jsonb(platform_private.mobilerun_relay_reconcile_start(p_tenant,p_lease));
 end if;
 if p_action='reserve_stop' then$new$;
begin
 select pg_get_functiondef('public.mobilerun_relay_worker(uuid,text,uuid,uuid,text)'::regprocedure) into strict definition;
 if length(definition)-length(replace(definition,marker,''))<>length(marker) then
  raise exception 'MOBILERUN_START_RECONCILIATION_DRIFT';
 end if;
 execute replace(definition,marker,addition);
end
$source$;

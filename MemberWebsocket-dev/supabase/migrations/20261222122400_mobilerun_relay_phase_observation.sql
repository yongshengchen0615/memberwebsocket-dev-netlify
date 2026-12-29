-- TEST only: remember the database timestamp of actual phase transitions.
-- Existing in-flight lanes retain NULL rather than an invented start time.
alter table platform_private.mobilerun_booking_relay_lanes
 add column phase_changed_at timestamptz;

create function platform_private.mobilerun_relay_stamp_phase()
returns trigger language plpgsql set search_path='' as $fn$
begin
 new.phase_changed_at:=case when new.phase is distinct from old.phase
   then clock_timestamp() else old.phase_changed_at end;
 return new;
end $fn$;
revoke all on function platform_private.mobilerun_relay_stamp_phase() from public,anon,authenticated,service_role;
create trigger mobilerun_relay_stamp_phase before update on platform_private.mobilerun_booking_relay_lanes
 for each row execute function platform_private.mobilerun_relay_stamp_phase();

-- Retain the prior worker contract. Only the explicit observed variants return
-- a duration; measure between durable database phase transitions rather than
-- estimating from parallel phone status and snapshot calls.
do $patch$
declare d text;
 decl constant text := $old$ new_id uuid;$old$;
 decl_new constant text := $new$ new_id uuid;
 phase_reserved timestamptz;
 phase_observed timestamptz;
 observed_phase text;$new$;
 start_old constant text := $old$ if p_action='reconcile_start' then
   if p_value is distinct from 'ready' then return null;end if;
   return to_jsonb(platform_private.mobilerun_relay_reconcile_start(p_tenant,p_lease));
 end if;$old$;
 start_new constant text := $new$ if p_action='reconcile_start' then
   if p_value='ready' then return to_jsonb(platform_private.mobilerun_relay_reconcile_start(p_tenant,p_lease));end if;
   if p_value is distinct from 'ready_observed' then return null;end if;
   -- Same global-before-row lock order as the original startup reconciliation.
   perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
   select phase_changed_at into phase_reserved from platform_private.mobilerun_booking_relay_lanes
    where tenant_id=p_tenant and phase='starting' and lease_id=p_lease and lease_until>clock_timestamp() for update;
   if not found then return null;end if;
   observed_phase:=platform_private.mobilerun_relay_reconcile_start(p_tenant,p_lease);
   if observed_phase is null then return null;end if;
   select phase_changed_at into phase_observed from platform_private.mobilerun_booking_relay_lanes where tenant_id=p_tenant;
   return jsonb_strip_nulls(jsonb_build_object('phase',observed_phase,'phaseElapsedMs',
    case when isfinite(phase_reserved) and isfinite(phase_observed) and phase_observed>=phase_reserved
      then floor(extract(epoch from phase_observed-phase_reserved)*1000)::bigint end));
 end if;$new$;
 stop_old constant text := $old$ when 'reconcile' then
   return to_jsonb(platform_private.mobilerun_relay_reconcile_device(p_tenant,p_lease,p_value));$old$;
 stop_new constant text := $new$ when 'reconcile' then
   if p_value='stopped_observed' then
    matched:=platform_private.mobilerun_relay_reconcile_device(p_tenant,p_lease,'stopped');
    if not matched then return jsonb_build_object('changed',false);end if;
    select phase_changed_at into phase_observed from platform_private.mobilerun_booking_relay_lanes where tenant_id=p_tenant;
    -- Unexpectedly stopped owned devices have no stop reservation to time.
    return jsonb_strip_nulls(jsonb_build_object('changed',true,'phaseElapsedMs',
     case when lane.phase='stopping' and isfinite(lane.phase_changed_at) and isfinite(phase_observed)
       and phase_observed>=lane.phase_changed_at
       then floor(extract(epoch from phase_observed-lane.phase_changed_at)*1000)::bigint end));
   end if;
   return to_jsonb(platform_private.mobilerun_relay_reconcile_device(p_tenant,p_lease,p_value));$new$;
begin
 select pg_get_functiondef('public.mobilerun_relay_worker(uuid,text,uuid,uuid,text)'::regprocedure) into strict d;
 if length(d)-length(replace(d,decl,''))<>length(decl) or
    length(d)-length(replace(d,start_old,''))<>length(start_old) or
    length(d)-length(replace(d,stop_old,''))<>length(stop_old) then
  raise exception 'MOBILERUN_PHASE_OBSERVATION_WORKER_DRIFT';
 end if;
 execute replace(replace(replace(d,decl,decl_new),start_old,start_new),stop_old,stop_new);
end $patch$;

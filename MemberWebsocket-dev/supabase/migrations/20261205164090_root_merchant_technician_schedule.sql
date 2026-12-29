-- Root schedules do not list technician applicants, LINE IDs, notes or
-- bookings. Preserve both the native availability lock and conflict guard.
CREATE FUNCTION public.platform_root_merchant_technician_schedule(
 p_actor text,p_slug text,p_issued_at timestamptz,p_command text,
 p_technician uuid DEFAULT NULL,p_version text DEFAULT NULL,p_body jsonb DEFAULT '{}'::jsonb
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE t platform_private.tenants; present boolean; state jsonb; v text;
BEGIN
 IF p_command IS NULL OR p_command NOT IN ('list','get','schedule.save','vacation.save')
    OR jsonb_typeof(p_body) IS DISTINCT FROM 'object'
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 t:=platform_private.require_root_merchant_settings_target(p_actor,p_slug,p_issued_at);
 IF t.features->'booking' IS DISTINCT FROM 'true'::jsonb OR t.features->'technician'='false'::jsonb
 THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;

 IF p_command='list' THEN
    EXECUTE format($q$SELECT coalesce(jsonb_agg(jsonb_build_object('id',k.id,'name',k.name,'active',k.is_active)
      ORDER BY k.sort_order,k.name,k.id),'[]') FROM %I.booking_technicians k
      WHERE to_jsonb(k)->>'removed_at' IS NULL$q$,t.runtime_schema) INTO state;
    RETURN jsonb_build_object('business',t.slug,'technicians',state);
 END IF;
 IF p_technician IS NULL THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 EXECUTE format('SELECT true FROM %I.booking_technicians k WHERE k.id=$1
   AND to_jsonb(k)->>''removed_at'' IS NULL FOR SHARE',t.runtime_schema) INTO present USING p_technician;
 IF present IS DISTINCT FROM true THEN RAISE EXCEPTION 'TECHNICIAN_NOT_FOUND'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('technician:availability:'||t.id::text||':'||p_technician::text,0));
 state:=platform_private.technician_availability_state(t,p_technician,false);
 v:=encode(sha256(convert_to(state::text,'UTF8')),'hex');
 IF p_command<>'get' THEN
    IF p_version IS DISTINCT FROM v THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
    IF p_command='schedule.save' THEN
       IF p_body - ARRAY['workStartTime','workEndTime']<>'{}'::jsonb
          OR jsonb_typeof(p_body->'workStartTime') IS DISTINCT FROM 'string'
          OR jsonb_typeof(p_body->'workEndTime') IS DISTINCT FROM 'string'
       THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
       PERFORM platform_private.technician_availability_write_by_authority(t,p_technician,'schedule.save',p_body,true);
    ELSE
       IF p_body - ARRAY['addDates','removeDates']<>'{}'::jsonb THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
       PERFORM platform_private.technician_availability_edit_dates(t,p_technician,
         p_body||jsonb_build_object('expectedVersion',v),true);
    END IF;
    INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
      VALUES(p_actor,t.id,'TECHNICIAN_AVAILABILITY_UPDATED',
        jsonb_build_object('technicianId',p_technician,'operation',p_command,'authority','platform-root'));
    state:=platform_private.technician_availability_state(t,p_technician,false);
    v:=encode(sha256(convert_to(state::text,'UTF8')),'hex');
 END IF;
 RETURN state||jsonb_build_object('business',t.slug,'technicianId',p_technician,'version',v);
END $fn$;
REVOKE ALL ON FUNCTION public.platform_root_merchant_technician_schedule(text,text,timestamptz,text,uuid,text,jsonb)
 FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_root_merchant_technician_schedule(text,text,timestamptz,text,uuid,text,jsonb)
 TO service_role;
NOTIFY pgrst,'reload schema';

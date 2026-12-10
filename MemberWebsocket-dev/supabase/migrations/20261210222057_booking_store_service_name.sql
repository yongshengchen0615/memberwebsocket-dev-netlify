-- Keep the existing included service identity and the settings version lock.
-- The system catalog title is already used to record new booking item snapshots.
CREATE FUNCTION platform_private.normalize_booking_store_service_name(p_name text)
RETURNS text LANGUAGE plpgsql IMMUTABLE STRICT SET search_path='' AS $fn$
DECLARE v_name text;
BEGIN
 IF p_name ~ U&'[\0001-\001F\007F-\009F\2028\2029]' THEN
  RAISE EXCEPTION 'INVALID_STORE_SERVICE_NAME' USING ERRCODE='22023';
 END IF;
 v_name:=btrim(p_name,U&' \00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\202F\205F\3000\FEFF');
 IF char_length(v_name)>60 THEN
  RAISE EXCEPTION 'INVALID_STORE_SERVICE_NAME' USING ERRCODE='22023';
 END IF;
 RETURN CASE WHEN v_name IN ('','到店準備','店內服務（肩頸／龜苓膏／熱茶）') THEN '店內服務' ELSE v_name END;
END;
$fn$;
REVOKE ALL ON FUNCTION platform_private.normalize_booking_store_service_name(text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION platform_private.normalize_booking_store_service_name(text) TO service_role;

CREATE FUNCTION platform_private.booking_store_service_display_name(p_title text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path='' AS $fn$
 SELECT CASE WHEN p_title IS NULL OR p_title IN ('','到店準備','店內服務（肩頸／龜苓膏／熱茶）')
  THEN '店內服務' ELSE p_title END;
$fn$;
REVOKE ALL ON FUNCTION platform_private.booking_store_service_display_name(text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION platform_private.booking_store_service_display_name(text) TO service_role;

CREATE FUNCTION public.save_booking_shared_settings_v13(
 p_work_start_time time,p_work_end_time time,p_slot_interval_minutes integer,
 p_min_advance_days integer,p_max_advance_days integer,p_booking_notice text,
 p_store_service_minutes integer,p_reminder_enabled boolean,p_reminder_time time,
 p_expected_updated_at timestamptz,p_actor text,p_snapshot_location_required boolean,
 p_ticket_booking_required boolean,p_snapshot_locations jsonb,p_phone_booking_number text,
 p_max_end_overrun_minutes integer,p_slot_buffer_minutes integer,p_pending_booking_limit integer,
 p_store_service_name text
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $fn$
DECLARE v_saved public.booking_settings%ROWTYPE;
 v_store_id constant uuid:='00000000-0000-4000-8000-000000000010';
 v_old_title text; v_name text;
BEGIN
 v_name:=platform_private.normalize_booking_store_service_name(p_store_service_name);
 IF p_pending_booking_limit IS NULL THEN
  SELECT * INTO STRICT v_saved FROM public.save_booking_shared_settings_v11(
   p_work_start_time,p_work_end_time,p_slot_interval_minutes,p_min_advance_days,p_max_advance_days,
   p_booking_notice,p_store_service_minutes,p_reminder_enabled,p_reminder_time,p_expected_updated_at,p_actor,
   p_snapshot_location_required,p_ticket_booking_required,p_snapshot_locations,p_phone_booking_number,
   p_max_end_overrun_minutes,p_slot_buffer_minutes);
 ELSE
  SELECT * INTO STRICT v_saved FROM public.save_booking_shared_settings_v12(
   p_work_start_time,p_work_end_time,p_slot_interval_minutes,p_min_advance_days,p_max_advance_days,
   p_booking_notice,p_store_service_minutes,p_reminder_enabled,p_reminder_time,p_expected_updated_at,p_actor,
   p_snapshot_location_required,p_ticket_booking_required,p_snapshot_locations,p_phone_booking_number,
   p_max_end_overrun_minutes,p_slot_buffer_minutes,p_pending_booking_limit);
 END IF;
 SELECT title INTO v_old_title FROM public.booking_services WHERE id=v_store_id AND deleted_at IS NULL FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'BOOKING_SETTINGS_MISSING'; END IF;
 IF v_name IS NOT NULL AND v_name IS DISTINCT FROM platform_private.booking_store_service_display_name(v_old_title) THEN
  UPDATE public.booking_services SET title=v_name WHERE id=v_store_id;
  INSERT INTO public.booking_audit_events(actor_line_user_id,actor_role,action,target_type,target_id,result,metadata)
   VALUES(p_actor,'admin','BOOKING_STORE_SERVICE_NAME_UPDATED','booking_settings','1','success',
    jsonb_build_object('version',v_saved.updated_at));
  v_old_title:=v_name;
 END IF;
 RETURN jsonb_build_object('settings',to_jsonb(v_saved),'store_service_name',platform_private.booking_store_service_display_name(v_old_title));
END;
$fn$;

CREATE FUNCTION platform_private.install_booking_store_service_name(p_schema text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE sig constant text:='save_booking_shared_settings_v13(time,time,integer,integer,integer,text,integer,boolean,time,timestamptz,text,boolean,boolean,jsonb,text,integer,integer,integer,text)';
 definition text;
BEGIN
 IF p_schema IS NULL OR (p_schema<>'public' AND (
  p_schema !~ '^business_[0-9a-f]{32}$' OR NOT EXISTS(
   SELECT 1 FROM platform_private.tenants WHERE runtime_schema=p_schema)
 )) THEN RAISE EXCEPTION 'BOOKING_SETTINGS_INVALID_SCHEMA'; END IF;
 IF p_schema<>'public' THEN
  SELECT pg_get_functiondef(('public.'||sig)::regprocedure) INTO STRICT definition;
  EXECUTE replace(definition,'public.',format('%I.',p_schema));
 END IF;
 EXECUTE format('REVOKE ALL ON FUNCTION %I.%s FROM PUBLIC,anon,authenticated',p_schema,sig);
 EXECUTE format('GRANT EXECUTE ON FUNCTION %I.%s TO service_role',p_schema,sig);
END;
$fn$;
REVOKE ALL ON FUNCTION platform_private.install_booking_store_service_name(text) FROM PUBLIC,anon,authenticated,service_role;

DO $install$
DECLARE s text;
BEGIN
 PERFORM platform_private.install_booking_store_service_name('public');
 FOR s IN SELECT runtime_schema FROM platform_private.tenants WHERE runtime_schema IS NOT NULL LOOP
  PERFORM platform_private.install_booking_store_service_name(s);
 END LOOP;
END;
$install$;

ALTER FUNCTION public.platform_provision_business(uuid) RENAME TO platform_provision_before_store_service_name;
REVOKE ALL ON FUNCTION public.platform_provision_before_store_service_name(uuid) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.platform_provision_business(p_tenant_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE s text;
BEGIN
 PERFORM public.platform_provision_before_store_service_name(p_tenant_id);
 SELECT runtime_schema INTO STRICT s FROM platform_private.tenants WHERE id=p_tenant_id;
 PERFORM platform_private.install_booking_store_service_name(s);
END;
$fn$;
REVOKE ALL ON FUNCTION public.platform_provision_business(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_provision_business(uuid) TO service_role;
-- The original root workbench path has its own versioned settings write;
-- extend that precise projection without changing its scope or activation gate.
DO $root$
DECLARE d text;
BEGIN
 d:=pg_get_functiondef('public.platform_root_native_booking_settings(text,text,text,jsonb)'::regprocedure);
 d:=platform_private.booking_roster_replace_once(d,
  $old$store_mins integer; catalog_source text;$old$,
  $new$store_mins integer; store_name text; catalog_source text;$new$);
 d:=platform_private.booking_roster_replace_once(d,
  $old$  EXECUTE format('UPDATE %I.booking_services SET duration_minutes=$1,updated_at=clock_timestamp()
      WHERE id=$2 AND deleted_at IS NULL RETURNING id IS NOT NULL',p) INTO guard USING store_mins,store_id;$old$,
  $new$  IF p_input ? 'storeServiceName' THEN
   IF jsonb_typeof(p_input->'storeServiceName') IS DISTINCT FROM 'string' THEN
    RAISE EXCEPTION 'INVALID_STORE_SERVICE_NAME' USING ERRCODE='22023';
   END IF;
   store_name:=platform_private.normalize_booking_store_service_name(p_input->>'storeServiceName');
  END IF;
  EXECUTE format('UPDATE %I.booking_services SET duration_minutes=$1,updated_at=clock_timestamp(),
      title=CASE WHEN $3 IS NULL OR $3=platform_private.booking_store_service_display_name(title) THEN title ELSE $3 END
      WHERE id=$2 AND deleted_at IS NULL RETURNING id IS NOT NULL',p) INTO guard USING store_mins,store_id,store_name;$new$);
 d:=platform_private.booking_roster_replace_once(d,
  $old$'storeServiceMinutes',s.duration_minutes,'bookingNotice',b.booking_notice$old$,
  $new$'storeServiceMinutes',s.duration_minutes,'storeServiceName',platform_private.booking_store_service_display_name(s.title),
     'bookingNotice',b.booking_notice$new$);
 EXECUTE d;
END;
$root$;
NOTIFY pgrst,'reload schema';

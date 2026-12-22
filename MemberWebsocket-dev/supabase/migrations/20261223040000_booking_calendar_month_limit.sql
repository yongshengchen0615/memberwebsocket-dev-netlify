-- NULL retains the previous day-only policy; zero means this calendar month.
ALTER TABLE public.booking_settings ADD COLUMN IF NOT EXISTS max_advance_months integer
 CHECK (max_advance_months BETWEEN 0 AND 12);

CREATE FUNCTION public.save_booking_shared_settings_v14(
 p_work_start_time time,p_work_end_time time,p_slot_interval_minutes integer,
 p_min_advance_days integer,p_max_advance_days integer,p_booking_notice text,
 p_store_service_minutes integer,p_reminder_enabled boolean,p_reminder_time time,
 p_expected_updated_at timestamptz,p_actor text,p_snapshot_location_required boolean,
 p_ticket_booking_required boolean,p_snapshot_locations jsonb,p_phone_booking_number text,
 p_max_end_overrun_minutes integer,p_slot_buffer_minutes integer,p_pending_booking_limit integer,
 p_store_service_name text,p_max_advance_months integer
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $fn$
DECLARE v_result jsonb; v_saved public.booking_settings%ROWTYPE;
BEGIN
 IF p_max_advance_months IS NOT NULL AND p_max_advance_months NOT BETWEEN 0 AND 12 THEN
  RAISE EXCEPTION 'INVALID_MAX_ADVANCE_MONTHS' USING ERRCODE='22023';
 END IF;
 -- v13 performs the existing permission/version checks and locks the row.
 v_result:=public.save_booking_shared_settings_v13(
  p_work_start_time,p_work_end_time,p_slot_interval_minutes,p_min_advance_days,p_max_advance_days,
  p_booking_notice,p_store_service_minutes,p_reminder_enabled,p_reminder_time,p_expected_updated_at,p_actor,
  p_snapshot_location_required,p_ticket_booking_required,p_snapshot_locations,p_phone_booking_number,
  p_max_end_overrun_minutes,p_slot_buffer_minutes,p_pending_booking_limit,p_store_service_name);
 UPDATE public.booking_settings SET max_advance_months=p_max_advance_months WHERE id=1 RETURNING * INTO STRICT v_saved;
 RETURN jsonb_set(v_result,'{settings}',to_jsonb(v_saved));
END;
$fn$;

CREATE FUNCTION platform_private.install_booking_calendar_month_limit(p_schema text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE sig constant text:='save_booking_shared_settings_v14(time,time,integer,integer,integer,text,integer,boolean,time,timestamptz,text,boolean,boolean,jsonb,text,integer,integer,integer,text,integer)';
 definition text; guard_sig text;
 needle constant text:='IF v_max_days>0 AND new.booking_date>v_today+v_max_days';
BEGIN
 IF p_schema IS NULL OR (p_schema<>'public' AND (
   p_schema !~ '^business_[0-9a-f]{32}$' OR NOT EXISTS(
    SELECT 1 FROM platform_private.tenants WHERE runtime_schema=p_schema)
 )) THEN RAISE EXCEPTION 'BOOKING_SETTINGS_INVALID_SCHEMA'; END IF;
 IF p_schema<>'public' THEN
  EXECUTE format('ALTER TABLE %I.booking_settings ADD COLUMN IF NOT EXISTS max_advance_months integer CHECK (max_advance_months BETWEEN 0 AND 12)',p_schema);
  SELECT pg_get_functiondef(('public.'||sig)::regprocedure) INTO STRICT definition;
  EXECUTE replace(definition,'public.',format('%I.',p_schema));
 END IF;
 EXECUTE format('REVOKE ALL ON FUNCTION %I.%s FROM PUBLIC,anon,authenticated',p_schema,sig);
 EXECUTE format('GRANT EXECUTE ON FUNCTION %I.%s TO service_role',p_schema,sig);
 guard_sig:=format('%I.enforce_booking_advance_window()',p_schema);
 definition:=pg_get_functiondef(guard_sig::regprocedure);
 IF position('v_settings.max_advance_months' IN definition)=0 THEN
  IF length(definition)-length(replace(definition,needle,''))<>length(needle) THEN
   RAISE EXCEPTION 'BOOKING_MONTH_LIMIT_CONTRACT_CHANGED: %',guard_sig;
  END IF;
  EXECUTE replace(definition,needle,
   'IF v_settings.max_advance_months IS NOT NULL AND new.booking_date >=
     (date_trunc(''month'',v_today::timestamp)+make_interval(months=>v_settings.max_advance_months+1))::date
    THEN RAISE EXCEPTION ''BOOKING_TOO_FAR''; END IF;
    '||needle);
 END IF;
END;
$fn$;
REVOKE ALL ON FUNCTION platform_private.install_booking_calendar_month_limit(text) FROM PUBLIC,anon,authenticated,service_role;

DO $install$
DECLARE s text;
BEGIN
 PERFORM platform_private.install_booking_calendar_month_limit('public');
 FOR s IN SELECT runtime_schema FROM platform_private.tenants WHERE runtime_schema IS NOT NULL LOOP
  PERFORM platform_private.install_booking_calendar_month_limit(s);
 END LOOP;
END;
$install$;

ALTER FUNCTION public.platform_provision_business(uuid) RENAME TO platform_provision_before_booking_month_limit;
REVOKE ALL ON FUNCTION public.platform_provision_before_booking_month_limit(uuid) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.platform_provision_business(p_tenant_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE s text;
BEGIN
 PERFORM public.platform_provision_before_booking_month_limit(p_tenant_id);
 SELECT runtime_schema INTO STRICT s FROM platform_private.tenants WHERE id=p_tenant_id;
 PERFORM platform_private.install_booking_calendar_month_limit(s);
END;
$fn$;
REVOKE ALL ON FUNCTION public.platform_provision_business(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_provision_business(uuid) TO service_role;

-- Root native uses the same versioned settings row; omitted fields preserve old settings.
DO $root$
DECLARE d text;
BEGIN
 d:=pg_get_functiondef('public.platform_root_native_booking_settings(text,text,text,jsonb)'::regprocedure);
 d:=platform_private.booking_roster_replace_once(d,
  $old$max_days:=(p_input->>'maxAdvanceDays')::int;$old$,
  $new$max_days:=(p_input->>'maxAdvanceDays')::int;
  IF p_input ? 'maxAdvanceMonths' AND p_input->'maxAdvanceMonths'<>'null'::jsonb THEN
   IF jsonb_typeof(p_input->'maxAdvanceMonths') IS DISTINCT FROM 'number'
    OR p_input->>'maxAdvanceMonths' !~ '^(0|[1-9]|1[0-2])$'
   THEN RAISE EXCEPTION 'INVALID_MAX_ADVANCE_MONTHS' USING ERRCODE='22023'; END IF;
  END IF;$new$);
 d:=platform_private.booking_roster_replace_once(d,
  $old$min_advance_days=$4,max_advance_days=$5,phone_booking_number=$6,pending_booking_limit=$7,$old$,
  $new$min_advance_days=$4,max_advance_days=$5,phone_booking_number=$6,pending_booking_limit=$7,
    max_advance_months=CASE WHEN $13 ? 'maxAdvanceMonths' THEN ($13->>'maxAdvanceMonths')::integer ELSE b.max_advance_months END,$new$);
 d:=platform_private.booking_roster_replace_once(d,
  $old$END,actor,expected;$old$,
  $new$END,actor,expected,p_input;$new$);
 d:=platform_private.booking_roster_replace_once(d,
  $old$'maxAdvanceDays',b.max_advance_days,'pendingBookingLimit'$old$,
  $new$'maxAdvanceDays',b.max_advance_days,'maxAdvanceMonths',b.max_advance_months,'pendingBookingLimit'$new$);
 EXECUTE d;
END;
$root$;
NOTIFY pgrst,'reload schema';

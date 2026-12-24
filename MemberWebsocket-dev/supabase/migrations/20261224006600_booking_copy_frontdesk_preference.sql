-- One setting per merchant. Old clients preserve the preference and the
-- existing default still includes a configured, authorized entrance.
ALTER TABLE public.booking_settings ADD COLUMN IF NOT EXISTS append_frontdesk_copy_link boolean NOT NULL DEFAULT true;

CREATE FUNCTION platform_private.require_booking_copy_frontdesk(p_schema text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE permitted boolean;
BEGIN
 SELECT t.features->'booking'='true'::jsonb AND t.features->'frontdesk'='true'::jsonb
 INTO permitted FROM platform_private.tenants t WHERE t.runtime_schema=p_schema FOR SHARE;
 IF permitted IS DISTINCT FROM true THEN RAISE EXCEPTION 'FRONTDESK_UNAVAILABLE'; END IF;
END;
$fn$;
REVOKE ALL ON FUNCTION platform_private.require_booking_copy_frontdesk(text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION platform_private.require_booking_copy_frontdesk(text) TO service_role;

CREATE FUNCTION public.save_booking_shared_settings_v15(
 p_work_start_time time,p_work_end_time time,p_slot_interval_minutes integer,
 p_min_advance_days integer,p_max_advance_days integer,p_booking_notice text,
 p_store_service_minutes integer,p_reminder_enabled boolean,p_reminder_time time,
 p_expected_updated_at timestamptz,p_actor text,p_snapshot_location_required boolean,
 p_ticket_booking_required boolean,p_snapshot_locations jsonb,p_phone_booking_number text,
 p_max_end_overrun_minutes integer,p_slot_buffer_minutes integer,p_pending_booking_limit integer,
 p_store_service_name text,p_max_advance_months integer,p_change_max_advance_months boolean,
 p_append_frontdesk_copy_link boolean
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $fn$
DECLARE v_result jsonb; v_saved public.booking_settings%ROWTYPE;
BEGIN
 IF p_append_frontdesk_copy_link IS NULL OR p_change_max_advance_months IS NULL
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 -- Lock the merchant feature grant before the existing versioned settings write.
 -- The client never supplies the schema: this literal is bound at installation.
 PERFORM platform_private.require_booking_copy_frontdesk('public');
 IF p_change_max_advance_months THEN
  v_result:=public.save_booking_shared_settings_v14(
   p_work_start_time,p_work_end_time,p_slot_interval_minutes,p_min_advance_days,p_max_advance_days,
   p_booking_notice,p_store_service_minutes,p_reminder_enabled,p_reminder_time,p_expected_updated_at,p_actor,
   p_snapshot_location_required,p_ticket_booking_required,p_snapshot_locations,p_phone_booking_number,
   p_max_end_overrun_minutes,p_slot_buffer_minutes,p_pending_booking_limit,p_store_service_name,p_max_advance_months);
 ELSE
  v_result:=public.save_booking_shared_settings_v13(
   p_work_start_time,p_work_end_time,p_slot_interval_minutes,p_min_advance_days,p_max_advance_days,
   p_booking_notice,p_store_service_minutes,p_reminder_enabled,p_reminder_time,p_expected_updated_at,p_actor,
   p_snapshot_location_required,p_ticket_booking_required,p_snapshot_locations,p_phone_booking_number,
   p_max_end_overrun_minutes,p_slot_buffer_minutes,p_pending_booking_limit,p_store_service_name);
 END IF;
 UPDATE public.booking_settings SET append_frontdesk_copy_link=p_append_frontdesk_copy_link
 WHERE id=1 RETURNING * INTO STRICT v_saved;
 RETURN jsonb_set(v_result,'{settings}',to_jsonb(v_saved));
END;
$fn$;

CREATE FUNCTION platform_private.install_booking_copy_frontdesk_preference(p_schema text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE sig constant text:='save_booking_shared_settings_v15(time,time,integer,integer,integer,text,integer,boolean,time,timestamptz,text,boolean,boolean,jsonb,text,integer,integer,integer,text,integer,boolean,boolean)';
 definition text;
BEGIN
 IF p_schema IS NULL OR (p_schema<>'public' AND (
   p_schema !~ '^business_[0-9a-f]{32}$' OR NOT EXISTS(
    SELECT 1 FROM platform_private.tenants WHERE runtime_schema=p_schema)
 )) THEN RAISE EXCEPTION 'BOOKING_SETTINGS_INVALID_SCHEMA'; END IF;
 IF p_schema<>'public' THEN
  EXECUTE format('ALTER TABLE %I.booking_settings ADD COLUMN IF NOT EXISTS append_frontdesk_copy_link boolean NOT NULL DEFAULT true',p_schema);
  SELECT pg_get_functiondef(('public.'||sig)::regprocedure) INTO STRICT definition;
  EXECUTE replace(replace(definition,'public.',format('%I.',p_schema)),'''public''',quote_literal(p_schema));
 END IF;
 EXECUTE format('REVOKE ALL ON FUNCTION %I.%s FROM PUBLIC,anon,authenticated',p_schema,sig);
 EXECUTE format('GRANT EXECUTE ON FUNCTION %I.%s TO service_role',p_schema,sig);
END;
$fn$;
REVOKE ALL ON FUNCTION platform_private.install_booking_copy_frontdesk_preference(text) FROM PUBLIC,anon,authenticated,service_role;
DO $install$
DECLARE s text;
BEGIN
 PERFORM platform_private.install_booking_copy_frontdesk_preference('public');
 FOR s IN SELECT runtime_schema FROM platform_private.tenants WHERE runtime_schema IS NOT NULL LOOP
  PERFORM platform_private.install_booking_copy_frontdesk_preference(s);
 END LOOP;
END;
$install$;
ALTER FUNCTION public.platform_provision_business(uuid) RENAME TO platform_provision_before_booking_copy_frontdesk;
REVOKE ALL ON FUNCTION public.platform_provision_before_booking_copy_frontdesk(uuid) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.platform_provision_business(p_tenant_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE s text;
BEGIN
 PERFORM public.platform_provision_before_booking_copy_frontdesk(p_tenant_id);
 SELECT runtime_schema INTO STRICT s FROM platform_private.tenants WHERE id=p_tenant_id;
 PERFORM platform_private.install_booking_copy_frontdesk_preference(s);
END;
$fn$;
REVOKE ALL ON FUNCTION public.platform_provision_business(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_provision_business(uuid) TO service_role;
-- Root native uses its already locked merchant and the same settings write.
DO $root$
DECLARE d text;
BEGIN
 d:=pg_get_functiondef('public.platform_root_native_booking_settings(text,text,text,jsonb)'::regprocedure);
 d:=platform_private.booking_roster_replace_once(d,
  $old$max_days:=(p_input->>'maxAdvanceDays')::int;$old$,
  $new$max_days:=(p_input->>'maxAdvanceDays')::int;
  IF p_input ? 'appendFrontdeskCopyLink' THEN
   IF jsonb_typeof(p_input->'appendFrontdeskCopyLink') IS DISTINCT FROM 'boolean'
   THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
   IF t.features->'booking' IS DISTINCT FROM 'true'::jsonb OR t.features->'frontdesk' IS DISTINCT FROM 'true'::jsonb
   THEN RAISE EXCEPTION 'FRONTDESK_UNAVAILABLE'; END IF;
  END IF;$new$);
 d:=platform_private.booking_roster_replace_once(d,
  $old$max_advance_months=CASE WHEN $13 ? 'maxAdvanceMonths' THEN ($13->>'maxAdvanceMonths')::integer ELSE b.max_advance_months END,$old$,
  $new$max_advance_months=CASE WHEN $13 ? 'maxAdvanceMonths' THEN ($13->>'maxAdvanceMonths')::integer ELSE b.max_advance_months END,
    append_frontdesk_copy_link=CASE WHEN $13 ? 'appendFrontdeskCopyLink' THEN ($13->>'appendFrontdeskCopyLink')::boolean ELSE b.append_frontdesk_copy_link END,$new$);
 d:=platform_private.booking_roster_replace_once(d,
  $old$'maxAdvanceMonths',b.max_advance_months,'pendingBookingLimit'$old$,
  $new$'maxAdvanceMonths',b.max_advance_months,'appendFrontdeskCopyLink',b.append_frontdesk_copy_link,'pendingBookingLimit'$new$);
 d:=platform_private.booking_roster_replace_once(d,
  $old$INTO settings USING store_id,snapshot_allowed,t.id;$old$,
  $new$INTO settings USING store_id,snapshot_allowed,t.id;
  settings:=settings||jsonb_build_object('frontdeskCopySettingAvailable',coalesce(t.features->'booking'='true'::jsonb AND t.features->'frontdesk'='true'::jsonb,false));$new$);
 EXECUTE d;
END;
$root$;
NOTIFY pgrst,'reload schema';

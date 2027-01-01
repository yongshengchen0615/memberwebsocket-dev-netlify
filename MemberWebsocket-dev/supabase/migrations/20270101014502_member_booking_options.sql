-- #429. Preserve existing shops and clients. A missing field means leave it
-- alone. These controls apply to member actions, never to assisted check-in,
-- booking cancellation, staff edits, settlement or review of an existing claim.
CREATE FUNCTION public.save_booking_shared_settings_v16(
 p_work_start_time time,p_work_end_time time,p_slot_interval_minutes integer,
 p_min_advance_days integer,p_max_advance_days integer,p_booking_notice text,
 p_store_service_minutes integer,p_reminder_enabled boolean,p_reminder_time time,
 p_expected_updated_at timestamptz,p_actor text,p_snapshot_location_required boolean,
 p_ticket_booking_required boolean,p_snapshot_locations jsonb,p_phone_booking_number text,
 p_max_end_overrun_minutes integer,p_slot_buffer_minutes integer,p_pending_booking_limit integer,
 p_store_service_name text,p_max_advance_months integer,p_change_max_advance_months boolean,
 p_append_frontdesk_copy_link boolean,p_allow_member_booking_edit boolean,p_booking_receipt_review_enabled boolean
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $fn$
DECLARE result jsonb; saved public.booking_settings%ROWTYPE;
BEGIN
 IF p_expected_updated_at IS NULL OR p_change_max_advance_months IS NULL OR
    (p_allow_member_booking_edit IS NULL AND p_booking_receipt_review_enabled IS NULL)
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 -- Hold the same tenant-admin grant through commit, including while
 -- waiting for another settings writer to release the versioned row.
 PERFORM 1 FROM public.admins WHERE line_user_id=p_actor AND role='admin' AND status='active' FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'ADMIN_REQUIRED'; END IF;
 -- All three paths re-use the versioned settings transaction and the
 -- existing manager permission check. Only copy-link changes need frontdesk.
 IF p_append_frontdesk_copy_link IS NOT NULL THEN
  result:=public.save_booking_shared_settings_v15(
   p_work_start_time,p_work_end_time,p_slot_interval_minutes,p_min_advance_days,p_max_advance_days,
   p_booking_notice,p_store_service_minutes,p_reminder_enabled,p_reminder_time,p_expected_updated_at,p_actor,
   p_snapshot_location_required,p_ticket_booking_required,p_snapshot_locations,p_phone_booking_number,
   p_max_end_overrun_minutes,p_slot_buffer_minutes,p_pending_booking_limit,p_store_service_name,
   p_max_advance_months,p_change_max_advance_months,p_append_frontdesk_copy_link);
 ELSIF p_change_max_advance_months THEN
  result:=public.save_booking_shared_settings_v14(
   p_work_start_time,p_work_end_time,p_slot_interval_minutes,p_min_advance_days,p_max_advance_days,
   p_booking_notice,p_store_service_minutes,p_reminder_enabled,p_reminder_time,p_expected_updated_at,p_actor,
   p_snapshot_location_required,p_ticket_booking_required,p_snapshot_locations,p_phone_booking_number,
   p_max_end_overrun_minutes,p_slot_buffer_minutes,p_pending_booking_limit,p_store_service_name,p_max_advance_months);
 ELSE
  result:=public.save_booking_shared_settings_v13(
   p_work_start_time,p_work_end_time,p_slot_interval_minutes,p_min_advance_days,p_max_advance_days,
   p_booking_notice,p_store_service_minutes,p_reminder_enabled,p_reminder_time,p_expected_updated_at,p_actor,
   p_snapshot_location_required,p_ticket_booking_required,p_snapshot_locations,p_phone_booking_number,
   p_max_end_overrun_minutes,p_slot_buffer_minutes,p_pending_booking_limit,p_store_service_name);
 END IF;
 UPDATE public.booking_settings
 SET allow_member_booking_edit=coalesce(p_allow_member_booking_edit,allow_member_booking_edit),
     booking_receipt_review_enabled=coalesce(p_booking_receipt_review_enabled,booking_receipt_review_enabled)
 WHERE id=1 RETURNING * INTO STRICT saved;
 RETURN jsonb_set(result,'{settings}',to_jsonb(saved));
END;
$fn$;

CREATE FUNCTION platform_private.install_member_booking_options(p_schema text)
RETURNS void LANGUAGE plpgsql SET search_path='' AS $install$
DECLARE
 writer constant text:='save_booking_shared_settings_v16(time,time,integer,integer,integer,text,integer,boolean,time,timestamptz,text,boolean,boolean,jsonb,text,integer,integer,integer,text,integer,boolean,boolean,boolean,boolean)';
 entry record;
 definition text;
 guarded text;
 check_sql text;
BEGIN
 IF p_schema IS NULL OR (p_schema<>'public' AND NOT EXISTS (
  SELECT 1 FROM platform_private.tenants t WHERE t.runtime_schema=p_schema
    AND p_schema='business_'||replace(t.id::text,'-','')
 )) THEN RAISE EXCEPTION 'BOOKING_SETTINGS_INVALID_SCHEMA'; END IF;
 EXECUTE format('ALTER TABLE %I.booking_settings
  ADD COLUMN IF NOT EXISTS allow_member_booking_edit boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS booking_receipt_review_enabled boolean NOT NULL DEFAULT true',p_schema);
 IF p_schema<>'public' THEN
  definition:=pg_get_functiondef(('public.'||writer)::regprocedure);
  EXECUTE replace(definition,'public.',format('%I.',p_schema));
 END IF;
 EXECUTE format('REVOKE ALL ON FUNCTION %I.%s FROM PUBLIC,anon,authenticated',p_schema,writer);
 EXECUTE format('GRANT EXECUTE ON FUNCTION %I.%s TO service_role',p_schema,writer);

 -- The legacy edit overloads delegate to the full lead-hours overloads.
 -- Serialize with changes to the same shop's settings until commit. Both
 -- upload preparation and finalization must observe the receipt policy.
 FOR entry IN SELECT * FROM (VALUES
  ('update_booking_bundle_with_benefits_reminder(uuid,timestamptz,text,text,uuid,date,time,jsonb,text,jsonb,boolean,time,integer)','allow_member_booking_edit','MEMBER_BOOKING_EDIT_DISABLED'),
  ('update_group_booking_with_benefits_reminder_v2(uuid,timestamptz,text,text,uuid,date,time,jsonb,text,text,text,text,text,jsonb,boolean,time,integer)','allow_member_booking_edit','MEMBER_BOOKING_EDIT_DISABLED'),
  ('prepare_booking_receipt_request(uuid,uuid,text,text,text,integer)','booking_receipt_review_enabled','BOOKING_RECEIPT_REVIEW_DISABLED'),
  ('finalize_booking_receipt_request(text,uuid,text,timestamptz,text,integer,text)','booking_receipt_review_enabled','BOOKING_RECEIPT_REVIEW_DISABLED')
 ) AS gate(signature,setting,error_code) LOOP
  definition:=pg_get_functiondef(format('%I.%s',p_schema,entry.signature)::regprocedure);
  IF position(entry.error_code in definition)>0 THEN CONTINUE; END IF;
  check_sql:=format('
  PERFORM 1 FROM %I.booking_settings WHERE id=1 AND %I FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION %L; END IF;',p_schema,entry.setting,entry.error_code);
  guarded:=regexp_replace(definition,'(?in)^[[:blank:]]*begin\M','BEGIN'||check_sql);
  IF definition=guarded OR position(entry.error_code in guarded)=0
  THEN RAISE EXCEPTION 'MEMBER_BOOKING_POLICY_SIGNATURE_CHANGED: %',entry.signature; END IF;
  EXECUTE guarded;
 END LOOP;
END;
$install$;
REVOKE ALL ON FUNCTION platform_private.install_member_booking_options(text) FROM PUBLIC,anon,authenticated,service_role;

DO $block$
DECLARE s text; d text;
BEGIN
 LOCK TABLE platform_private.tenants IN SHARE ROW EXCLUSIVE MODE;
 PERFORM platform_private.install_member_booking_options('public');
 FOR s IN SELECT runtime_schema FROM platform_private.tenants WHERE runtime_schema IS NOT NULL ORDER BY runtime_schema LOOP
  PERFORM platform_private.install_member_booking_options(s);
 END LOOP;
 -- The native platform workbench already authenticates and locks the target
 -- and checks the supplied version. Extend that single read/write projection.
 d:=pg_get_functiondef('public.platform_root_native_booking_settings(text,text,text,jsonb)'::regprocedure);
 d:=platform_private.booking_roster_replace_once(d,
  $old$max_days:=(p_input->>'maxAdvanceDays')::int;$old$,
  $new$max_days:=(p_input->>'maxAdvanceDays')::int;
  IF (p_input ? 'allowMemberBookingEdit' AND jsonb_typeof(p_input->'allowMemberBookingEdit') IS DISTINCT FROM 'boolean')
  OR (p_input ? 'bookingReceiptReviewEnabled' AND jsonb_typeof(p_input->'bookingReceiptReviewEnabled') IS DISTINCT FROM 'boolean')
  THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;$new$);
 d:=platform_private.booking_roster_replace_once(d,
  $old$append_frontdesk_copy_link=CASE WHEN $13 ? 'appendFrontdeskCopyLink'$old$,
  $new$allow_member_booking_edit=coalesce(($13->>'allowMemberBookingEdit')::boolean,b.allow_member_booking_edit),
    booking_receipt_review_enabled=coalesce(($13->>'bookingReceiptReviewEnabled')::boolean,b.booking_receipt_review_enabled),
    append_frontdesk_copy_link=CASE WHEN $13 ? 'appendFrontdeskCopyLink'$new$);
 d:=platform_private.booking_roster_replace_once(d,
  $old$'appendFrontdeskCopyLink',b.append_frontdesk_copy_link,$old$,
  $new$'allowMemberBookingEdit',b.allow_member_booking_edit,'bookingReceiptReviewEnabled',b.booking_receipt_review_enabled,
     'appendFrontdeskCopyLink',b.append_frontdesk_copy_link,$new$);
 EXECUTE d;
END;
$block$;
ALTER FUNCTION public.platform_provision_business(uuid) RENAME TO platform_provision_before_member_booking_options;
REVOKE ALL ON FUNCTION public.platform_provision_before_member_booking_options(uuid) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.platform_provision_business(p_tenant_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE s text;
BEGIN
 PERFORM public.platform_provision_before_member_booking_options(p_tenant_id);
 SELECT runtime_schema INTO STRICT s FROM platform_private.tenants WHERE id=p_tenant_id;
 PERFORM platform_private.install_member_booking_options(s);
END;
$fn$;
REVOKE ALL ON FUNCTION public.platform_provision_business(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_provision_business(uuid) TO service_role;
NOTIFY pgrst,'reload schema';

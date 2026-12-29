-- The schema-local tier writer already enforces template, threshold and
-- privilege invariants for ordinary managers. Root uses it only after
-- validating the current actor/merchant and every optimistic row version.
CREATE FUNCTION public.platform_root_merchant_membership_tiers(
 p_actor text,p_slug text,p_issued_at timestamptz,p_settings jsonb DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE t platform_private.tenants; item jsonb; result jsonb; actual timestamptz;
 tier text; v_expected timestamptz;
BEGIN
 t:=platform_private.require_root_merchant_settings_target(p_actor,p_slug,p_issued_at);
 IF t.features->'membership' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;
 IF t.entitlements->'membershipTierEnabled'='false'::jsonb THEN RAISE EXCEPTION 'MEMBERSHIP_TIER_DISABLED'; END IF;
 IF p_settings IS NOT NULL THEN
  IF jsonb_typeof(p_settings) IS DISTINCT FROM 'array' OR jsonb_array_length(p_settings)<>4
  THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
  -- Native writers and root edits share this table; no lost update across surfaces.
  EXECUTE format('lock table %I.membership_tier_settings in share row exclusive mode',t.runtime_schema);
  FOR item IN SELECT value FROM jsonb_array_elements(p_settings) LOOP
   tier:=item->>'tierKey';
   IF jsonb_typeof(item) IS DISTINCT FROM 'object'
    OR item-ARRAY['tierKey','styleKey','requiredServiceMinutes','expectedUpdatedAt','usableTicketsPerBooking',
       'minOnlineBookingDays','maxOnlineBookingDays','activityBonusPercent','activityBonusPoints','showMonthlyPrivileges']<>'{}'::jsonb
    OR tier IS NULL OR tier NOT IN ('general','silver','gold','platinum')
    OR jsonb_typeof(item->'styleKey') IS DISTINCT FROM 'string'
    OR item->>'styleKey' NOT IN ('forest','midnight','ocean','sunset','lavender','rose','gold','platinum','mint','cherry')
    OR jsonb_typeof(item->'requiredServiceMinutes') IS DISTINCT FROM 'number'
    OR (item->>'requiredServiceMinutes')!~'^(0|[1-9][0-9]{0,7})$'
    OR jsonb_typeof(item->'expectedUpdatedAt') IS DISTINCT FROM 'string'
   THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
   v_expected:=(item->>'expectedUpdatedAt')::timestamptz;
   EXECUTE format('select updated_at from %I.membership_tier_settings where tier_key=$1',t.runtime_schema)
    INTO actual USING tier;
   IF actual IS NULL OR actual IS DISTINCT FROM v_expected THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
  END LOOP;
  -- Only this fixed, previously installed settings function is callable.
  EXECUTE format('select %I.save_tier_settings_with_privileges($1,$2)',t.runtime_schema) USING p_actor,p_settings;
  INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
   VALUES(p_actor,t.id,'ROOT_MERCHANT_MEMBERSHIP_TIERS_UPDATED',jsonb_build_object('count',4));
 END IF;
 EXECUTE format($sql$
  SELECT coalesce(jsonb_agg(jsonb_build_object('tierKey',tier_key,'tierLabel',tier_label,'styleKey',style_key,
     'requiredServiceMinutes',required_service_minutes,'expectedUpdatedAt',updated_at,
     'usableTicketsPerBooking',usable_tickets_per_booking,'minOnlineBookingDays',min_online_booking_days,
     'maxOnlineBookingDays',max_online_booking_days,'activityBonusPercent',activity_bonus_percent,
     'activityBonusPoints',activity_bonus_points,'showMonthlyPrivileges',show_monthly_privileges)
    ORDER BY array_position(ARRAY['general','silver','gold','platinum'],tier_key)),'[]')
  FROM %I.membership_tier_settings WHERE tier_key IN ('general','silver','gold','platinum')
 $sql$,t.runtime_schema) INTO result;
 RETURN jsonb_build_object('business',t.slug,'tiers',result);
END $fn$;
REVOKE ALL ON FUNCTION public.platform_root_merchant_membership_tiers(text,text,timestamptz,jsonb)
 FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_root_merchant_membership_tiers(text,text,timestamptz,jsonb)
 TO service_role;
NOTIFY pgrst,'reload schema';

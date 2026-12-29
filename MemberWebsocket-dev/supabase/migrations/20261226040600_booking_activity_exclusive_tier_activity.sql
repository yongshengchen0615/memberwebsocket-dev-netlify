-- #505: the existing tier activity extra-point card selection must use
-- the same actual normal recipient's technician as the canonical settlement.
-- The settlement's correction_context is frozen after INSERT, so do not
-- read it inside the AFTER INSERT trigger. The existing booking/settings
-- locks keep the normal recipient helper authoritative throughout completion.
CREATE FUNCTION platform_private.install_booking_activity_exclusive_tier_activity(p_schema text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE d text; anchor text;
BEGIN
 IF p_schema IS NULL OR p_schema !~ '^business_[0-9a-f]{32}$' OR NOT EXISTS(
  SELECT 1 FROM platform_private.tenants t WHERE t.runtime_schema=p_schema
   AND p_schema=('business_'||replace(t.id::text,'-','')))
 THEN RAISE EXCEPTION 'INVALID_BOOKING_COMPANION'; END IF;
 IF to_regprocedure(format('%I.award_booking_tier_activity_bonus()',p_schema)) IS NULL THEN
  RETURN;
 END IF;
 d:=pg_get_functiondef(format('%I.award_booking_tier_activity_bonus()',p_schema)::regprocedure);
 IF strpos(d,'booking_activity_exclusive_normal_primary')=0 THEN
  anchor:=format('bp.technician_id=(SELECT primary_technician_id FROM %I.booking_settings WHERE id=1)',p_schema);
  d:=platform_private.friend_booking_bonus_replace_once(d,anchor,
   format('bp.technician_id=platform_private.booking_activity_exclusive_normal_primary(%L,new.booking_id)',p_schema));
  EXECUTE d;
 END IF;
END;
$fn$;
REVOKE ALL ON FUNCTION platform_private.install_booking_activity_exclusive_tier_activity(text)
 FROM PUBLIC,anon,authenticated,service_role;
DO $install$
DECLARE s text;
BEGIN
 FOR s IN SELECT runtime_schema FROM platform_private.tenants WHERE runtime_schema IS NOT NULL ORDER BY runtime_schema LOOP
  PERFORM platform_private.install_booking_activity_exclusive_tier_activity(s);
 END LOOP;
END;
$install$;
ALTER FUNCTION public.platform_provision_business(uuid) RENAME TO platform_provision_before_exclusive_tier_activity;
REVOKE ALL ON FUNCTION public.platform_provision_before_exclusive_tier_activity(uuid)
 FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.platform_provision_business(p_tenant_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE s text;
BEGIN
 PERFORM public.platform_provision_before_exclusive_tier_activity(p_tenant_id);
 SELECT runtime_schema INTO STRICT s FROM platform_private.tenants WHERE id=p_tenant_id;
 PERFORM platform_private.install_booking_activity_exclusive_tier_activity(s);
END;
$fn$;
REVOKE ALL ON FUNCTION public.platform_provision_business(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_provision_business(uuid) TO service_role;
NOTIFY pgrst,'reload schema';

-- #505 direct root merchant settings preserve the former active-booking
-- boundary. Reuse the native workbench's verified ordered-list writer,
-- with the same lock, root authority, tenant, and expected revision.
CREATE FUNCTION public.platform_root_merchant_booking_activity_exclusive_resources(
 p_actor text,p_slug text,p_issued_at timestamptz,p_expected_updated_at timestamptz,
 p_max_party integer,p_input jsonb
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE t platform_private.tenants;
BEGIN
 IF jsonb_typeof(p_input) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 IF NOT (p_input ? 'primaryTechnicianIds')
  OR jsonb_typeof(p_input->'primaryTechnicianIds') IS DISTINCT FROM 'array'
  OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_input) k(key) WHERE k.key<>'primaryTechnicianIds')
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 -- The legacy direct route must not acquire the native preconfiguration
 -- authority: booking must already be active. The original lock order is
 -- retained, and the same transaction reuses the existing private writer.
 PERFORM platform_private.booking_price_authority_lock();
 t:=platform_private.require_root_merchant_settings_target(p_actor,p_slug,p_issued_at);
 IF t.features->'booking' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;
 RETURN platform_private.save_root_booking_activity_exclusive_resources(p_actor,p_slug,p_issued_at,p_expected_updated_at,p_max_party,p_input);
END;
$fn$;
REVOKE ALL ON FUNCTION public.platform_root_merchant_booking_activity_exclusive_resources(text,text,timestamptz,timestamptz,integer,jsonb)
 FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_root_merchant_booking_activity_exclusive_resources(text,text,timestamptz,timestamptz,integer,jsonb)
 TO service_role;
NOTIFY pgrst,'reload schema';

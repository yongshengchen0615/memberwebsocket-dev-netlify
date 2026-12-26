-- #505 The older dedicated root editor has a verified platform actor rather
-- than a workbench session. Use exactly the native writer's authority, locks,
-- ordered-list validation, version check and audit. Keep the old scalar RPC.
CREATE FUNCTION public.platform_root_merchant_booking_designations_save(
 p_actor text,p_slug text,p_issued_at timestamptz,p_expected_updated_at timestamptz,
 p_max_party integer,p_primary_ids jsonb
) RETURNS jsonb LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$
 SELECT platform_private.save_root_booking_activity_exclusive_resources(
  p_actor,p_slug,p_issued_at,p_expected_updated_at,p_max_party,
  jsonb_build_object('primaryTechnicianIds',p_primary_ids))
$fn$;
REVOKE ALL ON FUNCTION public.platform_root_merchant_booking_designations_save(text,text,timestamptz,timestamptz,integer,jsonb)
 FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_root_merchant_booking_designations_save(text,text,timestamptz,timestamptz,integer,jsonb)
 TO service_role;
NOTIFY pgrst,'reload schema';

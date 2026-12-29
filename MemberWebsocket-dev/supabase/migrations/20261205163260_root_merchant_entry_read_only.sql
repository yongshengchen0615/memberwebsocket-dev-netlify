-- The platform owner may inspect one merchant's configuration summary without
-- becoming a merchant administrator, operator, or notification recipient.
CREATE FUNCTION public.platform_root_merchant_entry(
 p_actor text,p_slug text,p_issued_at timestamptz,p_surface text
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE t platform_private.tenants; f jsonb;
BEGIN
 IF public.platform_is_root_super_admin(p_actor) IS DISTINCT FROM true
 THEN RAISE EXCEPTION 'PLATFORM_ADMIN_REQUIRED'; END IF;
 IF p_slug IS NULL OR char_length(p_slug) NOT BETWEEN 3 AND 40 OR
    p_slug !~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*$' OR
    p_surface IS NULL OR p_surface NOT IN ('admin','frontdesk') OR p_issued_at IS NULL
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 SELECT * INTO t FROM platform_private.tenants WHERE slug=p_slug;
 IF NOT FOUND OR t.status IS DISTINCT FROM 'active'
   OR (t.expires_at IS NOT NULL AND t.expires_at<=statement_timestamp())
   OR (t.access_revoked_before IS NOT NULL AND p_issued_at<=t.access_revoked_before)
   OR t.runtime_schema IS DISTINCT FROM ('business_'||replace(t.id::text,'-',''))
   OR to_regnamespace(t.runtime_schema) IS NULL
 THEN RAISE EXCEPTION 'BUSINESS_FORBIDDEN'; END IF;
 IF p_surface='frontdesk' AND (
   t.features->'booking' IS DISTINCT FROM 'true'::jsonb OR
   t.features->'frontdesk' IS DISTINCT FROM 'true'::jsonb)
 THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;
 SELECT coalesce(jsonb_object_agg(k,t.features->k),'{}'::jsonb) INTO f
 FROM unnest(ARRAY['membership','points','events','calendar','booking','technician','frontdesk']) AS keys(k)
 WHERE t.features->k='true'::jsonb;
 RETURN jsonb_build_object('business',t.slug,'name',t.name,'surface',p_surface,
  'features',f,'expiresAt',t.expires_at,'readOnly',true,
  'frontdeskEnabled',CASE WHEN p_surface='frontdesk' THEN
    coalesce(t.module_line#>'{booking,frontdesk,enabled}','false'::jsonb)='true'::jsonb END);
END $fn$;
REVOKE ALL ON FUNCTION public.platform_root_merchant_entry(text,text,timestamptz,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_root_merchant_entry(text,text,timestamptz,text) TO service_role;
NOTIFY pgrst,'reload schema';

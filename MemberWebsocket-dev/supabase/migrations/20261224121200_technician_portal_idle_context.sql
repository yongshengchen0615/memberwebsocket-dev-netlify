-- Preserve the existing technician route verification; append only the
-- configured timeout for the same server-resolved merchant.
ALTER FUNCTION public.platform_technician_public(text) RENAME TO platform_technician_public_before_portal_idle;
REVOKE ALL ON FUNCTION public.platform_technician_public_before_portal_idle(text) FROM PUBLIC,anon,authenticated;
CREATE FUNCTION public.platform_technician_public(p_slug text)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $fn$
DECLARE route jsonb; policy jsonb;
BEGIN
 route:=public.platform_technician_public_before_portal_idle(p_slug);
 policy:=public.platform_portal_idle_policy((route->>'tenantId')::uuid)->'policy';
 RETURN route||jsonb_build_object('portalIdleMinutes',policy->'technician');
END $fn$;
REVOKE ALL ON FUNCTION public.platform_technician_public(text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_technician_public(text) TO service_role;
NOTIFY pgrst,'reload schema';

-- Keep the verified source context/notification routing intact; append the
-- policy only for its resolved merchant. Cross-store scopes are checked separately.
ALTER FUNCTION public.platform_frontdesk_context(text) RENAME TO platform_frontdesk_context_before_portal_idle;
REVOKE ALL ON FUNCTION public.platform_frontdesk_context_before_portal_idle(text) FROM PUBLIC,anon,authenticated;
CREATE FUNCTION public.platform_frontdesk_context(p_slug text)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $fn$
DECLARE route jsonb; policy jsonb;
BEGIN
 route:=public.platform_frontdesk_context_before_portal_idle(p_slug);
 policy:=public.platform_portal_idle_policy((route->>'id')::uuid)->'policy';
 RETURN route||jsonb_build_object('portalIdleMinutes',policy->'frontdesk');
END $fn$;
REVOKE ALL ON FUNCTION public.platform_frontdesk_context(text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_frontdesk_context(text) TO service_role;
NOTIFY pgrst,'reload schema';

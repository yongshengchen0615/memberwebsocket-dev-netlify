-- The original routing/qualification lookups remain authoritative. Add the
-- idle policy only from the merchant returned by those existing lookups.
ALTER FUNCTION public.platform_business_context(text,text) RENAME TO platform_business_context_before_portal_idle;
ALTER FUNCTION public.platform_business_context_v2(text,text) RENAME TO platform_business_context_v2_before_portal_idle;
CREATE FUNCTION public.platform_business_context(p_actor text DEFAULT NULL,p_slug text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $fn$
DECLARE route jsonb; policy jsonb;
BEGIN
 route:=public.platform_business_context_before_portal_idle(p_actor,p_slug);
 IF route IS NULL OR route='null'::jsonb THEN RETURN NULL; END IF;
 policy:=public.platform_portal_idle_policy((route->>'id')::uuid)->'policy';
 RETURN route||jsonb_build_object('portal_idle_policy',jsonb_build_object('member',policy->'member','admin',policy->'admin'));
END $fn$;
CREATE FUNCTION public.platform_business_context_v2(p_actor text DEFAULT NULL,p_slug text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $fn$
DECLARE route jsonb; policy jsonb;
BEGIN
 route:=public.platform_business_context_v2_before_portal_idle(p_actor,p_slug);
 IF route IS NULL OR route='null'::jsonb THEN RETURN NULL; END IF;
 policy:=public.platform_portal_idle_policy((route->>'id')::uuid)->'policy';
 RETURN route||jsonb_build_object('portal_idle_policy',jsonb_build_object('member',policy->'member','admin',policy->'admin'));
END $fn$;
REVOKE ALL ON FUNCTION public.platform_business_context(text,text),public.platform_business_context_v2(text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_business_context(text,text),public.platform_business_context_v2(text,text) TO service_role;
NOTIFY pgrst,'reload schema';

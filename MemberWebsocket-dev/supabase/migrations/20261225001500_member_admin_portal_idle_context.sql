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
-- A deprecated singleton owner can omit the slug, but its authoritative
-- application lookup must carry the same policy as an explicit merchant.
-- Keep the old permission/qualification/revocation and ambiguity checks.
ALTER FUNCTION public.platform_my_application(text) RENAME TO platform_my_application_before_portal_idle;
ALTER FUNCTION public.platform_my_merchant_context(text,text,timestamptz) RENAME TO platform_my_merchant_context_before_portal_idle;
CREATE FUNCTION platform_private.application_with_admin_idle(p_application jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $fn$
DECLARE policy jsonb;
BEGIN
 IF p_application->'tenant' IS NULL OR p_application->'tenant'='null'::jsonb THEN RETURN p_application; END IF;
 policy:=public.platform_portal_idle_policy((p_application#>>'{tenant,id}')::uuid)->'policy';
 RETURN jsonb_set(p_application,'{tenant,portal_idle_policy}',jsonb_build_object('admin',policy->'admin'));
END $fn$;
REVOKE ALL ON FUNCTION platform_private.application_with_admin_idle(jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION platform_private.application_with_admin_idle(jsonb) TO service_role;
CREATE FUNCTION public.platform_my_application(p_actor text)
RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path='' AS $fn$
 SELECT platform_private.application_with_admin_idle(public.platform_my_application_before_portal_idle(p_actor))
$fn$;
CREATE FUNCTION public.platform_my_merchant_context(p_actor text,p_slug text,p_issued_at timestamptz)
RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path='' AS $fn$
 SELECT platform_private.application_with_admin_idle(public.platform_my_merchant_context_before_portal_idle(p_actor,p_slug,p_issued_at))
$fn$;
REVOKE ALL ON FUNCTION public.platform_my_application(text),public.platform_my_merchant_context(text,text,timestamptz) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_my_application(text),public.platform_my_merchant_context(text,text,timestamptz) TO service_role;
NOTIFY pgrst,'reload schema';

-- Native workbench preflight. The Edge caller has already verified the
-- dedicated platform audience. Selecting a URL or a surface grants nothing.
-- This performs no tenant provisioning and never creates a tenant admin row.
CREATE FUNCTION public.platform_root_merchant_workbench_access(
 p_actor text,p_slug text,p_issued_at timestamptz,p_surface text
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE entry jsonb; t platform_private.tenants;
BEGIN
 IF p_issued_at IS NULL OR NOT isfinite(p_issued_at)
    OR p_issued_at>statement_timestamp()+interval '60 seconds'
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 entry:=public.platform_root_merchant_entry(p_actor,p_slug,p_issued_at,p_surface);
 SELECT * INTO STRICT t FROM platform_private.tenants WHERE slug=p_slug;
 RETURN (entry-'readOnly')||jsonb_build_object('tenantId',t.id);
END $fn$;
REVOKE ALL ON FUNCTION public.platform_root_merchant_workbench_access(text,text,timestamptz,text)
 FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_root_merchant_workbench_access(text,text,timestamptz,text)
 TO service_role;

-- To be used *inside* native configuration writers, not as a blanket role
-- or as a capability to bypass the selected operation's existing guards.
-- The profile match is against the server-bound transaction, never a form.
CREATE FUNCTION platform_private.lock_root_native_workbench_target(
 p_actor text,p_slug text,p_issued_at timestamptz,p_tenant_id uuid,p_profile text
) RETURNS platform_private.tenants LANGUAGE plpgsql VOLATILE SET search_path='' AS $fn$
DECLARE t platform_private.tenants;
BEGIN
 IF p_tenant_id IS NULL OR p_profile IS NULL
    OR p_issued_at IS NULL OR NOT isfinite(p_issued_at)
    OR p_issued_at>clock_timestamp()+interval '60 seconds'
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 t:=platform_private.require_root_merchant_settings_target(p_actor,p_slug,p_issued_at);
 IF t.id IS DISTINCT FROM p_tenant_id OR t.runtime_schema IS DISTINCT FROM p_profile
 THEN RAISE EXCEPTION 'BUSINESS_FORBIDDEN'; END IF;
 RETURN t;
END $fn$;
REVOKE ALL ON FUNCTION platform_private.lock_root_native_workbench_target(text,text,timestamptz,uuid,text)
 FROM PUBLIC,anon,authenticated,service_role;
NOTIFY pgrst,'reload schema';

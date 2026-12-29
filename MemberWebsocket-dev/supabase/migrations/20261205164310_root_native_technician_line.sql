-- The native admin surface can configure its selected merchant's technician
-- entry without posing as the merchant or receiving the stored credential.
CREATE FUNCTION public.platform_root_native_technician_line(
 p_slug text,p_session_hash text,p_action text,p_input jsonb
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE a jsonb; t platform_private.tenants; cfg jsonb; configured boolean;
BEGIN
 IF p_action IS NULL OR p_action NOT IN ('get','settings.save') OR
    jsonb_typeof(p_input) IS DISTINCT FROM 'object' OR
    p_input-ARRAY['expectedVersion','settings','botUserId','envelope']<>'{}'::jsonb
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 a:=public.platform_root_merchant_workbench_session(p_slug,'admin',p_session_hash);
 SELECT * INTO STRICT t FROM platform_private.tenants WHERE id=(a->>'tenantId')::uuid;
 IF p_action='settings.save' THEN
  a:=platform_private.lock_root_native_workbench_session_target(p_slug,'admin',p_session_hash,t.id,t.runtime_schema);
  SELECT * INTO STRICT t FROM platform_private.tenants WHERE id=t.id;
 END IF;
 IF t.features->'booking' IS DISTINCT FROM 'true'::jsonb OR t.features->'technician'='false'::jsonb
  OR t.runtime_schema IS DISTINCT FROM ('business_'||replace(t.id::text,'-',''))
 THEN RAISE EXCEPTION 'TECHNICIAN_UNAVAILABLE'; END IF;
 IF p_action='settings.save' THEN
  PERFORM 1 FROM platform_private.technician_routes WHERE tenant_id=t.id FOR UPDATE;
  IF (a->>'sessionExpiresAt')::timestamptz<=clock_timestamp() THEN RAISE EXCEPTION 'WORKBENCH_SESSION_INVALID'; END IF;
  PERFORM platform_private.root_technician_line_apply(t,a->>'actor',p_input);
 END IF;
 SELECT r.config,r.envelope IS NOT NULL INTO cfg,configured FROM platform_private.technician_routes r WHERE r.tenant_id=t.id;
 RETURN jsonb_build_object('business',t.slug,'version',coalesce((cfg->>'revision')::int,1),'canEditSettings',true,
  'technician',jsonb_build_object('enabled',coalesce(cfg->'enabled'='true'::jsonb,false),
   'liffId',cfg->>'liffId','loginChannelId',cfg->>'loginChannelId','messagingChannelId',cfg->>'messagingChannelId',
   'oaId',cfg->>'oaId','hasChannelAccessToken',coalesce(configured,false)));
END $fn$;
REVOKE ALL ON FUNCTION public.platform_root_native_technician_line(text,text,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_root_native_technician_line(text,text,text,jsonb) TO service_role;
NOTIFY pgrst,'reload schema';

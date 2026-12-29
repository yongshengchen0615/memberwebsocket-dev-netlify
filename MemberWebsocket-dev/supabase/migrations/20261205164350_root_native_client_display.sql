-- Supply only the original display editor's read/write contract. No merchant
-- LINE token, member projection or alternate permission is manufactured.
CREATE FUNCTION public.platform_root_native_client_display(p_slug text,p_session_hash text,p_action text,p_input jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE a jsonb; t platform_private.tenants; nonce uuid; projected jsonb;
BEGIN
 IF p_action IS NULL OR p_action NOT IN ('get','save') OR jsonb_typeof(p_input) IS DISTINCT FROM 'object'
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 a:=public.platform_root_merchant_workbench_session(p_slug,'admin',p_session_hash);
 SELECT * INTO STRICT t FROM platform_private.tenants WHERE id=(a->>'tenantId')::uuid;
 IF p_action='save' THEN
  IF coalesce(p_input->>'requestId','') !~ '^[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}$'
   OR jsonb_typeof(p_input->'expectedVersion') IS DISTINCT FROM 'number'
   OR coalesce(p_input->>'expectedVersion','') !~ '^[1-9][0-9]{0,8}$'
   OR p_input-ARRAY['requestId','expectedVersion','title','hash','versionVisibility']<>'{}'::jsonb
  THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
  -- Match the root settings writer's price -> tenant -> request order.
  PERFORM platform_private.booking_price_authority_lock();
  a:=platform_private.lock_root_native_workbench_session_target(p_slug,'admin',p_session_hash,t.id,t.runtime_schema);
  nonce:=(p_input->>'requestId')::uuid;
  PERFORM pg_advisory_xact_lock(hashtextextended(nonce::text,0));
  IF (a->>'sessionExpiresAt')::timestamptz<=clock_timestamp() THEN RAISE EXCEPTION 'WORKBENCH_SESSION_INVALID'; END IF;
  PERFORM public.platform_root_merchant_settings_title(a->>'actor',p_slug,(a->>'issuedAt')::timestamptz,
   (p_input->>'expectedVersion')::int,nonce,p_input->>'hash',p_input->>'title',nullif(p_input->'versionVisibility','null'::jsonb));
  SELECT * INTO STRICT t FROM platform_private.tenants WHERE id=t.id;
 END IF;
 projected:=jsonb_build_object('slug',t.slug,'name',t.name,'status',t.status,'expired',false,
  'features',t.features,'version',t.version,'siteTitle',t.site_title,'clientVersionVisibility',t.client_version_visibility);
 RETURN jsonb_build_object('authorization','platform-root','tenant',projected)||
  CASE WHEN p_action='get' THEN jsonb_build_object('permissions',jsonb_build_object('clientPageTitle',true)) ELSE '{}'::jsonb END;
END $fn$;
REVOKE ALL ON FUNCTION public.platform_root_native_client_display(text,text,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_root_native_client_display(text,text,text,jsonb) TO service_role;
NOTIFY pgrst,'reload schema';

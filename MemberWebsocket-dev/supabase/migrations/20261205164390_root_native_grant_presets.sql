-- Expose only text presets to the native workbench, not the member directory
-- or any operation that sends a grant, award, or LINE message.
CREATE FUNCTION public.platform_root_native_grant_presets(p_slug text,p_session_hash text,p_input jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE a jsonb; t platform_private.tenants; saved jsonb; rows jsonb; result jsonb; nonce uuid;
BEGIN
 IF jsonb_typeof(p_input) IS DISTINCT FROM 'object'
   OR p_input-ARRAY['id','expectedUpdatedAt','requestId','hash','preset']<>'{}'::jsonb
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 a:=public.platform_root_merchant_workbench_session(p_slug,'admin',p_session_hash);
 SELECT * INTO STRICT t FROM platform_private.tenants WHERE id=(a->>'tenantId')::uuid;
 a:=platform_private.lock_root_native_workbench_session_target(p_slug,'admin',p_session_hash,t.id,t.runtime_schema);
 IF p_input ? 'preset' THEN
  IF jsonb_typeof(p_input->'preset') IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
  nonce:=(p_input->>'requestId')::uuid;
  IF nonce IS NULL THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(nonce::text,0));
  IF (a->>'sessionExpiresAt')::timestamptz<=clock_timestamp() THEN RAISE EXCEPTION 'WORKBENCH_SESSION_INVALID'; END IF;
  saved:=public.platform_root_merchant_grant_messages(a->>'actor',p_slug,(a->>'issuedAt')::timestamptz,
   p_input->>'id',(p_input->>'expectedUpdatedAt')::timestamptz,nonce,p_input->>'hash',p_input->'preset');
 END IF;
 result:=public.platform_root_merchant_grant_messages(a->>'actor',p_slug,(a->>'issuedAt')::timestamptz);
 SELECT coalesce(jsonb_agg((x-'id')||jsonb_build_object('presetId',x->'id') ORDER BY seq),'[]'::jsonb)
 INTO rows FROM jsonb_array_elements(result->'presets') WITH ORDINALITY items(x,seq);
 RETURN jsonb_build_object('messagePresets',rows,'messagePreset',
  (SELECT item FROM jsonb_array_elements(rows) item WHERE item->>'presetId'=saved->>'id'));
END $fn$;
REVOKE ALL ON FUNCTION public.platform_root_native_grant_presets(text,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_root_native_grant_presets(text,text,jsonb) TO service_role;
NOTIFY pgrst,'reload schema';

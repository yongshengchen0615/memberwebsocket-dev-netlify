-- Recover without touching the operating roster or the availability of an
-- existing technician. Only orphaned drafts for a never-published ID cascade.
CREATE FUNCTION public.platform_root_discard_technician_profile(
 p_slug text,p_session_hash text,p_technician_id uuid,p_expected_updated_at timestamptz,p_request_id uuid
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE a jsonb; t platform_private.tenants; draft platform_private.root_technician_roster_drafts;
 prior platform_private.requests; reply jsonb; nonce_hash text;
BEGIN
 IF p_technician_id IS NULL OR p_request_id IS NULL OR p_expected_updated_at IS NULL OR NOT isfinite(p_expected_updated_at)
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 a:=public.platform_root_merchant_workbench_session(p_slug,'admin',p_session_hash);
 SELECT * INTO STRICT t FROM platform_private.tenants WHERE id=(a->>'tenantId')::uuid;
 a:=platform_private.lock_root_native_workbench_session_target(p_slug,'admin',p_session_hash,t.id,t.runtime_schema);
 SELECT * INTO STRICT t FROM platform_private.tenants WHERE id=t.id;
 IF t.features->'booking'='true'::jsonb AND t.features->'technician' IS DISTINCT FROM 'false'::jsonb
 THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));
 IF (a->>'sessionExpiresAt')::timestamptz<=clock_timestamp() THEN RAISE EXCEPTION 'WORKBENCH_SESSION_INVALID'; END IF;
 nonce_hash:=encode(sha256(convert_to(jsonb_build_array(t.id,p_technician_id,p_expected_updated_at)::text,'UTF8')),'hex');
 SELECT * INTO prior FROM platform_private.requests WHERE request_id=p_request_id;
 IF FOUND THEN
  IF prior.actor IS DISTINCT FROM (a->>'actor') OR prior.operation<>'root_discard_technician_profile' OR prior.payload_hash<>nonce_hash
  THEN RAISE EXCEPTION 'PLATFORM_REQUEST_CONFLICT'; END IF;
  RETURN prior.result;
 END IF;
 SELECT * INTO draft FROM platform_private.root_technician_roster_drafts
  WHERE tenant_id=t.id AND technician_id=p_technician_id FOR UPDATE;
 IF NOT FOUND OR draft.version IS DISTINCT FROM p_expected_updated_at THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
 IF draft.base_version IS NULL THEN
  PERFORM pg_advisory_xact_lock(hashtextextended('technician:availability:'||t.id::text||':'||p_technician_id::text,0));
  DELETE FROM platform_private.root_technician_schedule_drafts WHERE tenant_id=t.id AND technician_id=p_technician_id;
  DELETE FROM platform_private.root_technician_vacation_drafts WHERE tenant_id=t.id AND technician_id=p_technician_id;
 END IF;
 DELETE FROM platform_private.root_technician_roster_drafts WHERE tenant_id=t.id AND technician_id=p_technician_id;
 reply:=jsonb_build_object('discarded',true,'technicianId',p_technician_id);
 INSERT INTO platform_private.requests(request_id,actor,operation,payload_hash,result)
 VALUES(p_request_id,a->>'actor','root_discard_technician_profile',nonce_hash,reply);
 INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
 VALUES(a->>'actor',t.id,'ROOT_TECHNICIAN_PROFILE_DRAFT_DISCARDED',jsonb_build_object('technicianId',p_technician_id,'unpublished',draft.base_version IS NULL));
 RETURN reply;
END $fn$;
REVOKE ALL ON FUNCTION public.platform_root_discard_technician_profile(text,text,uuid,timestamptz,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_root_discard_technician_profile(text,text,uuid,timestamptz,uuid) TO service_role;
NOTIFY pgrst,'reload schema';

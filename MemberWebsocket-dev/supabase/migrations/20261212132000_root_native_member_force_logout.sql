-- End only the selected merchant's member sessions without touching membership status or admin access.
CREATE FUNCTION public.platform_root_native_member_force_logout(
 p_slug text, p_session_hash text, p_line_user_id text, p_request_id uuid
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE
 a jsonb; t platform_private.tenants; prior platform_private.requests;
 actor_id text; payload_hash text; target record; cutoff timestamptz; saved jsonb;
BEGIN
 IF p_line_user_id IS NULL OR p_line_user_id !~ '^U[0-9a-f]{32}$' OR p_request_id IS NULL
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 a:=public.platform_root_merchant_workbench_session(p_slug,'admin',p_session_hash);
 SELECT * INTO STRICT t FROM platform_private.tenants WHERE id=(a->>'tenantId')::uuid;
 a:=platform_private.lock_root_native_workbench_session_target(p_slug,'admin',p_session_hash,t.id,t.runtime_schema);
 SELECT x.* INTO STRICT t FROM platform_private.tenants x WHERE x.id=t.id;
 IF t.features->'membership' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;
 actor_id:=a->>'actor';
 PERFORM pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));
 payload_hash:=encode(sha256(convert_to(jsonb_build_array(t.id,p_line_user_id)::text,'UTF8')),'hex');
 SELECT * INTO prior FROM platform_private.requests WHERE request_id=p_request_id;
 IF (a->>'sessionExpiresAt')::timestamptz<=clock_timestamp() THEN RAISE EXCEPTION 'WORKBENCH_SESSION_INVALID'; END IF;
 IF FOUND THEN
  IF prior.actor IS DISTINCT FROM actor_id OR prior.operation IS DISTINCT FROM 'root_native_member_force_logout'
    OR prior.payload_hash IS DISTINCT FROM payload_hash THEN RAISE EXCEPTION 'PLATFORM_REQUEST_CONFLICT'; END IF;
  RETURN prior.result;
 END IF;
 EXECUTE format('SELECT id,force_logout_after,is_test_account FROM %I.members WHERE line_user_id=$1 FOR UPDATE',t.runtime_schema)
  INTO target USING p_line_user_id;
 IF (a->>'sessionExpiresAt')::timestamptz<=clock_timestamp() THEN RAISE EXCEPTION 'WORKBENCH_SESSION_INVALID'; END IF;
 IF target.id IS NULL OR target.is_test_account IS TRUE THEN RAISE EXCEPTION 'PLATFORM_MEMBER_NOT_FOUND'; END IF;
 cutoff:=greatest(clock_timestamp(),target.force_logout_after);
 EXECUTE format('UPDATE %I.members SET force_logout_after=$1,updated_at=$1 WHERE id=$2',t.runtime_schema)
  USING cutoff,target.id;
 EXECUTE format($presence$UPDATE %I.member_presence_sessions
  SET last_seen_at=$1,offline_at=$1,offline_reason='admin_force_logout',updated_at=$1
  WHERE member_id=$2 AND offline_at IS NULL AND online_at<=$1$presence$,t.runtime_schema)
  USING cutoff,target.id;
 EXECUTE format($testlogin$UPDATE %I.test_login_sessions
  SET revoked_at=$1,revoked_reason='admin_force_logout',last_used_at=$1
  WHERE member_id=$2 AND revoked_at IS NULL AND created_at<=$1$testlogin$,t.runtime_schema)
  USING cutoff,target.id;
 EXECUTE format($audit$INSERT INTO %I.audit_logs(audit_id,actor_line_user_id,actor_role,action,target_type,target_id,result,detail)
  VALUES('AUD-'||gen_random_uuid()::text,$1,'platform-root','MEMBER_FORCE_LOGOUT','member',$2,'success',
  jsonb_build_object('revokedAt',$3))$audit$,t.runtime_schema)
  USING actor_id,p_line_user_id,cutoff;
 -- Every member surface recognizes the existing global revalidation scope.
 -- Keep this within the merchant runtime; legacy schemas reject a booking scope.
 EXECUTE format($events$INSERT INTO %I.realtime_events(scope,event_type)
  VALUES('all','admin.member.force-logout')$events$,t.runtime_schema);
 INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
  VALUES(actor_id,t.id,'ROOT_NATIVE_MEMBER_FORCE_LOGOUT',jsonb_build_object('memberId',target.id,'revokedAt',cutoff));
 saved:=jsonb_build_object('revokedAt',cutoff);
 INSERT INTO platform_private.requests(request_id,actor,operation,payload_hash,result)
  VALUES(p_request_id,actor_id,'root_native_member_force_logout',payload_hash,saved);
 RETURN saved;
END $fn$;
REVOKE ALL ON FUNCTION public.platform_root_native_member_force_logout(text,text,text,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_root_native_member_force_logout(text,text,text,uuid) TO service_role;
NOTIFY pgrst,'reload schema';

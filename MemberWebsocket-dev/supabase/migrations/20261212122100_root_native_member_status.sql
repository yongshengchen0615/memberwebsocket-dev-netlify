-- Status only: no private profile edits, account removal, or credential forwarding.
CREATE FUNCTION public.platform_root_native_member_status(
 p_slug text, p_session_hash text, p_line_user_id text, p_status text,
 p_expected_updated_at timestamptz, p_request_id uuid
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE
 a jsonb; t platform_private.tenants; prior platform_private.requests;
 actor_id text; payload_hash text; saved jsonb; target record; changed_at timestamptz;
BEGIN
 IF p_line_user_id IS NULL OR p_line_user_id !~ '^U[0-9a-f]{32}$'
   OR p_status IS NULL OR p_status NOT IN ('active','disabled')
   OR p_expected_updated_at IS NULL OR NOT isfinite(p_expected_updated_at) OR p_request_id IS NULL
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 a:=public.platform_root_merchant_workbench_session(p_slug,'admin',p_session_hash);
 SELECT * INTO STRICT t FROM platform_private.tenants WHERE id=(a->>'tenantId')::uuid;
 a:=platform_private.lock_root_native_workbench_session_target(p_slug,'admin',p_session_hash,t.id,t.runtime_schema);
 SELECT x.* INTO STRICT t FROM platform_private.tenants x WHERE x.id=t.id;
 IF t.features->'membership' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;
 actor_id:=a->>'actor';
 PERFORM pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));
 payload_hash:=encode(sha256(convert_to(jsonb_build_array(t.id,p_line_user_id,p_status,p_expected_updated_at)::text,'UTF8')),'hex');
 SELECT * INTO prior FROM platform_private.requests WHERE request_id=p_request_id;
 IF (a->>'sessionExpiresAt')::timestamptz<=clock_timestamp() THEN RAISE EXCEPTION 'WORKBENCH_SESSION_INVALID'; END IF;
 IF FOUND THEN
  IF prior.actor IS DISTINCT FROM actor_id OR prior.operation IS DISTINCT FROM 'root_native_member_status'
    OR prior.payload_hash IS DISTINCT FROM payload_hash THEN RAISE EXCEPTION 'PLATFORM_REQUEST_CONFLICT'; END IF;
  RETURN prior.result;
 END IF;
 EXECUTE format('SELECT id,status,updated_at,is_test_account FROM %I.members WHERE line_user_id=$1 FOR UPDATE',t.runtime_schema)
  INTO target USING p_line_user_id;
 IF (a->>'sessionExpiresAt')::timestamptz<=clock_timestamp() THEN RAISE EXCEPTION 'WORKBENCH_SESSION_INVALID'; END IF;
 IF target.id IS NULL OR target.is_test_account IS TRUE THEN RAISE EXCEPTION 'PLATFORM_MEMBER_NOT_FOUND'; END IF;
 IF target.updated_at IS DISTINCT FROM p_expected_updated_at THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
 changed_at:=target.updated_at;
 IF target.status IS DISTINCT FROM p_status THEN
  EXECUTE format('UPDATE %I.members SET status=$1,updated_at=clock_timestamp() WHERE id=$2 RETURNING updated_at',t.runtime_schema)
   INTO changed_at USING p_status,target.id;
  EXECUTE format($audit$INSERT INTO %I.audit_logs(audit_id,actor_line_user_id,actor_role,action,target_type,target_id,result,detail)
   VALUES('AUD-'||gen_random_uuid()::text,$1,'platform-root','ADMIN_MEMBER_UPDATE','member',$2,'success',
   jsonb_build_object('status',$3,'profileFields',jsonb_build_array('status'),'isTestAccount',false,'profileUpdated',false))$audit$,t.runtime_schema)
   USING actor_id,p_line_user_id,p_status;
  EXECUTE format($events$INSERT INTO %I.realtime_events(scope,event_type)
   SELECT scope,'admin.member.update' FROM unnest(ARRAY['member','points','event','calendar','admin']) AS scopes(scope)$events$,t.runtime_schema);
  INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
   VALUES(actor_id,t.id,'ROOT_NATIVE_MEMBER_STATUS_UPDATED',jsonb_build_object('memberId',target.id,'oldStatus',target.status,'status',p_status));
 END IF;
 saved:=jsonb_build_object('status',p_status,'updatedAt',changed_at);
 INSERT INTO platform_private.requests(request_id,actor,operation,payload_hash,result)
   VALUES(p_request_id,actor_id,'root_native_member_status',payload_hash,saved);
 RETURN saved;
EXCEPTION WHEN raise_exception THEN
 IF SQLERRM='MEMBER_REMOVED' THEN RAISE EXCEPTION 'PLATFORM_MEMBER_REMOVAL_IN_PROGRESS'; END IF;
 RAISE;
END $fn$;
REVOKE ALL ON FUNCTION public.platform_root_native_member_status(text,text,text,text,timestamptz,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_root_native_member_status(text,text,text,text,timestamptz,uuid) TO service_role;
NOTIFY pgrst,'reload schema';

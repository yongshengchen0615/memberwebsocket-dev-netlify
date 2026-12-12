-- Reuse the merchant's manual points/time transaction without borrowing an admin identity.
CREATE FUNCTION public.platform_root_native_member_manual_grant(
 p_slug text,p_session_hash text,p_line_user_id text,p_request_id uuid,p_points jsonb,p_minutes integer
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE
 a jsonb; t platform_private.tenants; prior platform_private.requests;
 actor_id text; payload_hash text; target record; result jsonb; saved jsonb; count_updated integer;
 grant_request text;
BEGIN
 IF p_line_user_id IS NULL OR p_line_user_id !~ '^U[0-9a-f]{32}$' OR p_request_id IS NULL
   OR (p_minutes IS NULL AND p_points IS NULL)
   OR (p_minutes IS NOT NULL AND p_minutes NOT BETWEEN 1 AND 1440)
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 IF p_points IS NOT NULL THEN
  IF jsonb_typeof(p_points)<>'array' THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
  IF jsonb_array_length(p_points) NOT BETWEEN 1 AND 20 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 END IF;
 a:=public.platform_root_merchant_workbench_session(p_slug,'admin',p_session_hash);
 SELECT * INTO STRICT t FROM platform_private.tenants WHERE id=(a->>'tenantId')::uuid;
 a:=platform_private.lock_root_native_workbench_session_target(p_slug,'admin',p_session_hash,t.id,t.runtime_schema);
 SELECT x.* INTO STRICT t FROM platform_private.tenants x WHERE x.id=t.id;
 IF t.features->'membership' IS DISTINCT FROM 'true'::jsonb
   OR (p_points IS NOT NULL AND t.features->'points' IS DISTINCT FROM 'true'::jsonb)
 THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;
 actor_id:=a->>'actor';
 grant_request:='platform-root:'||p_request_id::text;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));
 payload_hash:=encode(sha256(convert_to(jsonb_build_array(t.id,p_line_user_id,p_points,p_minutes)::text,'UTF8')),'hex');
 SELECT * INTO prior FROM platform_private.requests WHERE request_id=p_request_id;
 IF (a->>'sessionExpiresAt')::timestamptz<=clock_timestamp() THEN RAISE EXCEPTION 'WORKBENCH_SESSION_INVALID'; END IF;
 IF FOUND THEN
  IF prior.actor IS DISTINCT FROM actor_id OR prior.operation IS DISTINCT FROM 'root_native_member_manual_grant'
   OR prior.payload_hash IS DISTINCT FROM payload_hash THEN RAISE EXCEPTION 'PLATFORM_REQUEST_CONFLICT'; END IF;
  RETURN prior.result;
 END IF;
 EXECUTE format('SELECT id,status,is_test_account FROM %I.members WHERE line_user_id=$1 FOR UPDATE',t.runtime_schema)
  INTO target USING p_line_user_id;
 IF (a->>'sessionExpiresAt')::timestamptz<=clock_timestamp() THEN RAISE EXCEPTION 'WORKBENCH_SESSION_INVALID'; END IF;
 IF target.id IS NULL OR target.is_test_account IS TRUE THEN RAISE EXCEPTION 'PLATFORM_MEMBER_NOT_FOUND'; END IF;
 IF target.status IS DISTINCT FROM 'active' THEN RAISE EXCEPTION 'PLATFORM_MEMBER_GRANT_INACTIVE'; END IF;
 EXECUTE format('SELECT %I.grant_member_benefits_with_event_bonus($1,$2,$3,$4,$5,$6)',t.runtime_schema)
  INTO result USING actor_id,p_line_user_id,grant_request,p_points,p_minutes,'';
 -- Check the award actually calculated by the existing transaction, including
 -- its business date and tier rules. An exception rolls back points, tickets,
 -- service time and audit together. No calendar data crosses the RPC boundary.
 IF p_points IS NOT NULL AND t.features->'calendar' IS DISTINCT FROM 'true'::jsonb
   AND (result->>'bonusTotalPerCard')::integer IS DISTINCT FROM 0
 THEN RAISE EXCEPTION 'PLATFORM_CALENDAR_GRANT_REQUIRED'; END IF;
 IF result->'applied' IS DISTINCT FROM 'true'::jsonb
   OR coalesce((result->>'pointGrantCount')::integer,0)<>coalesce(jsonb_array_length(p_points),0)
   OR (result->'serviceGrantApplied' IS NOT DISTINCT FROM 'true'::jsonb)<>(p_minutes IS NOT NULL)
 THEN RAISE EXCEPTION 'PLATFORM_REQUEST_CONFLICT'; END IF;
 -- Keep the existing per-operation details but mark the authenticated actor's actual role.
 EXECUTE format($audit$UPDATE %I.audit_logs SET actor_role='platform-root'
  WHERE actor_line_user_id=$1 AND action='admin.member-grants.add' AND target_id=$2 AND detail->>'requestId'=$3$audit$,t.runtime_schema)
  USING actor_id,p_line_user_id,grant_request;
 GET DIAGNOSTICS count_updated=ROW_COUNT;
 IF count_updated<>1 THEN RAISE EXCEPTION 'PLATFORM_REQUEST_CONFLICT'; END IF;
 EXECUTE format('INSERT INTO %I.realtime_events(scope,event_type) VALUES(''all'',''admin.member-grants.add'')',t.runtime_schema);
 INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
  VALUES(actor_id,t.id,'ROOT_NATIVE_MEMBER_MANUAL_GRANT',jsonb_build_object('memberId',target.id,'requestId',p_request_id));
 saved:=jsonb_build_object('applied',true);
 INSERT INTO platform_private.requests(request_id,actor,operation,payload_hash,result)
  VALUES(p_request_id,actor_id,'root_native_member_manual_grant',payload_hash,saved);
 RETURN saved;
END $fn$;
REVOKE ALL ON FUNCTION public.platform_root_native_member_manual_grant(text,text,text,uuid,jsonb,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_root_native_member_manual_grant(text,text,text,uuid,jsonb,integer) TO service_role;
NOTIFY pgrst,'reload schema';

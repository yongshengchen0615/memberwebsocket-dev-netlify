-- Reuse the merchant's staged member-card cleanup without assigning tenant
-- administrator rights to the platform actor. The internal functions are not
-- callable by API roles; only the separately authorized platform wrapper uses them.
CREATE FUNCTION platform_private.install_root_native_member_removal(p_schema text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $install$
DECLARE
 phase record;
 source_name text;
 internal_name text;
 definition text;
 old_guard constant text := $guard$if not exists(select 1 from admins where line_user_id=p_actor and role='admin' and status='active') then raise exception 'ADMIN_REQUIRED'; end if;$guard$;
 old_audit constant text := $audit$p_actor,'admin','MEMBER_REMOVAL_COMPLETE'$audit$;
BEGIN
 IF p_schema IS NULL OR p_schema !~ '^business_[0-9a-f]{32}$' THEN
   RAISE EXCEPTION 'ROOT_MEMBER_REMOVAL_INVALID_SCHEMA';
 END IF;
 FOR phase IN SELECT * FROM (VALUES
   ('begin_member_removal','text,text,text'),
   ('member_removal_storage_paths','text,uuid'),
   ('finish_member_removal','text,uuid')
 ) f(name,args) LOOP
   source_name:=format('%I.%I',p_schema,phase.name);
   internal_name:=format('%I.%I',p_schema,'root_internal_'||phase.name);
   SELECT pg_get_functiondef(to_regprocedure(source_name||'('||phase.args||')'))
     INTO definition;
   IF definition IS NULL OR strpos(definition,'CREATE OR REPLACE FUNCTION '||source_name||'(')<>1
       OR (length(definition)-length(replace(definition,old_guard,'')))<>length(old_guard) THEN
     RAISE EXCEPTION 'ROOT_MEMBER_REMOVAL_CONTRACT_CHANGED: %',phase.name;
   END IF;
   definition:=replace(definition,'CREATE OR REPLACE FUNCTION '||source_name||'(',
     'CREATE OR REPLACE FUNCTION '||internal_name||'(');
   definition:=replace(definition,old_guard,'-- Authorized by the owner-only platform wrapper.');
   IF phase.name='finish_member_removal' THEN
     IF (length(definition)-length(replace(definition,old_audit,'')))<>length(old_audit) THEN
       RAISE EXCEPTION 'ROOT_MEMBER_REMOVAL_AUDIT_CONTRACT_CHANGED';
     END IF;
     definition:=replace(definition,old_audit,$audit$p_actor,'platform-root','MEMBER_REMOVAL_COMPLETE'$audit$);
   END IF;
   EXECUTE definition;
   EXECUTE format('REVOKE ALL ON FUNCTION %s(%s) FROM PUBLIC,anon,authenticated,service_role',internal_name,phase.args);
 END LOOP;
END $install$;
REVOKE ALL ON FUNCTION platform_private.install_root_native_member_removal(text) FROM PUBLIC,anon,authenticated,service_role;

DO $existing$
DECLARE s text;
BEGIN
 FOR s IN SELECT runtime_schema FROM platform_private.tenants WHERE runtime_schema IS NOT NULL
 LOOP
   PERFORM platform_private.install_root_native_member_removal(s);
 END LOOP;
END $existing$;

ALTER FUNCTION public.platform_provision_business(uuid) RENAME TO platform_provision_business_before_root_native_removal;
REVOKE ALL ON FUNCTION public.platform_provision_business_before_root_native_removal(uuid) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.platform_provision_business(p_tenant_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $provision$
DECLARE s text;
BEGIN
 PERFORM public.platform_provision_business_before_root_native_removal(p_tenant_id);
 SELECT runtime_schema INTO STRICT s FROM platform_private.tenants WHERE id=p_tenant_id;
 PERFORM platform_private.install_root_native_member_removal(s);
END $provision$;
REVOKE ALL ON FUNCTION public.platform_provision_business(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_provision_business(uuid) TO service_role;

CREATE FUNCTION public.platform_root_native_member_removal(
 p_slug text,p_session_hash text,p_line_user_id text,p_confirm_code text,p_request_id uuid,p_phase text
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $removal$
<<removal>>
DECLARE
 a jsonb; t platform_private.tenants; prior platform_private.requests;
 actor_id text; identity_hash text; payload_hash text;
 member_row record; job record; result jsonb; current_request jsonb; started_at timestamptz;
BEGIN
 IF p_line_user_id IS NULL OR p_line_user_id !~ '^U[0-9a-f]{32}$'
    OR p_confirm_code IS NULL OR length(p_confirm_code) NOT BETWEEN 1 AND 40
    OR p_request_id IS NULL OR p_phase IS NULL OR p_phase NOT IN ('start','paths','finish')
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 a:=public.platform_root_merchant_workbench_session(p_slug,'admin',p_session_hash);
 SELECT * INTO STRICT t FROM platform_private.tenants WHERE id=(a->>'tenantId')::uuid;
 a:=platform_private.lock_root_native_workbench_session_target(p_slug,'admin',p_session_hash,t.id,t.runtime_schema);
 SELECT x.* INTO STRICT t FROM platform_private.tenants x WHERE x.id=t.id;
 IF t.features->'membership' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;
 actor_id:=a->>'actor';
 identity_hash:=encode(extensions.digest(p_line_user_id,'sha256'),'hex');
 payload_hash:=encode(sha256(convert_to(jsonb_build_array(t.id,p_line_user_id,p_confirm_code)::text,'UTF8')),'hex');
 PERFORM pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));
 -- Match the legacy lock order before touching its member or removal-job rows.
 PERFORM pg_advisory_xact_lock(hashtextextended('member-removal:'||identity_hash,0));
 SELECT * INTO prior FROM platform_private.requests WHERE request_id=p_request_id;
 IF (a->>'sessionExpiresAt')::timestamptz<=clock_timestamp() THEN RAISE EXCEPTION 'WORKBENCH_SESSION_INVALID'; END IF;
 IF FOUND THEN
   IF prior.actor IS DISTINCT FROM actor_id OR prior.operation IS DISTINCT FROM 'root_native_member_removal'
      OR prior.payload_hash IS DISTINCT FROM payload_hash THEN RAISE EXCEPTION 'PLATFORM_REQUEST_CONFLICT'; END IF;
   current_request:=prior.result;
   IF current_request->>'state'='complete' THEN
     RETURN jsonb_build_object('state','complete','alreadyApplied',true);
   END IF;
 ELSE
   IF p_phase<>'start' THEN RAISE EXCEPTION 'PLATFORM_REQUEST_CONFLICT'; END IF;
   EXECUTE format('SELECT id,member_code,is_test_account FROM %I.members WHERE line_user_id=$1 FOR UPDATE',t.runtime_schema)
     INTO member_row USING p_line_user_id;
   IF (a->>'sessionExpiresAt')::timestamptz<=clock_timestamp() THEN RAISE EXCEPTION 'WORKBENCH_SESSION_INVALID'; END IF;
   IF member_row.id IS NULL OR member_row.is_test_account IS TRUE THEN RAISE EXCEPTION 'PLATFORM_MEMBER_NOT_FOUND'; END IF;
   IF member_row.member_code IS DISTINCT FROM p_confirm_code THEN RAISE EXCEPTION 'CONFIRMATION_MISMATCH'; END IF;
   EXECUTE format('SELECT %I.root_internal_begin_member_removal($1,$2,$3)',t.runtime_schema)
     INTO result USING actor_id,p_line_user_id,p_confirm_code;
   IF result->>'state' IS DISTINCT FROM 'deleting' OR (result->>'memberId')::uuid IS DISTINCT FROM member_row.id
     THEN RAISE EXCEPTION 'PLATFORM_REQUEST_CONFLICT'; END IF;
   EXECUTE format('SELECT revoked_before FROM %I.member_removal_jobs WHERE id=$1',t.runtime_schema)
     INTO STRICT started_at USING (result->>'jobId')::uuid;
   current_request:=result||jsonb_build_object('startedAt',started_at);
   INSERT INTO platform_private.requests(request_id,actor,operation,payload_hash,result)
     VALUES(p_request_id,actor_id,'root_native_member_removal',payload_hash,current_request);
 END IF;
 -- Legacy may complete a job in the meantime, or later recycle its ID for a
 -- fresh enrollment. A stale request may never reach the new member's data.
 EXECUTE format('SELECT id,member_id,state,revoked_before FROM %I.member_removal_jobs WHERE id=$1 AND identity_hash=$2',t.runtime_schema)
   INTO job USING (current_request->>'jobId')::uuid,identity_hash;
 IF job.id IS NULL OR job.revoked_before IS DISTINCT FROM (current_request->>'startedAt')::timestamptz
 THEN RAISE EXCEPTION 'PLATFORM_REQUEST_CONFLICT'; END IF;
 IF job.state='complete' THEN
   result:=jsonb_build_object('state','complete','alreadyApplied',true);
 ELSIF job.state<>'deleting' OR job.member_id IS DISTINCT FROM (current_request->>'memberId')::uuid THEN
   RAISE EXCEPTION 'PLATFORM_REQUEST_CONFLICT';
 ELSIF p_phase='start' THEN
   RETURN jsonb_build_object('state','deleting','memberId',job.member_id);
 ELSIF p_phase='paths' THEN
   EXECUTE format('SELECT %I.root_internal_member_removal_storage_paths($1,$2)',t.runtime_schema)
     INTO result USING actor_id,job.id;
   RETURN jsonb_build_object('state','deleting','memberId',job.member_id,'paths',result);
 ELSE
   EXECUTE format('SELECT %I.root_internal_finish_member_removal($1,$2)',t.runtime_schema)
     INTO result USING actor_id,job.id;
   IF result->>'state' IS DISTINCT FROM 'complete' THEN RAISE EXCEPTION 'PLATFORM_REQUEST_CONFLICT'; END IF;
   INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
     VALUES(actor_id,t.id,'ROOT_NATIVE_MEMBER_REMOVAL',jsonb_build_object('jobId',job.id));
   result:=jsonb_build_object('state','complete','alreadyApplied',result->'alreadyApplied');
 END IF;
 UPDATE platform_private.requests SET result=removal.result WHERE request_id=p_request_id;
 RETURN result;
END $removal$;
REVOKE ALL ON FUNCTION public.platform_root_native_member_removal(text,text,text,text,uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_root_native_member_removal(text,text,text,text,uuid,text) TO service_role;
NOTIFY pgrst,'reload schema';

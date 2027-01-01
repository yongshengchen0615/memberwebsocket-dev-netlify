-- #518. A shop explicitly opts in. This is never an appointment permission.
-- Both public entry points verify and lock the administrative scope first.
create function platform_private.apply_member_join_technicians(
 t platform_private.tenants,p_actor text,p_session_expires timestamptz,p_input jsonb
) returns jsonb language plpgsql volatile set search_path='' as $fn$
declare
 item jsonb; nonce uuid; expected integer; requested uuid[]; eligible uuid[];
 cfg platform_private.member_join_technician_settings; prior platform_private.requests;
 roster jsonb; operation_name text; fingerprint text; receipt jsonb; replay boolean:=false;
begin
 if t.status is distinct from 'active' or t.expires_at<=clock_timestamp()
    or (to_jsonb(t)->>'starts_at')::timestamptz>clock_timestamp()
    or t.runtime_schema is distinct from 'business_'||replace(t.id::text,'-','')
 then raise exception 'BUSINESS_FORBIDDEN'; end if;
 if t.features->'membership' is distinct from 'true'::jsonb
    or t.features->'booking' is distinct from 'true'::jsonb
 then raise exception 'PLATFORM_FEATURE_DISABLED'; end if;
 if jsonb_typeof(p_input) is distinct from 'object' then raise exception 'INVALID_JOIN_TECHNICIANS'; end if;

 select * into cfg from platform_private.member_join_technician_settings where tenant_id=t.id for update;
 execute format($sql$
    select coalesce(jsonb_agg(to_jsonb(k)),'[]'::jsonb),coalesce(array_agg(k."technicianId"),'{}'::uuid[])
      from %I.member_preference_roster() k
 $sql$,t.runtime_schema) into roster,eligible;
 if p_input<>'{}'::jsonb then
  item:=p_input->'setting';
  if p_input-array['requestId','expectedVersion','setting']<>'{}'::jsonb
     or jsonb_typeof(item) is distinct from 'object'
     or jsonb_typeof(item->'enabled') is distinct from 'boolean'
     or jsonb_typeof(p_input->'expectedVersion') is distinct from 'number'
     or coalesce(p_input->>'expectedVersion','') !~ '^(0|[1-9][0-9]{0,9})$'
     or coalesce(p_input->>'requestId','') !~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
  then raise exception 'INVALID_JOIN_TECHNICIANS'; end if;
  if (p_input->>'expectedVersion')::bigint>=2147483647 then raise exception 'INVALID_JOIN_TECHNICIANS'; end if;
  nonce:=(p_input->>'requestId')::uuid;
  expected:=(p_input->>'expectedVersion')::integer;
  operation_name:=case when p_session_expires is null then 'admin_member_join_technicians' else 'root_member_join_technicians' end;
  fingerprint:=encode(sha256(convert_to(jsonb_build_array(t.id,expected,item)::text,'UTF8')),'hex');
  perform pg_advisory_xact_lock(hashtextextended(nonce::text,0));
  select * into prior from platform_private.requests where request_id=nonce;
  if found then
   if prior.actor is distinct from p_actor or prior.operation is distinct from operation_name
      or prior.payload_hash is distinct from fingerprint
   then raise exception 'PLATFORM_REQUEST_CONFLICT'; end if;
   replay:=true;
  else
   if coalesce(cfg.version,0)<>expected then raise exception 'PLATFORM_CONFLICT'; end if;
   if (item->>'enabled')::boolean then
    if item-array['enabled','visibleTechnicianIds']<>'{}'::jsonb or jsonb_typeof(item->'visibleTechnicianIds') is distinct from 'array'
    then raise exception 'INVALID_JOIN_TECHNICIANS'; end if;
    if jsonb_array_length(item->'visibleTechnicianIds')>500 or exists(
      select 1 from jsonb_array_elements(item->'visibleTechnicianIds') v where jsonb_typeof(v)<>'string'
        or v#>>'{}' !~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$')
    then raise exception 'INVALID_JOIN_TECHNICIANS'; end if;
    requested:=array(select distinct value::uuid from jsonb_array_elements_text(item->'visibleTechnicianIds') order by 1);
    if cardinality(requested)<>jsonb_array_length(item->'visibleTechnicianIds') or not requested<@eligible
    then raise exception 'INVALID_JOIN_TECHNICIANS'; end if;
    -- Temporarily unavailable staff cannot be newly selected. Keep their
    -- previous setting when saving other rows, without exposing them.
    requested:=requested||array(select v from unnest(cfg.visible_ids) v where not v=any(eligible));
   else
    -- Pausing never replaces the list, even when the visible screen is empty.
    if item-'enabled'<>'{}'::jsonb then raise exception 'INVALID_JOIN_TECHNICIANS'; end if;
    requested:=coalesce(cfg.visible_ids,'{}'::uuid[]);
   end if;
   insert into platform_private.member_join_technician_settings(tenant_id,enabled,visible_ids,version)
    values(t.id,(item->>'enabled')::boolean,requested,expected+1)
    on conflict(tenant_id) do update set enabled=excluded.enabled,visible_ids=excluded.visible_ids,
      version=excluded.version,updated_at=clock_timestamp() returning * into cfg;
   receipt:=jsonb_build_object('version',cfg.version,'enabled',cfg.enabled,'selected',cardinality(cfg.visible_ids));
   insert into platform_private.requests(request_id,actor,operation,payload_hash,result)
    values(nonce,p_actor,operation_name,fingerprint,receipt);
   insert into platform_private.audit_events(actor,tenant_id,action,detail)
    values(p_actor,t.id,'MEMBER_JOIN_TECHNICIANS_SAVED',receipt||jsonb_build_object('requestId',nonce,'operation',operation_name));
   execute format('insert into %I.realtime_events(scope,event_type) values (''admin'',''admin.member-join-technicians.save'')',t.runtime_schema);
  end if;
 end if;
 if t.expires_at<=clock_timestamp() then raise exception 'BUSINESS_FORBIDDEN'; end if;
 if p_session_expires<=clock_timestamp() then raise exception 'WORKBENCH_SESSION_INVALID'; end if;
 return jsonb_build_object('enabled',coalesce(cfg.enabled,false),'version',coalesce(cfg.version,0),'alreadyApplied',replay,
  'technicians',coalesce((select jsonb_agg(row||jsonb_build_object('visible',coalesce((row->>'technicianId')::uuid=any(cfg.visible_ids),false)) order by ord)
    from jsonb_array_elements(roster) with ordinality as r(row,ord)),'[]'::jsonb));
end $fn$;
revoke all on function platform_private.apply_member_join_technicians(platform_private.tenants,text,timestamptz,jsonb)
 from public,anon,authenticated,service_role;

CREATE FUNCTION public.platform_admin_member_join_technicians(
 p_tenant_id uuid,p_actor text,p_issued_at timestamptz,p_grant_version integer,p_input jsonb
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $admin$
DECLARE t platform_private.tenants; effective jsonb; authorized boolean;
BEGIN
 IF coalesce(p_actor,'') !~ '^U[0-9a-f]{32}$' OR p_issued_at IS NULL OR NOT isfinite(p_issued_at)
    OR p_issued_at>clock_timestamp()+interval '60 seconds' THEN RAISE EXCEPTION 'ADMIN_REQUIRED'; END IF;
 SELECT * INTO t FROM platform_private.tenants WHERE id=p_tenant_id FOR UPDATE;
 IF NOT FOUND OR t.status<>'active' OR t.expires_at<=clock_timestamp()
    OR p_issued_at<=t.access_revoked_before OR t.runtime_schema IS DISTINCT FROM 'business_'||replace(t.id::text,'-','')
 THEN RAISE EXCEPTION 'BUSINESS_FORBIDDEN'; END IF;
 IF t.owner_line_user_id=p_actor THEN
  t:=platform_private.require_merchant_access(p_actor,t.id,p_issued_at);
  IF p_grant_version IS DISTINCT FROM (
    SELECT g.version FROM platform_private.merchant_owner_permissions g
     WHERE g.tenant_id=t.id AND g.owner_line_user_id=p_actor FOR SHARE)
  THEN RAISE EXCEPTION 'BUSINESS_FORBIDDEN'; END IF;
  IF platform_private.merchant_owner_permission_allows(p_actor,t.id,
      ARRAY['membership','booking'],ARRAY['membership.manage']) IS DISTINCT FROM true
  THEN RAISE EXCEPTION 'OPERATOR_ACTION_FORBIDDEN'; END IF;
 ELSE
  -- The operator helper reads the owner's current qualification as well
  -- as the delegation. Keep both stable through the settings write.
  PERFORM 1 FROM platform_private.applications ap
    JOIN platform_private.admin_qualifications q ON q.id=ap.qualification_id
    WHERE ap.tenant_id=t.id AND ap.applicant_line_user_id=t.owner_line_user_id
      AND ap.status='approved' AND q.status='approved' FOR SHARE OF ap,q;
  IF NOT FOUND THEN RAISE EXCEPTION 'BUSINESS_FORBIDDEN'; END IF;
  PERFORM 1 FROM platform_private.merchant_admin_grants
    WHERE tenant_id=t.id AND login_line_user_id=p_actor FOR SHARE;
  effective:=public.platform_operator_authorization(p_actor,t.id,p_issued_at);
  IF p_grant_version IS NULL OR effective->'_grantVersion' IS DISTINCT FROM to_jsonb(p_grant_version)
    OR effective->'membership' IS DISTINCT FROM 'true'::jsonb
  THEN RAISE EXCEPTION 'BUSINESS_FORBIDDEN'; END IF;
  IF effective->'booking' IS DISTINCT FROM 'true'::jsonb
   OR (effective ? '_actionGrants' AND NOT (effective->'_actionGrants' ? 'membership.manage'))
  THEN RAISE EXCEPTION 'OPERATOR_ACTION_FORBIDDEN'; END IF;
 END IF;
 EXECUTE format('SELECT true FROM %I.admins WHERE line_user_id=$1 AND status=''active'' AND role=''admin'' FOR SHARE',
   t.runtime_schema) INTO authorized USING p_actor;
 IF authorized IS DISTINCT FROM true THEN RAISE EXCEPTION 'ADMIN_REQUIRED'; END IF;
 RETURN platform_private.apply_member_join_technicians(t,p_actor,NULL,p_input);
END $admin$;

CREATE FUNCTION public.platform_root_native_member_join_technicians(
 p_slug text,p_session_hash text,p_input jsonb
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $root$
DECLARE a jsonb; t platform_private.tenants;
BEGIN
 a:=public.platform_root_merchant_workbench_session(p_slug,'admin',p_session_hash);
 SELECT * INTO STRICT t FROM platform_private.tenants WHERE id=(a->>'tenantId')::uuid;
 a:=platform_private.lock_root_native_workbench_session_target(p_slug,'admin',p_session_hash,t.id,t.runtime_schema);
 SELECT * INTO STRICT t FROM platform_private.tenants WHERE id=(a->>'tenantId')::uuid;
 PERFORM 1 FROM platform_private.root_native_workbench_sessions
  WHERE session_hash=p_session_hash AND tenant_id=t.id AND actor=a->>'actor'
   AND surface='admin' AND issued_at=(a->>'issuedAt')::timestamptz
   AND expires_at=(a->>'sessionExpiresAt')::timestamptz AND expires_at>clock_timestamp() FOR SHARE;
 IF NOT FOUND OR a->>'settingsOnly'='true' THEN RAISE EXCEPTION 'WORKBENCH_SESSION_INVALID'; END IF;
 RETURN platform_private.apply_member_join_technicians(t,a->>'actor',(a->>'sessionExpiresAt')::timestamptz,p_input);
END $root$;

REVOKE ALL ON FUNCTION public.platform_admin_member_join_technicians(uuid,text,timestamptz,integer,jsonb),
 public.platform_root_native_member_join_technicians(text,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_admin_member_join_technicians(uuid,text,timestamptz,integer,jsonb),
 public.platform_root_native_member_join_technicians(text,text,jsonb) TO service_role;
NOTIFY pgrst,'reload schema';

-- Separate merchant idle policy: a feature-entitlement save must never reset it.
-- A null value retains each portal's historical behavior; root has no field.
CREATE FUNCTION platform_private.valid_portal_idle_policy(p_policy jsonb)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path='' AS $fn$
 SELECT coalesce(jsonb_typeof(p_policy)='object'
   AND p_policy ?& ARRAY['member','technician','admin','frontdesk','sharedFrontdesk']
   AND p_policy-ARRAY['member','technician','admin','frontdesk','sharedFrontdesk']='{}'::jsonb
   AND NOT EXISTS(SELECT 1 FROM jsonb_each(CASE WHEN jsonb_typeof(p_policy)='object' THEN p_policy ELSE '{}'::jsonb END) entry
    WHERE CASE WHEN jsonb_typeof(value)='null' THEN false
     WHEN jsonb_typeof(value)='number' AND value::text~'^[1-9][0-9]{0,9}$' THEN value::text::numeric>2147483647
     ELSE true END),false)
$fn$;
REVOKE ALL ON FUNCTION platform_private.valid_portal_idle_policy(jsonb) FROM PUBLIC,anon,authenticated,service_role;
CREATE TABLE platform_private.portal_idle_policies (
 tenant_id uuid PRIMARY KEY REFERENCES platform_private.tenants(id) ON DELETE CASCADE,
 version integer NOT NULL CHECK(version>0),
 policy jsonb NOT NULL CHECK(platform_private.valid_portal_idle_policy(policy)),
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE platform_private.portal_idle_policies ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON platform_private.portal_idle_policies FROM PUBLIC,anon,authenticated,service_role;

-- Internal read, used only after the gateway has established tenant/role scope.
CREATE FUNCTION public.platform_portal_idle_policy(p_tenant_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE saved platform_private.portal_idle_policies;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM platform_private.tenants WHERE id=p_tenant_id) THEN RAISE EXCEPTION 'PLATFORM_TENANT_NOT_FOUND'; END IF;
 SELECT * INTO saved FROM platform_private.portal_idle_policies WHERE tenant_id=p_tenant_id;
 RETURN jsonb_build_object('version',coalesce(saved.version,0),'policy',coalesce(saved.policy,
  '{"member":null,"technician":null,"admin":null,"frontdesk":null,"sharedFrontdesk":null}'::jsonb));
END $fn$;
REVOKE ALL ON FUNCTION public.platform_portal_idle_policy(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_portal_idle_policy(uuid) TO service_role;

CREATE FUNCTION public.platform_root_portal_idle_policy(p_actor text,p_tenant_id uuid,p_expected_version integer,p_policy jsonb,p_request_id uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE saved platform_private.portal_idle_policies; prior platform_private.requests; digest text; result jsonb;
BEGIN
 -- Root's current authority is locked for the full operation; merchant owner,
 -- delegates and applicant identities cannot modify or inspect another policy.
 PERFORM 1 FROM platform_private.super_admins s JOIN public.admins a ON a.id=s.admin_id
  WHERE s.line_user_id=p_actor AND s.singleton IS TRUE AND s.enabled IS TRUE AND a.role='admin' AND a.status='active'
  FOR SHARE OF s,a;
 IF NOT FOUND THEN RAISE EXCEPTION 'PLATFORM_ADMIN_REQUIRED'; END IF;
 IF p_policy IS NULL THEN
  IF p_expected_version IS NOT NULL OR p_request_id IS NOT NULL THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
  RETURN public.platform_portal_idle_policy(p_tenant_id);
 END IF;
 IF p_expected_version IS NULL OR p_expected_version<0 OR p_request_id IS NULL OR NOT platform_private.valid_portal_idle_policy(p_policy)
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 -- Session checks/touches/selects take the matching tenant-scoped shared
 -- lock before reading policy or locking a session. Only an edit in this
 -- merchant is exclusive; unrelated stores never wait on its policy write.
 -- Take it before tenant/session locks, so no old-policy touch can overwrite
 -- a persisted shorter deadline from the policy triggers.
 PERFORM pg_advisory_xact_lock(hashtextextended('portal-idle-tenant:'||p_tenant_id::text,0));
 -- Serialize first insert and subsequent CAS changes against the same tenant.
 PERFORM 1 FROM platform_private.tenants WHERE id=p_tenant_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'PLATFORM_TENANT_NOT_FOUND'; END IF;
 digest:=encode(sha256(convert_to(jsonb_build_array(p_tenant_id,p_expected_version,p_policy)::text,'UTF8')),'hex');
 SELECT * INTO prior FROM platform_private.requests WHERE request_id=p_request_id;
 IF FOUND THEN
  IF prior.actor IS DISTINCT FROM p_actor OR prior.operation IS DISTINCT FROM 'portal_idle_policy' OR prior.payload_hash IS DISTINCT FROM digest
  THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
  RETURN prior.result;
 END IF;
 SELECT * INTO saved FROM platform_private.portal_idle_policies WHERE tenant_id=p_tenant_id;
 IF coalesce(saved.version,0)<>p_expected_version THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
 INSERT INTO platform_private.portal_idle_policies(tenant_id,version,policy)
 VALUES(p_tenant_id,p_expected_version+1,p_policy)
 ON CONFLICT(tenant_id) DO UPDATE SET version=excluded.version,policy=excluded.policy,updated_at=clock_timestamp();
 result:=jsonb_build_object('version',p_expected_version+1,'policy',p_policy);
 INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
 VALUES(p_actor,p_tenant_id,'ROOT_PORTAL_IDLE_POLICY_UPDATED',result);
 INSERT INTO platform_private.requests(request_id,actor,operation,payload_hash,result)
 VALUES(p_request_id,p_actor,'portal_idle_policy',digest,result);
 RETURN result;
END $fn$;
REVOKE ALL ON FUNCTION public.platform_root_portal_idle_policy(text,uuid,integer,jsonb,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_root_portal_idle_policy(text,uuid,integer,jsonb,uuid) TO service_role;
NOTIFY pgrst,'reload schema';

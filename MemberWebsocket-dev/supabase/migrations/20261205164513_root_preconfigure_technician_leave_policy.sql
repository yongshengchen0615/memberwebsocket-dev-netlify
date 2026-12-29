-- Root-only settings; the operational technician policy reader does not see drafts.
CREATE TABLE platform_private.root_technician_leave_policy_drafts(
 tenant_id uuid PRIMARY KEY REFERENCES platform_private.tenants(id) ON DELETE CASCADE,
 base_version integer NOT NULL CHECK(base_version>=0),
 version integer NOT NULL CHECK(version>base_version),
 policy jsonb NOT NULL
);
ALTER TABLE platform_private.root_technician_leave_policy_drafts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON platform_private.root_technician_leave_policy_drafts FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION platform_private.root_closed_technician_leave_policy(
 t platform_private.tenants,p_actor text,p_session_expires timestamptz,p_action text,p_input jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE draft platform_private.root_technician_leave_policy_drafts; v integer; live_policy jsonb;
BEGIN
 IF (t.features->'booking'='true'::jsonb AND t.features->'technician' IS DISTINCT FROM 'false'::jsonb)
 OR p_action IS NULL OR p_action NOT IN ('policy.get','policy.save') OR jsonb_typeof(p_input) IS DISTINCT FROM 'object'
 THEN RAISE EXCEPTION 'TECHNICIAN_UNAVAILABLE'; END IF;
 IF p_action='policy.save' THEN
  IF p_input-ARRAY['version','policy']<>'{}'::jsonb OR jsonb_typeof(p_input->'version') IS DISTINCT FROM 'number'
   OR coalesce(p_input->>'version','') !~ '^(0|[1-9][0-9]{0,8})$'
  THEN RAISE EXCEPTION 'TECHNICIAN_LEAVE_INVALID_POLICY'; END IF;
  PERFORM platform_private.technician_leave_validate_policy(p_input->'policy');
  PERFORM platform_private.technician_leave_policy_lock(t.id);
  IF p_session_expires<=clock_timestamp() THEN RAISE EXCEPTION 'WORKBENCH_SESSION_INVALID'; END IF;
 END IF;
 SELECT l.version,l.policy INTO v,live_policy FROM platform_private.technician_self_leave_policies l WHERE l.tenant_id=t.id;
 v:=coalesce(v,0);
 SELECT * INTO draft FROM platform_private.root_technician_leave_policy_drafts WHERE tenant_id=t.id;
 IF p_action='policy.save' THEN
  IF coalesce(draft.version,v)<>(p_input->>'version')::integer THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
  INSERT INTO platform_private.root_technician_leave_policy_drafts(tenant_id,base_version,version,policy)
   VALUES(t.id,v,greatest(v,coalesce(draft.version,v))+1,p_input->'policy')
   ON CONFLICT(tenant_id) DO UPDATE SET base_version=excluded.base_version,version=excluded.version,policy=excluded.policy
   RETURNING * INTO draft;
  INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
   VALUES(p_actor,t.id,'ROOT_TECHNICIAN_LEAVE_POLICY_DRAFT_SAVED',jsonb_build_object('version',draft.version));
 END IF;
 RETURN jsonb_build_object('version',coalesce(draft.version,v),'canSave',true,'pendingActivation',true,
  'policy',coalesce(draft.policy,live_policy,platform_private.technician_leave_policy_default()));
END $fn$;
REVOKE ALL ON FUNCTION platform_private.root_closed_technician_leave_policy(platform_private.tenants,text,timestamptz,text,jsonb)
 FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION platform_private.activate_root_technician_leave_policy()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE draft platform_private.root_technician_leave_policy_drafts; v integer;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM platform_private.root_technician_leave_policy_drafts WHERE tenant_id=NEW.id) THEN RETURN NEW; END IF;
 IF NEW.runtime_schema IS DISTINCT FROM ('business_'||replace(NEW.id::text,'-','')) THEN RAISE EXCEPTION 'BUSINESS_FORBIDDEN'; END IF;
 PERFORM platform_private.technician_leave_policy_lock(NEW.id);
 SELECT * INTO STRICT draft FROM platform_private.root_technician_leave_policy_drafts WHERE tenant_id=NEW.id;
 SELECT l.version INTO v FROM platform_private.technician_self_leave_policies l WHERE l.tenant_id=NEW.id;
 IF coalesce(v,0)<>draft.base_version THEN RAISE EXCEPTION 'TECHNICIAN_LEAVE_DRAFT_CONFLICT'; END IF;
 INSERT INTO platform_private.technician_self_leave_policies(tenant_id,version,policy) VALUES(NEW.id,draft.version,draft.policy)
 ON CONFLICT(tenant_id) DO UPDATE SET version=excluded.version,policy=excluded.policy;
 DELETE FROM platform_private.root_technician_leave_policy_drafts WHERE tenant_id=NEW.id;
 INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
  VALUES(NEW.updated_by,NEW.id,'ROOT_TECHNICIAN_LEAVE_POLICY_DRAFT_ACTIVATED',jsonb_build_object('version',draft.version));
 RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION platform_private.activate_root_technician_leave_policy() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER apply_root_technician_leave_policy_on_activation AFTER UPDATE OF features ON platform_private.tenants FOR EACH ROW
 WHEN ((OLD.features->'booking' IS DISTINCT FROM 'true'::jsonb OR OLD.features->'technician'='false'::jsonb)
  AND NEW.features->'booking'='true'::jsonb AND NEW.features->'technician' IS DISTINCT FROM 'false'::jsonb)
 EXECUTE FUNCTION platform_private.activate_root_technician_leave_policy();

DO $patch$
DECLARE definition text; anchor text:=$old$ actor:=a->>'actor';
 IF t.features->'booking'$old$;
BEGIN
 definition:=pg_get_functiondef('public.platform_root_native_technician_availability(text,text,text,uuid,jsonb)'::regprocedure);
 IF length(definition)-length(replace(definition,anchor,''))<>length(anchor)
 THEN RAISE EXCEPTION 'ROOT_PRECONFIGURE_TECHNICIAN_LEAVE_CONTRACT_CHANGED'; END IF;
 EXECUTE replace(definition,anchor,$new$ actor:=a->>'actor';
 IF p_action IN ('policy.get','policy.save')
  AND (t.features->'booking' IS DISTINCT FROM 'true'::jsonb OR t.features->'technician'='false'::jsonb)
  AND t.runtime_schema=('business_'||replace(t.id::text,'-',''))
 THEN RETURN platform_private.root_closed_technician_leave_policy(t,actor,(a->>'sessionExpiresAt')::timestamptz,p_action,p_input); END IF;
 IF t.features->'booking'$new$);
END $patch$;
NOTIFY pgrst,'reload schema';

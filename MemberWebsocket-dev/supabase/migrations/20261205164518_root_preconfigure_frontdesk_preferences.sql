-- A native root handoff may open the settings surface without making
-- the ordinary frontdesk entry or any operational API available.
DO $patch$
DECLARE original text; anchor text:=$old$ entry:=public.platform_root_merchant_entry(p_actor,p_slug,p_issued_at,p_surface);
 SELECT * INTO STRICT t FROM platform_private.tenants WHERE slug=p_slug;$old$;
BEGIN
 original:=pg_get_functiondef('public.platform_root_merchant_workbench_access(text,text,timestamptz,text)'::regprocedure);
 IF length(original)-length(replace(original,anchor,''))<>length(anchor)
 THEN RAISE EXCEPTION 'ROOT_PRECONFIGURE_FRONTDESK_HANDOFF_CONTRACT_CHANGED'; END IF;
 EXECUTE replace(original,anchor,$new$ IF p_surface IS NULL OR p_surface NOT IN ('admin','frontdesk') THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 entry:=public.platform_root_merchant_entry(p_actor,p_slug,p_issued_at,'admin');
 SELECT * INTO STRICT t FROM platform_private.tenants WHERE slug=p_slug;
 IF p_surface='frontdesk' THEN
  IF t.features->'booking'='true'::jsonb AND t.features->'frontdesk'='true'::jsonb THEN
   entry:=public.platform_root_merchant_entry(p_actor,p_slug,p_issued_at,'frontdesk');
  ELSE
   entry:=entry||jsonb_build_object('surface','frontdesk','settingsOnly',true,'frontdeskEnabled',false);
  END IF;
 END IF;$new$);
END $patch$;

CREATE TABLE platform_private.root_frontdesk_preference_drafts(
 tenant_id uuid PRIMARY KEY REFERENCES platform_private.tenants(id) ON DELETE CASCADE,
 base jsonb NOT NULL,
 version integer NOT NULL CHECK (version>=1),
 delta jsonb NOT NULL,
 actor text NOT NULL
);
ALTER TABLE platform_private.root_frontdesk_preference_drafts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE platform_private.root_frontdesk_preference_drafts FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION platform_private.root_frontdesk_preference_base(module_line jsonb)
RETURNS jsonb LANGUAGE sql STABLE SET search_path='' AS $fn$
 SELECT jsonb_build_object('pageTitle',module_line#>'{booking,frontdesk,pageTitle}',
  'conflictCadence',module_line#>'{booking,frontdesk,conflictCadence}',
  'rejectionSettings',coalesce(module_line#>'{booking,frontdesk,rejectionSettings}',platform_private.frontdesk_rejection_defaults()))
$fn$;
REVOKE ALL ON FUNCTION platform_private.root_frontdesk_preference_base(jsonb) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.platform_root_closed_frontdesk_preferences(
 p_slug text,p_session_hash text,p_action text,p_input jsonb DEFAULT '{}'::jsonb
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE a jsonb; t platform_private.tenants; current_base jsonb; draft platform_private.root_frontdesk_preference_drafts;
 actor text; expected integer; next jsonb; prefs jsonb; retained_base jsonb; prior platform_private.requests; hash text; req uuid; result jsonb;
BEGIN
 IF p_action IS NULL OR p_action NOT IN ('get','preferences.save','rejection-settings.save') OR jsonb_typeof(p_input) IS DISTINCT FROM 'object'
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 a:=public.platform_root_merchant_workbench_session(p_slug,'frontdesk',p_session_hash);
 SELECT * INTO STRICT t FROM platform_private.tenants WHERE id=(a->>'tenantId')::uuid;
 IF p_action<>'get' THEN
  PERFORM platform_private.booking_price_authority_lock();
  a:=platform_private.lock_root_native_workbench_session_target(p_slug,'frontdesk',p_session_hash,t.id,t.runtime_schema);
  SELECT * INTO STRICT t FROM platform_private.tenants WHERE id=t.id;
 END IF;
 IF t.features->'booking'='true'::jsonb AND t.features->'frontdesk'='true'::jsonb
 THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;
 current_base:=platform_private.root_frontdesk_preference_base(t.module_line);
 SELECT * INTO draft FROM platform_private.root_frontdesk_preference_drafts WHERE tenant_id=t.id;
 IF p_action<>'get' THEN
  actor:=a->>'actor';req:=(p_input->>'requestId')::uuid;expected:=(p_input->>'expectedVersion')::integer;
  IF expected IS NULL OR expected<1 OR req IS NULL OR coalesce(p_input->>'payloadHash','') !~ '^[a-f0-9]{64}$'
  THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(req::text,0));
  IF (a->>'sessionExpiresAt')::timestamptz<=clock_timestamp() THEN RAISE EXCEPTION 'WORKBENCH_SESSION_INVALID'; END IF;
  hash:=encode(sha256(convert_to(t.id::text||':'||p_action||':'||(p_input->>'payloadHash'),'UTF8')),'hex');
  SELECT * INTO prior FROM platform_private.requests WHERE request_id=req;
  IF FOUND THEN
   IF prior.actor IS DISTINCT FROM actor OR prior.operation<>'root_closed_frontdesk_preferences' OR prior.payload_hash<>hash
   THEN RAISE EXCEPTION 'PLATFORM_REQUEST_CONFLICT'; END IF;
   RETURN prior.result;
  END IF;
  IF expected<>coalesce(draft.version,t.version) THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
  IF p_action='preferences.save' THEN
   prefs:=p_input->'preferences';
   IF jsonb_typeof(prefs) IS DISTINCT FROM 'object' OR prefs-ARRAY['pageTitle','conflictCadence']<>'{}'::jsonb
    OR jsonb_typeof(prefs->'pageTitle') IS DISTINCT FROM 'string' OR length(prefs->>'pageTitle')>60 OR prefs->>'pageTitle'~'[[:cntrl:]]'
    OR (prefs?'conflictCadence' AND NOT platform_private.frontdesk_conflict_cadence_valid(prefs->'conflictCadence'))
   THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
   next:=jsonb_build_object('pageTitle',btrim(prefs->>'pageTitle'));
   IF prefs?'conflictCadence' THEN next:=next||jsonb_build_object('conflictCadence',prefs->'conflictCadence'); END IF;
  ELSE
   next:=jsonb_build_object('rejectionSettings',platform_private.validate_frontdesk_rejection_settings(p_input->'rejectionSettings',
    coalesce(draft.delta->'rejectionSettings',current_base->'rejectionSettings')));
  END IF;
  SELECT coalesce(jsonb_object_agg(key,draft.base->key),'{}'::jsonb) INTO retained_base
   FROM jsonb_object_keys(coalesce(draft.delta,'{}'::jsonb)) AS key WHERE NOT next?key;
  INSERT INTO platform_private.root_frontdesk_preference_drafts(tenant_id,base,version,delta,actor)
   VALUES(t.id,current_base||retained_base,greatest(t.version,coalesce(draft.version,t.version))+1,coalesce(draft.delta,'{}'::jsonb)||next,actor)
   ON CONFLICT(tenant_id) DO UPDATE SET base=excluded.base,version=excluded.version,delta=excluded.delta,actor=excluded.actor
   RETURNING * INTO draft;
  INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
   VALUES(actor,t.id,'ROOT_FRONTDESK_PREFERENCES_DRAFT_SAVED',jsonb_build_object('version',draft.version,'operation',p_action));
 END IF;
 result:=jsonb_build_object('version',coalesce(draft.version,t.version),'pendingActivation',true,
  'frontdesk',current_base||coalesce(draft.delta,'{}'::jsonb)||jsonb_build_object('enabled',false),
  'notificationSource',jsonb_build_object('mode','custom','enabled',false),'staff','[]'::jsonb);
 IF p_action<>'get' THEN
  INSERT INTO platform_private.requests(request_id,actor,operation,payload_hash,result)
   VALUES(req,actor,'root_closed_frontdesk_preferences',hash,result);
 END IF;
 RETURN result;
END $fn$;
REVOKE ALL ON FUNCTION public.platform_root_closed_frontdesk_preferences(text,text,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_root_closed_frontdesk_preferences(text,text,text,jsonb) TO service_role;

CREATE FUNCTION platform_private.activate_root_frontdesk_preferences()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE draft platform_private.root_frontdesk_preference_drafts; base jsonb;
BEGIN
 SELECT * INTO draft FROM platform_private.root_frontdesk_preference_drafts WHERE tenant_id=NEW.id;
 IF NOT FOUND THEN RETURN NEW; END IF;
 base:=platform_private.root_frontdesk_preference_base(NEW.module_line);
 IF EXISTS(SELECT FROM jsonb_object_keys(draft.delta) AS field
  WHERE base->field IS DISTINCT FROM draft.base->field) THEN RAISE EXCEPTION 'FRONTDESK_PREFERENCE_DRAFT_CONFLICT'; END IF;
 NEW.module_line:=jsonb_set(coalesce(NEW.module_line,'{}'::jsonb),'{booking}',
   coalesce(NEW.module_line->'booking','{}'::jsonb)||jsonb_build_object('frontdesk',
     coalesce(NEW.module_line#>'{booking,frontdesk}','{}'::jsonb)||draft.delta),true);
 NEW.version:=greatest(NEW.version,draft.version)+1;
 NEW.updated_at:=clock_timestamp();
 DELETE FROM platform_private.root_frontdesk_preference_drafts WHERE tenant_id=NEW.id;
 INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
  VALUES(draft.actor,NEW.id,'ROOT_FRONTDESK_PREFERENCES_DRAFT_ACTIVATED',jsonb_build_object('version',draft.version));
 RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION platform_private.activate_root_frontdesk_preferences() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER apply_root_frontdesk_preferences_on_activation BEFORE UPDATE OF features ON platform_private.tenants FOR EACH ROW
 WHEN ((OLD.features->'booking' IS DISTINCT FROM 'true'::jsonb OR OLD.features->'frontdesk' IS DISTINCT FROM 'true'::jsonb)
  AND NEW.features->'booking'='true'::jsonb AND NEW.features->'frontdesk'='true'::jsonb)
 EXECUTE FUNCTION platform_private.activate_root_frontdesk_preferences();
NOTIFY pgrst,'reload schema';

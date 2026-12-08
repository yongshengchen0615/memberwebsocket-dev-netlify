-- The designated shared entrance is different from borrowing an outbound OA.
-- Do not update adopted stores or publish an entrance until both modules open.
CREATE TABLE platform_private.root_assigned_frontdesk_drafts(
 tenant_id uuid PRIMARY KEY REFERENCES platform_private.tenants(id) ON DELETE CASCADE,
 operation text NOT NULL CHECK (operation IN ('save','label.save')),
 enabled boolean,
 display_name text,
 version integer NOT NULL,
 source_version integer NOT NULL,
 base_label_version integer NOT NULL,
 actor text NOT NULL,
 issued_at timestamptz NOT NULL
);
ALTER TABLE platform_private.root_assigned_frontdesk_drafts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE platform_private.root_assigned_frontdesk_drafts FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.platform_root_closed_assigned_frontdesk(
 p_slug text,p_session_hash text,p_action text,p_enabled boolean,p_source_version integer,p_display_name text,p_version integer
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE a jsonb; t platform_private.tenants; source platform_private.merchant_frontdesk_shared_source;
 c platform_private.merchant_frontdesk_shared_choices; own platform_private.merchant_frontdesk_source_labels;
 draft platform_private.root_assigned_frontdesk_drafts; route jsonb; label text; base_version integer;
 is_source boolean; ready boolean; use_draft boolean; selected boolean;
BEGIN
 IF p_action IS NULL OR p_action NOT IN ('get','save','label.save')
  OR (p_action='save' AND p_enabled IS NULL) OR (p_action<>'get' AND (p_version IS NULL OR p_version<0))
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 a:=public.platform_root_merchant_workbench_session(p_slug,'frontdesk',p_session_hash);
 SELECT * INTO STRICT t FROM platform_private.tenants WHERE id=(a->>'tenantId')::uuid;
 IF p_action='get' THEN
  SELECT * INTO STRICT source FROM platform_private.merchant_frontdesk_shared_source WHERE singleton;
 ELSE
  SELECT * INTO STRICT source FROM platform_private.merchant_frontdesk_shared_source WHERE singleton FOR SHARE;
  a:=platform_private.lock_root_native_workbench_session_target(p_slug,'frontdesk',p_session_hash,t.id,t.runtime_schema);
  SELECT * INTO STRICT t FROM platform_private.tenants WHERE id=t.id;
 END IF;
 IF t.features->'booking'='true'::jsonb AND t.features->'frontdesk'='true'::jsonb
 THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;
 is_source:=coalesce(source.tenant_id=t.id,false);
 route:=platform_private.merchant_frontdesk_shared_route(source.tenant_id);
 ready:=route IS NOT NULL AND EXISTS(SELECT 1 FROM platform_private.merchant_frontdesk_shared_recipients(route));
 SELECT * INTO c FROM platform_private.merchant_frontdesk_shared_choices WHERE tenant_id=t.id;
 SELECT * INTO own FROM platform_private.merchant_frontdesk_source_labels WHERE tenant_id=t.id;
 SELECT * INTO draft FROM platform_private.root_assigned_frontdesk_drafts WHERE tenant_id=t.id;
 base_version:=coalesce(CASE WHEN is_source THEN own.display_name_version ELSE c.display_name_version END,0);
 IF p_action<>'get' THEN
  IF p_source_version IS DISTINCT FROM source.version OR p_version<>coalesce(draft.version,base_version)
  THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
  IF (p_action='label.save') IS DISTINCT FROM is_source THEN RAISE EXCEPTION 'MERCHANT_SHARED_FRONTDESK_SELF'; END IF;
  IF p_action='label.save' OR p_enabled THEN
   label:=btrim(p_display_name);
   IF label IS NULL OR char_length(label) NOT BETWEEN 1 AND 60 OR label~'[[:cntrl:]]' OR label~'^[[:space:]]*$'
   THEN RAISE EXCEPTION 'MERCHANT_SHARED_FRONTDESK_DISPLAY_NAME_INVALID'; END IF;
  END IF;
  IF p_enabled THEN
   IF NOT ready THEN RAISE EXCEPTION 'MERCHANT_SHARED_FRONTDESK_SOURCE_NOT_READY'; END IF;
   IF NOT EXISTS(SELECT 1 FROM platform_private.admin_qualifications q
    WHERE q.applicant_line_user_id=t.owner_line_user_id AND q.status='approved')
   THEN RAISE EXCEPTION 'BUSINESS_FORBIDDEN'; END IF;
  END IF;
  IF (a->>'sessionExpiresAt')::timestamptz<=clock_timestamp() THEN RAISE EXCEPTION 'WORKBENCH_SESSION_INVALID'; END IF;
  INSERT INTO platform_private.root_assigned_frontdesk_drafts(tenant_id,operation,enabled,display_name,version,
   source_version,base_label_version,actor,issued_at)
  VALUES(t.id,p_action,p_enabled,label,nextval('platform_private.shared_frontdesk_display_name_revision'),
   source.version,base_version,a->>'actor',(a->>'issuedAt')::timestamptz)
  ON CONFLICT(tenant_id) DO UPDATE SET operation=excluded.operation,enabled=excluded.enabled,
   display_name=excluded.display_name,version=excluded.version,source_version=excluded.source_version,
   base_label_version=excluded.base_label_version,actor=excluded.actor,issued_at=excluded.issued_at
  RETURNING * INTO draft;
  INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
   VALUES(a->>'actor',t.id,'ROOT_ASSIGNED_FRONTDESK_DRAFT_SAVED',
    jsonb_build_object('operation',p_action,'enabled',p_enabled,'sourceVersion',source.version));
 END IF;
 use_draft:=draft.tenant_id IS NOT NULL AND ((draft.operation='label.save')=is_source);
 selected:=NOT is_source AND CASE WHEN use_draft THEN coalesce(draft.enabled,false)
   ELSE coalesce(c.source_version=source.version,false) END;
 RETURN jsonb_build_object('version',source.version,'sourceVersion',source.version,'sourceReady',ready,
   'sourceName',route->'name','isSource',is_source,'selected',selected,'active',false,'pendingActivation',true,
   'hasPendingSource',draft.tenant_id IS NOT NULL,
   'needsSourceReview',draft.tenant_id IS NOT NULL AND (NOT use_draft OR draft.source_version<>source.version OR draft.base_label_version<>base_version),
   'wasSelected',c.tenant_id IS NOT NULL,
   'displayName',CASE WHEN use_draft THEN draft.display_name WHEN is_source THEN own.display_name ELSE c.display_name END,
   'displayNameVersion',coalesce(draft.version,base_version));
END $fn$;
REVOKE ALL ON FUNCTION public.platform_root_closed_assigned_frontdesk(text,text,text,boolean,integer,text,integer)
 FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_root_closed_assigned_frontdesk(text,text,text,boolean,integer,text,integer)
 TO service_role;

CREATE FUNCTION platform_private.activate_root_assigned_frontdesk()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE draft platform_private.root_assigned_frontdesk_drafts; current_source_version integer;
BEGIN
 SELECT * INTO draft FROM platform_private.root_assigned_frontdesk_drafts WHERE tenant_id=NEW.id;
 IF NOT FOUND THEN RETURN NEW; END IF;
 -- Existing actions lock source, then tenant. Activation already holds the
 -- tenant row, so never wait here for a simultaneous source replacement.
 BEGIN
  SELECT version INTO STRICT current_source_version FROM platform_private.merchant_frontdesk_shared_source WHERE singleton FOR SHARE NOWAIT;
 EXCEPTION WHEN lock_not_available THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END;
 IF current_source_version<>draft.source_version THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
 -- Use the originally verified actor/time and canonical guard; do not mint
 -- a new session at activation or relax source, merchant or choice checks.
 PERFORM public.platform_root_merchant_settings_frontdesk_share(draft.actor,NEW.slug,draft.issued_at,
   draft.operation,draft.enabled,draft.source_version,draft.base_label_version,draft.display_name);
 DELETE FROM platform_private.root_assigned_frontdesk_drafts WHERE tenant_id=NEW.id;
 RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION platform_private.activate_root_assigned_frontdesk() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER apply_root_frontdesk_assigned_source_on_activation
 AFTER UPDATE OF features ON platform_private.tenants FOR EACH ROW
 WHEN ((OLD.features->'booking' IS DISTINCT FROM 'true'::jsonb OR OLD.features->'frontdesk' IS DISTINCT FROM 'true'::jsonb)
   AND NEW.features->'booking'='true'::jsonb AND NEW.features->'frontdesk'='true'::jsonb)
 EXECUTE FUNCTION platform_private.activate_root_assigned_frontdesk();
NOTIFY pgrst,'reload schema';

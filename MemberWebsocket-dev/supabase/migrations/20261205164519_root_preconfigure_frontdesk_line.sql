-- Custom, default and borrowed LINE drafts stay outside the routing tables until activation.
CREATE TABLE platform_private.root_frontdesk_line_drafts(
 tenant_id uuid PRIMARY KEY REFERENCES platform_private.tenants(id) ON DELETE CASCADE,
 base jsonb NOT NULL,
 version integer NOT NULL CHECK (version>=1),
 settings jsonb NOT NULL,
 mode text NOT NULL DEFAULT 'custom' CHECK (mode IN ('custom','default','borrowed','discarded')),
 source_base_version integer,
 default_identity_version integer,
 borrowed_source_id uuid REFERENCES platform_private.tenants(id) ON DELETE SET NULL,
 borrowed_source_key text,
 envelope jsonb,
 actor text NOT NULL,
 request_id uuid NOT NULL,
 payload_hash text NOT NULL
);
ALTER TABLE platform_private.root_frontdesk_line_drafts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE platform_private.root_frontdesk_line_drafts FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION platform_private.root_frontdesk_line_base(module_line jsonb)
RETURNS jsonb LANGUAGE sql STABLE SET search_path='' AS $fn$
 SELECT jsonb_build_object('loginChannelId',module_line#>'{booking,frontdesk,loginChannelId}',
  'liffId',module_line#>'{booking,frontdesk,liffId}','messagingChannelId',module_line#>'{booking,frontdesk,messagingChannelId}',
  'oaId',module_line#>'{booking,frontdesk,oaId}','enabled',module_line#>'{booking,frontdesk,enabled}',
  'sharedNotificationOnly',module_line#>'{booking,frontdesk,sharedNotificationOnly}')
$fn$;
REVOKE ALL ON FUNCTION platform_private.root_frontdesk_line_base(jsonb) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION platform_private.root_frontdesk_pending_version(t platform_private.tenants)
RETURNS integer LANGUAGE sql STABLE SET search_path='' AS $fn$
 SELECT greatest(t.version,(SELECT p.version FROM platform_private.root_frontdesk_preference_drafts p WHERE p.tenant_id=t.id),
  (SELECT l.version FROM platform_private.root_frontdesk_line_drafts l WHERE l.tenant_id=t.id))
$fn$;
REVOKE ALL ON FUNCTION platform_private.root_frontdesk_pending_version(platform_private.tenants) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION platform_private.root_closed_frontdesk_with_line(t platform_private.tenants,result jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path='' AS $fn$
DECLARE draft platform_private.root_frontdesk_line_drafts; visible jsonb; default_enabled boolean; selected_mode text; borrowed_source uuid; offered jsonb;
BEGIN
 SELECT * INTO draft FROM platform_private.root_frontdesk_line_drafts WHERE tenant_id=t.id;
 visible:=coalesce(CASE WHEN draft.mode<>'discarded' THEN draft.settings END,platform_private.root_frontdesk_line_base(t.module_line));
 SELECT enabled INTO STRICT default_enabled FROM platform_private.default_frontdesk_notification WHERE singleton;
 SELECT n.mode,n.source_tenant_id INTO selected_mode,borrowed_source FROM platform_private.frontdesk_notification_source n WHERE n.tenant_id=t.id;
 selected_mode:=coalesce(nullif(draft.mode,'discarded'),selected_mode,'custom');
 IF draft.mode='borrowed' THEN borrowed_source:=draft.borrowed_source_id; END IF;
 SELECT coalesce(jsonb_agg(jsonb_build_object('sourceTenantId',g.source_tenant_id,
   'sourceName',route.data->'sourceName','oaId',route.data->'oaId') ORDER BY route.data->>'sourceName',g.source_tenant_id),'[]'::jsonb)
  INTO offered FROM platform_private.frontdesk_notification_shares g
  CROSS JOIN LATERAL (SELECT platform_private.frontdesk_borrowable_route(g.source_tenant_id,t.id) AS data) route
  WHERE g.recipient_tenant_id=t.id AND g.active AND route.data IS NOT NULL;
 RETURN result||jsonb_build_object('version',platform_private.root_frontdesk_pending_version(t),'canPreconfigureLine',true,
  'notificationSource',jsonb_build_object('mode',selected_mode,'enabled',false,'defaultAvailable',default_enabled,
    'offeredShares',offered,'borrowedSourceTenantId',CASE WHEN selected_mode='borrowed' THEN borrowed_source END,
    'isMerchantSharedSource',platform_private.is_merchant_frontdesk_shared_source(t.id)),
  'frontdesk',result->'frontdesk'||visible||jsonb_build_object('hasPendingLine',draft.tenant_id IS NOT NULL AND draft.mode<>'discarded'));
END $fn$;
REVOKE ALL ON FUNCTION platform_private.root_closed_frontdesk_with_line(platform_private.tenants,jsonb)
 FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.platform_root_closed_frontdesk_line(
 p_slug text,p_session_hash text,p_action text,p_input jsonb
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE a jsonb; t platform_private.tenants; old platform_private.root_frontdesk_line_drafts;
 prior platform_private.requests; req uuid; h text; actor text; cfg jsonb; enc jsonb;
 login text; liff text; msg text; oa text; enabled boolean; result jsonb;
 d platform_private.default_frontdesk_notification; route_version integer;
 source_id uuid; source_key text; mode text;
BEGIN
 IF p_action IS NULL OR p_action NOT IN ('line.replay','line.save','line.default.save','line.borrowed.save','line.discard') OR jsonb_typeof(p_input) IS DISTINCT FROM 'object'
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 a:=public.platform_root_merchant_workbench_session(p_slug,'frontdesk',p_session_hash);
 SELECT * INTO STRICT t FROM platform_private.tenants WHERE id=(a->>'tenantId')::uuid;
 IF p_action<>'line.replay' THEN
  PERFORM platform_private.booking_price_authority_lock();
  a:=platform_private.lock_root_native_workbench_session_target(p_slug,'frontdesk',p_session_hash,t.id,t.runtime_schema);
  SELECT * INTO STRICT t FROM platform_private.tenants WHERE id=t.id;
 END IF;
 IF t.features->'booking'='true'::jsonb AND t.features->'frontdesk'='true'::jsonb
 THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;
 req:=(p_input->>'requestId')::uuid;actor:=a->>'actor';
 IF req IS NULL OR coalesce(p_input->>'payloadHash','') !~ '^[a-f0-9]{64}$' THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 IF p_action<>'line.replay' THEN
  PERFORM pg_advisory_xact_lock(hashtextextended(req::text,0));
  IF (a->>'sessionExpiresAt')::timestamptz<=clock_timestamp() THEN RAISE EXCEPTION 'WORKBENCH_SESSION_INVALID'; END IF;
 END IF;
 h:=encode(sha256(convert_to(t.id::text||':'||(p_input->>'payloadHash'),'UTF8')),'hex');
 SELECT * INTO prior FROM platform_private.requests WHERE request_id=req;
 IF FOUND THEN
  IF prior.actor IS DISTINCT FROM actor OR prior.operation<>'root_closed_frontdesk_line' OR prior.payload_hash<>h
  THEN RAISE EXCEPTION 'PLATFORM_REQUEST_CONFLICT'; END IF;
  RETURN prior.result;
 END IF;
 IF p_action='line.replay' THEN RETURN NULL; END IF;
 IF p_input->'expectedVersion' IS DISTINCT FROM to_jsonb(platform_private.root_frontdesk_pending_version(t))
 THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
 IF p_action='line.discard' THEN
  -- Retain only a version fence. Older forms must not become current again
  -- when the latest of the two independent drafts is discarded.
  UPDATE platform_private.root_frontdesk_line_drafts AS previous SET
   base='{}',version=platform_private.root_frontdesk_pending_version(t)+1,settings='{}',mode='discarded',
   envelope=NULL,source_base_version=NULL,default_identity_version=NULL,borrowed_source_id=NULL,borrowed_source_key=NULL,
   actor=a->>'actor',request_id=req,payload_hash=p_input->>'payloadHash'
   WHERE previous.tenant_id=t.id AND previous.mode<>'discarded';
  IF NOT FOUND THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
  result:=public.platform_root_closed_frontdesk_preferences(p_slug,p_session_hash,'get','{}'::jsonb);
  INSERT INTO platform_private.requests(request_id,actor,operation,payload_hash,result)
   VALUES(req,actor,'root_closed_frontdesk_line',h,result);
  INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
   VALUES(actor,t.id,'ROOT_FRONTDESK_LINE_DRAFT_DISCARDED','{}');
  RETURN result;
 END IF;
 login:=p_input->>'loginChannelId';liff:=p_input->>'liffId';msg:=p_input->>'messagingChannelId';oa:=p_input->>'oaId';
 IF coalesce(login,'') !~ '^[0-9]{5,30}$' OR coalesce(liff,'') !~ '^[0-9]{5,30}-[A-Za-z0-9_-]+$' OR split_part(liff,'-',1)<>login
  OR jsonb_typeof(p_input->'enabled') IS DISTINCT FROM 'boolean' THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 enabled:=(p_input->>'enabled')::boolean;
 cfg:=platform_private.root_frontdesk_line_base(t.module_line);
 SELECT version INTO route_version FROM platform_private.frontdesk_notification_source WHERE tenant_id=t.id;
 SELECT * INTO old FROM platform_private.root_frontdesk_line_drafts WHERE tenant_id=t.id;
 mode:=CASE p_action WHEN 'line.default.save' THEN 'default' WHEN 'line.borrowed.save' THEN 'borrowed' ELSE 'custom' END;
 IF mode IN ('default','borrowed') THEN
  IF platform_private.is_merchant_frontdesk_shared_source(t.id) THEN RAISE EXCEPTION 'FRONTDESK_SHARED_SOURCE_REQUIRES_CUSTOM'; END IF;
  IF cfg->>'loginChannelId' IS NOT NULL AND cfg->>'loginChannelId'<>login THEN RAISE EXCEPTION 'PLATFORM_IMMUTABLE_IDENTITY'; END IF;
  IF mode='default' THEN
   SELECT * INTO STRICT d FROM platform_private.default_frontdesk_notification WHERE singleton FOR SHARE;
   IF enabled AND NOT d.enabled THEN RAISE EXCEPTION 'FRONTDESK_DEFAULT_NOT_CONFIGURED'; END IF;
  ELSE
   source_id:=(p_input->>'sourceTenantId')::uuid;
   IF enabled THEN
    PERFORM 1 FROM platform_private.frontdesk_notification_shares
     WHERE source_tenant_id=source_id AND recipient_tenant_id=t.id AND active FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'FRONTDESK_SHARE_UNAVAILABLE'; END IF;
    source_key:=platform_private.frontdesk_borrowable_route(source_id,t.id)->>'key';
    IF source_key IS NULL THEN RAISE EXCEPTION 'FRONTDESK_SHARE_UNAVAILABLE'; END IF;
   ELSIF NOT EXISTS(SELECT 1 FROM platform_private.frontdesk_notification_source n
     WHERE n.tenant_id=t.id AND n.mode='borrowed' AND n.source_tenant_id IS NOT DISTINCT FROM source_id)
   THEN RAISE EXCEPTION 'FRONTDESK_SHARE_UNAVAILABLE'; END IF;
  END IF;
  INSERT INTO platform_private.root_frontdesk_line_drafts(tenant_id,base,version,settings,mode,source_base_version,default_identity_version,
    borrowed_source_id,borrowed_source_key,actor,request_id,payload_hash)
   VALUES(t.id,cfg,platform_private.root_frontdesk_pending_version(t)+1,
    jsonb_build_object('loginChannelId',login,'liffId',liff,'enabled',enabled),mode,route_version,d.identity_version,
    source_id,source_key,actor,req,p_input->>'payloadHash')
   ON CONFLICT(tenant_id) DO UPDATE SET base=excluded.base,version=excluded.version,settings=excluded.settings,mode=excluded.mode,
    source_base_version=excluded.source_base_version,default_identity_version=excluded.default_identity_version,
    borrowed_source_id=excluded.borrowed_source_id,borrowed_source_key=excluded.borrowed_source_key,
    envelope=NULL,actor=excluded.actor,request_id=excluded.request_id,payload_hash=excluded.payload_hash;
 ELSE
  IF coalesce(msg,'') !~ '^[0-9]{5,30}$' OR jsonb_typeof(p_input->'sharedNotificationOnly') IS DISTINCT FROM 'boolean'
  THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
  IF jsonb_typeof(p_input->'envelope')='object' THEN
   enc:=p_input->'envelope';
   IF coalesce(oa,'') !~ '^@[A-Za-z0-9._-]{3,40}$' OR enc->'version' IS DISTINCT FROM '1'::jsonb
    OR coalesce(enc->>'iv','') !~ '^[A-Za-z0-9+/]{16}$'
    OR length(coalesce(enc->>'data','')) NOT BETWEEN 41 AND 10000
    OR coalesce(enc->>'data','') !~ '^[A-Za-z0-9+/]+={0,2}$'
   THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
  ELSIF old.envelope IS NOT NULL AND old.settings->>'messagingChannelId'=msg THEN
   enc:=old.envelope;oa:=old.settings->>'oaId';
  ELSIF cfg->>'messagingChannelId'=msg AND (NOT enabled OR (cfg->>'loginChannelId'=login AND EXISTS (
   SELECT 1 FROM platform_private.module_notification_routes n WHERE n.tenant_id=t.id AND n.feature='booking'
    AND n.purpose='frontdesk' AND n.mode='custom' AND n.channel_id=msg AND n.envelope IS NOT NULL AND n.verified_at IS NOT NULL
  ))) THEN
   oa:=cfg->>'oaId';
  ELSE
   RAISE EXCEPTION 'PLATFORM_CREDENTIALS_REQUIRED';
  END IF;
  INSERT INTO platform_private.root_frontdesk_line_drafts(tenant_id,base,version,settings,envelope,actor,request_id,payload_hash,source_base_version)
   VALUES(t.id,cfg,platform_private.root_frontdesk_pending_version(t)+1,jsonb_build_object('loginChannelId',login,
    'liffId',liff,'messagingChannelId',msg,'oaId',oa,'enabled',enabled,'sharedNotificationOnly',p_input->'sharedNotificationOnly'),
    enc,actor,req,p_input->>'payloadHash',route_version)
   ON CONFLICT(tenant_id) DO UPDATE SET base=excluded.base,version=excluded.version,settings=excluded.settings,envelope=excluded.envelope,
    mode='custom',source_base_version=excluded.source_base_version,default_identity_version=NULL,borrowed_source_id=NULL,borrowed_source_key=NULL,
    actor=excluded.actor,request_id=excluded.request_id,payload_hash=excluded.payload_hash;
 END IF;
 result:=public.platform_root_closed_frontdesk_preferences(p_slug,p_session_hash,'get','{}'::jsonb);
 INSERT INTO platform_private.requests(request_id,actor,operation,payload_hash,result) VALUES(req,actor,'root_closed_frontdesk_line',h,result);
 INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
  VALUES(actor,t.id,'ROOT_FRONTDESK_LINE_DRAFT_SAVED',jsonb_build_object('mode',mode));
 RETURN result;
END $fn$;
REVOKE ALL ON FUNCTION public.platform_root_closed_frontdesk_line(text,text,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_root_closed_frontdesk_line(text,text,text,jsonb) TO service_role;

CREATE FUNCTION platform_private.activate_root_frontdesk_line()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE draft platform_private.root_frontdesk_line_drafts; t platform_private.tenants; input jsonb; route_version integer; d platform_private.default_frontdesk_notification; source_key text;
BEGIN
 SELECT * INTO draft FROM platform_private.root_frontdesk_line_drafts WHERE tenant_id=NEW.id;
 IF NOT FOUND THEN RETURN NEW; END IF;
 IF draft.mode='discarded' THEN
  UPDATE platform_private.tenants SET version=greatest(version,draft.version+1) WHERE id=NEW.id AND version<=draft.version;
  DELETE FROM platform_private.root_frontdesk_line_drafts WHERE tenant_id=NEW.id;
  RETURN NEW;
 END IF;
 SELECT * INTO STRICT t FROM platform_private.tenants WHERE id=NEW.id;
 SELECT version INTO route_version FROM platform_private.frontdesk_notification_source WHERE tenant_id=t.id;
 IF platform_private.root_frontdesk_line_base(t.module_line) IS DISTINCT FROM draft.base
  OR route_version IS DISTINCT FROM draft.source_base_version THEN RAISE EXCEPTION 'FRONTDESK_LINE_DRAFT_CONFLICT'; END IF;
 -- Canonical line validation and proof revocation run at activation, not staging.
 -- Use a new internal replay identity, since the original request belongs to the draft.
 input:=draft.settings||jsonb_build_object('requestId',gen_random_uuid(),'expectedVersion',t.version,
  'payloadHash',draft.payload_hash,'envelope',draft.envelope);
 IF draft.mode='default' THEN
  IF platform_private.is_merchant_frontdesk_shared_source(t.id) THEN RAISE EXCEPTION 'FRONTDESK_SHARED_SOURCE_REQUIRES_CUSTOM'; END IF;
  SELECT * INTO STRICT d FROM platform_private.default_frontdesk_notification WHERE singleton FOR SHARE;
  IF (draft.settings->>'enabled')::boolean AND NOT d.enabled THEN RAISE EXCEPTION 'FRONTDESK_DEFAULT_NOT_CONFIGURED'; END IF;
  IF d.identity_version IS DISTINCT FROM draft.default_identity_version THEN RAISE EXCEPTION 'FRONTDESK_LINE_DRAFT_CONFLICT'; END IF;
  PERFORM platform_private.root_frontdesk_default_transaction(draft.actor,t.id,NULL,t.version,
   (input->>'requestId')::uuid,draft.payload_hash,input->>'loginChannelId',input->>'liffId',(input->>'enabled')::boolean);
 ELSIF draft.mode='borrowed' THEN
  IF platform_private.is_merchant_frontdesk_shared_source(t.id) THEN RAISE EXCEPTION 'FRONTDESK_SHARED_SOURCE_REQUIRES_CUSTOM'; END IF;
  IF (input->>'enabled')::boolean THEN
   -- A closed recipient cannot grant itself consent; keep the donor route
   -- identity and the existing grant stable while the canonical opt-in runs.
   BEGIN
    PERFORM 1 FROM platform_private.tenants WHERE id=draft.borrowed_source_id FOR SHARE NOWAIT;
   EXCEPTION WHEN lock_not_available THEN RAISE EXCEPTION 'FRONTDESK_LINE_DRAFT_CONFLICT'; END;
   PERFORM 1 FROM platform_private.frontdesk_notification_shares
    WHERE source_tenant_id=draft.borrowed_source_id AND recipient_tenant_id=t.id AND active FOR SHARE;
   IF NOT FOUND THEN RAISE EXCEPTION 'FRONTDESK_SHARE_UNAVAILABLE'; END IF;
   source_key:=platform_private.frontdesk_borrowable_route(draft.borrowed_source_id,t.id)->>'key';
   IF source_key IS NULL THEN RAISE EXCEPTION 'FRONTDESK_SHARE_UNAVAILABLE'; END IF;
   IF source_key IS DISTINCT FROM draft.borrowed_source_key THEN RAISE EXCEPTION 'FRONTDESK_LINE_DRAFT_CONFLICT'; END IF;
  END IF;
  PERFORM platform_private.root_frontdesk_borrowed_transaction(draft.actor,t.id,NULL,t.version,
   (input->>'requestId')::uuid,draft.payload_hash,input->>'loginChannelId',input->>'liffId',(input->>'enabled')::boolean,draft.borrowed_source_id);
 ELSE
  PERFORM platform_private.root_frontdesk_line_transaction(draft.actor,t.id,NULL,'settings.save',input);
 END IF;
 UPDATE platform_private.tenants SET version=greatest(version,draft.version+1) WHERE id=t.id AND version<=draft.version;
 DELETE FROM platform_private.root_frontdesk_line_drafts WHERE tenant_id=t.id;
 INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
  VALUES(draft.actor,t.id,'ROOT_FRONTDESK_LINE_DRAFT_ACTIVATED',jsonb_build_object('mode',draft.mode));
 RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION platform_private.activate_root_frontdesk_line() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER apply_root_frontdesk_verified_line_on_activation AFTER UPDATE OF features ON platform_private.tenants FOR EACH ROW
 WHEN ((OLD.features->'booking' IS DISTINCT FROM 'true'::jsonb OR OLD.features->'frontdesk' IS DISTINCT FROM 'true'::jsonb)
  AND NEW.features->'booking'='true'::jsonb AND NEW.features->'frontdesk'='true'::jsonb)
 EXECUTE FUNCTION platform_private.activate_root_frontdesk_line();

DO $patch$
DECLARE definition text;
BEGIN
 definition:=pg_get_functiondef('public.platform_root_closed_frontdesk_preferences(text,text,text,jsonb)'::regprocedure);
 IF position('coalesce(draft.version,t.version)' IN definition)=0 OR position(' IF p_action<>''get'' THEN'||chr(10)||'  INSERT INTO platform_private.requests' IN definition)=0
 THEN RAISE EXCEPTION 'ROOT_PRECONFIGURE_FRONTDESK_LINE_VERSION_CONTRACT_CHANGED'; END IF;
 definition:=replace(definition,'coalesce(draft.version,t.version)','platform_private.root_frontdesk_pending_version(t)');
 EXECUTE replace(definition,' IF p_action<>''get'' THEN'||chr(10)||'  INSERT INTO platform_private.requests',
  ' result:=platform_private.root_closed_frontdesk_with_line(t,result);'||chr(10)||' IF p_action<>''get'' THEN'||chr(10)||'  INSERT INTO platform_private.requests');
END $patch$;
NOTIFY pgrst,'reload schema';

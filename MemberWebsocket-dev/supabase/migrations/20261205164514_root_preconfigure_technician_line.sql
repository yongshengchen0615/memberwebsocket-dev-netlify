-- An unopened technician route must not revoke existing technician identities,
-- expose credentials or switch historical notification routing.
CREATE TABLE platform_private.root_technician_line_drafts(
 tenant_id uuid PRIMARY KEY REFERENCES platform_private.tenants(id) ON DELETE CASCADE,
 base_version integer NOT NULL CHECK(base_version>=1),
 version integer NOT NULL CHECK(version>base_version),
 settings jsonb NOT NULL,
 envelope jsonb,
 bot_user_id text,
 updated_by text NOT NULL,
 CHECK((envelope IS NULL)=(bot_user_id IS NULL))
);
ALTER TABLE platform_private.root_technician_line_drafts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON platform_private.root_technician_line_drafts FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION platform_private.root_closed_technician_line(
 t platform_private.tenants,p_actor text,p_expires timestamptz,p_action text,p_input jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE live platform_private.technician_routes; draft platform_private.root_technician_line_drafts;
 v integer; next_cfg jsonb; enc jsonb; bot text; login text; msg text; liff text; oa text;
BEGIN
 IF (t.features->'booking'='true'::jsonb AND t.features->'technician' IS DISTINCT FROM 'false'::jsonb)
 OR p_action IS NULL OR p_action NOT IN ('get','settings.save') THEN RAISE EXCEPTION 'TECHNICIAN_UNAVAILABLE'; END IF;
 SELECT * INTO live FROM platform_private.technician_routes WHERE tenant_id=t.id;
 v:=coalesce((live.config->>'revision')::integer,1);
 SELECT * INTO draft FROM platform_private.root_technician_line_drafts WHERE tenant_id=t.id;
 IF p_action='settings.save' THEN
  IF p_expires<=clock_timestamp() THEN RAISE EXCEPTION 'WORKBENCH_SESSION_INVALID'; END IF;
  IF p_input->'expectedVersion' IS DISTINCT FROM to_jsonb(coalesce(draft.version,v)) THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
  login:=btrim(coalesce(p_input#>>'{settings,loginChannelId}','')); msg:=btrim(coalesce(p_input#>>'{settings,messagingChannelId}',''));
  liff:=btrim(coalesce(p_input#>>'{settings,liffId}',''));
  oa:=coalesce(nullif(btrim(p_input#>>'{settings,oaId}'),''),draft.settings->>'oaId',live.config->>'oaId','');
  IF jsonb_typeof(p_input#>'{settings,enabled}') IS DISTINCT FROM 'boolean'
   OR login !~ '^[0-9]{5,30}$' OR msg !~ '^[0-9]{5,30}$' OR login=msg
   OR liff !~ '^[0-9]{5,30}-[A-Za-z0-9_-]{1,80}$' OR split_part(liff,'-',1)<>login
   OR oa !~ '^@[a-zA-Z0-9_.-]{2,80}$' THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
  IF p_input ? 'envelope' THEN
   enc:=p_input->'envelope';bot:=p_input->>'botUserId';
   IF jsonb_typeof(enc) IS DISTINCT FROM 'object' OR enc->'version' IS DISTINCT FROM '1'::jsonb
    OR coalesce(enc->>'iv','') !~ '^[A-Za-z0-9+/]{16}$'
    OR length(coalesce(enc->>'data','')) NOT BETWEEN 41 AND 4096
    OR coalesce(enc->>'data','') !~ '^[A-Za-z0-9+/]+={0,2}$'
    OR coalesce(bot,'') !~ '^U[0-9a-f]{32}$' THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
  ELSIF draft.envelope IS NOT NULL AND draft.settings->>'messagingChannelId'=msg AND draft.settings->>'oaId'=oa THEN
   enc:=draft.envelope;bot:=draft.bot_user_id;
  ELSIF live.envelope IS NULL OR live.messaging_channel_id IS DISTINCT FROM msg OR live.config->>'oaId' IS DISTINCT FROM oa THEN
   RAISE EXCEPTION 'TECHNICIAN_OA_REQUIRED';
  END IF;
  IF EXISTS (SELECT 1 FROM platform_private.technician_routes WHERE tenant_id<>t.id AND messaging_channel_id=msg)
  THEN RAISE EXCEPTION 'TECHNICIAN_CHANNEL_CONFLICT'; END IF;
  next_cfg:=jsonb_build_object('enabled',p_input#>'{settings,enabled}','liffId',liff,'loginChannelId',login,
   'messagingChannelId',msg,'oaId',oa);
  INSERT INTO platform_private.root_technician_line_drafts(tenant_id,base_version,version,settings,envelope,bot_user_id,updated_by)
   VALUES(t.id,v,greatest(v,coalesce(draft.version,v))+1,next_cfg,enc,bot,p_actor)
   ON CONFLICT(tenant_id) DO UPDATE SET base_version=excluded.base_version,version=excluded.version,
    settings=excluded.settings,envelope=excluded.envelope,bot_user_id=excluded.bot_user_id,updated_by=excluded.updated_by
   RETURNING * INTO draft;
  INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
   VALUES(p_actor,t.id,'ROOT_TECHNICIAN_LINE_DRAFT_SAVED',jsonb_build_object('version',draft.version));
 END IF;
 next_cfg:=coalesce(draft.settings,live.config);
 RETURN jsonb_build_object('business',t.slug,'version',coalesce(draft.version,v),'pendingActivation',true,'canEditSettings',true,
  'technician',jsonb_build_object('enabled',coalesce(next_cfg->'enabled'='true'::jsonb,false),'liffId',next_cfg->>'liffId',
   'loginChannelId',next_cfg->>'loginChannelId','messagingChannelId',next_cfg->>'messagingChannelId','oaId',next_cfg->>'oaId',
   'hasChannelAccessToken',draft.envelope IS NOT NULL OR (live.envelope IS NOT NULL
    AND coalesce(next_cfg->>'messagingChannelId'=live.messaging_channel_id,false))));
END $fn$;
REVOKE ALL ON FUNCTION platform_private.root_closed_technician_line(platform_private.tenants,text,timestamptz,text,jsonb)
 FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION platform_private.activate_root_technician_line()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE draft platform_private.root_technician_line_drafts; input jsonb;
BEGIN
 SELECT * INTO draft FROM platform_private.root_technician_line_drafts WHERE tenant_id=NEW.id;
 IF NOT FOUND THEN RETURN NEW; END IF;
 IF NEW.runtime_schema IS DISTINCT FROM ('business_'||replace(NEW.id::text,'-','')) THEN RAISE EXCEPTION 'BUSINESS_FORBIDDEN'; END IF;
 input:=jsonb_build_object('expectedVersion',draft.base_version,'settings',draft.settings);
 IF draft.envelope IS NOT NULL THEN input:=input||jsonb_build_object('envelope',draft.envelope,'botUserId',draft.bot_user_id); END IF;
 -- This is the canonical route write. Identity changes and suspension are
 -- applied only now, in the same activation transaction.
 PERFORM platform_private.root_technician_line_apply(NEW,draft.updated_by,input);
 UPDATE platform_private.technician_routes SET config=jsonb_set(config,'{revision}',to_jsonb(draft.version+1))
  WHERE tenant_id=NEW.id;
 DELETE FROM platform_private.root_technician_line_drafts WHERE tenant_id=NEW.id;
 INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
  VALUES(NEW.updated_by,NEW.id,'ROOT_TECHNICIAN_LINE_DRAFT_ACTIVATED',jsonb_build_object('version',draft.version+1));
 RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION platform_private.activate_root_technician_line() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER apply_root_technician_line_on_activation AFTER UPDATE OF features ON platform_private.tenants FOR EACH ROW
 WHEN ((OLD.features->'booking' IS DISTINCT FROM 'true'::jsonb OR OLD.features->'technician'='false'::jsonb)
  AND NEW.features->'booking'='true'::jsonb AND NEW.features->'technician' IS DISTINCT FROM 'false'::jsonb)
 EXECUTE FUNCTION platform_private.activate_root_technician_line();

DO $patch$
DECLARE definition text; anchor text:=$old$ IF t.features->'booking'$old$;
BEGIN
 definition:=pg_get_functiondef('public.platform_root_native_technician_line(text,text,text,jsonb)'::regprocedure);
 IF length(definition)-length(replace(definition,anchor,''))<>length(anchor)
 THEN RAISE EXCEPTION 'ROOT_PRECONFIGURE_TECHNICIAN_LINE_CONTRACT_CHANGED'; END IF;
 EXECUTE replace(definition,anchor,$new$ IF (t.features->'booking' IS DISTINCT FROM 'true'::jsonb OR t.features->'technician'='false'::jsonb)
  AND t.runtime_schema=('business_'||replace(t.id::text,'-',''))
 THEN RETURN platform_private.root_closed_technician_line(t,a->>'actor',(a->>'sessionExpiresAt')::timestamptz,p_action,p_input); END IF;
 IF t.features->'booking'$new$);
END $patch$;
NOTIFY pgrst,'reload schema';

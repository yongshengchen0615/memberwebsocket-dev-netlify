-- Fixed and birthday definitions are private before acceptance of the feature.
-- Neither the staging nor the activation transaction executes the issuer.
CREATE FUNCTION platform_private.validate_root_fixed_ticket_payload(p_settings jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SET search_path='' AS $validate$
DECLARE def jsonb;
 keys constant text[]:=ARRAY['definition','scheduleType','scheduleMonth','scheduleDay','scheduleWeekday','expiryMode','expiryDate',
  'expiryDays','accent','allowedTierKeys','quota','notifyLine','notifyTime','calendarEnabled'];
 schedule text; expiry text; expiry_at date; key text; limit_value int; schedule_month int;
 schedule_day int; weekday int; expiry_days int; capacity int; notify_at time; show_calendar boolean;
BEGIN
 IF jsonb_typeof(p_settings) IS DISTINCT FROM 'object' OR NOT p_settings ?& keys OR p_settings-keys<>'{}'::jsonb
    OR jsonb_typeof(p_settings->'definition') IS DISTINCT FROM 'object'
    OR p_settings->'definition' ?| ARRAY['ticketType','prizes']
    OR jsonb_typeof(p_settings->'scheduleType') IS DISTINCT FROM 'string'
    OR jsonb_typeof(p_settings->'expiryMode') IS DISTINCT FROM 'string'
    OR jsonb_typeof(p_settings->'accent') IS DISTINCT FROM 'string' OR p_settings->>'accent' !~ '^#[0-9a-fA-F]{6}$'
    OR jsonb_typeof(p_settings->'notifyLine') IS DISTINCT FROM 'boolean'
    OR jsonb_typeof(p_settings->'calendarEnabled') IS DISTINCT FROM 'boolean'
    OR jsonb_typeof(p_settings->'allowedTierKeys') IS DISTINCT FROM 'array'
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 def:=platform_private.normalize_root_ticket_definition((p_settings->'definition')||'{"ticketType":"coupon","prizes":[]}'::jsonb);
 IF jsonb_array_length(p_settings->'allowedTierKeys') NOT BETWEEN 1 AND 4
    OR EXISTS(SELECT 1 FROM jsonb_array_elements_text(p_settings->'allowedTierKeys') a(x)
       WHERE x IS NULL OR x NOT IN ('general','silver','gold','platinum'))
    OR jsonb_array_length(p_settings->'allowedTierKeys')<>(SELECT count(DISTINCT x) FROM jsonb_array_elements_text(p_settings->'allowedTierKeys') a(x))
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 FOREACH key IN ARRAY ARRAY['scheduleMonth','scheduleDay','scheduleWeekday','expiryDays','quota'] LOOP
    limit_value:=CASE key WHEN 'scheduleMonth' THEN 12 WHEN 'scheduleDay' THEN 31 WHEN 'scheduleWeekday' THEN 7 WHEN 'expiryDays' THEN 3650 ELSE 1000000 END;
    IF p_settings->key='null'::jsonb AND key<>'quota' THEN CONTINUE; END IF;
    IF jsonb_typeof(p_settings->key)<>'number' OR p_settings->>key !~ '^(0|[1-9][0-9]{0,6})$'
       THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
    IF (p_settings->>key)::int NOT BETWEEN (CASE key WHEN 'quota' THEN 0 ELSE 1 END) AND limit_value
       THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 END LOOP;
 schedule:=p_settings->>'scheduleType'; expiry:=p_settings->>'expiryMode';
 schedule_month:=(p_settings->>'scheduleMonth')::int; schedule_day:=(p_settings->>'scheduleDay')::int;
 weekday:=(p_settings->>'scheduleWeekday')::int; expiry_days:=(p_settings->>'expiryDays')::int; capacity:=(p_settings->>'quota')::int;
 show_calendar:=(p_settings->>'calendarEnabled')::boolean;
 IF schedule NOT IN ('birthday_month','yearly','monthly','weekly')
    OR (schedule='yearly')<>(schedule_month IS NOT NULL)
    OR (schedule IN ('yearly','monthly'))<>(schedule_day IS NOT NULL)
    OR (schedule='weekly')<>(weekday IS NOT NULL)
    OR expiry NOT IN ('month_end','week_end','days_after_issue','fixed_date')
    OR (expiry='days_after_issue')<>(expiry_days IS NOT NULL)
    OR (expiry='fixed_date')<>(p_settings->>'expiryDate' IS NOT NULL)
    OR (p_settings->>'expiryDate' IS NOT NULL AND p_settings->>'expiryDate'!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}$')
    OR (p_settings->>'notifyTime' IS NOT NULL AND p_settings->>'notifyTime'!~'^([01][0-9]|2[0-3]):[0-5][0-9]$')
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 BEGIN expiry_at:=(p_settings->>'expiryDate')::date;notify_at:=(p_settings->>'notifyTime')::time;
 EXCEPTION WHEN invalid_datetime_format OR datetime_field_overflow THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END;

 RETURN jsonb_build_object('definition',def,'schedule',schedule,'expiry',expiry,'expiryAt',expiry_at,
  'scheduleMonth',schedule_month,'scheduleDay',schedule_day,'weekday',weekday,'expiryDays',expiry_days,
  'capacity',capacity,'notifyAt',notify_at,'showCalendar',show_calendar);
END $validate$;
REVOKE ALL ON FUNCTION platform_private.validate_root_fixed_ticket_payload(jsonb) FROM PUBLIC,anon,authenticated,service_role;

DO $patch$
DECLARE src text; first_pos int; end_pos int;
 anchor constant text:='    OR jsonb_typeof(p_settings) IS DISTINCT FROM ''object''';
BEGIN
 src:=pg_get_functiondef('public.platform_root_merchant_fixed_ticket_settings(text,text,timestamptz,text,timestamptz,uuid,text,jsonb)'::regprocedure);
 first_pos:=strpos(src,anchor);
 end_pos:=strpos(src,' PERFORM pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));');
 IF first_pos<1 OR end_pos<=first_pos THEN RAISE EXCEPTION 'ROOT_FIXED_SETTINGS_CONTRACT_CHANGED'; END IF;
 src:=overlay(src placing $body$
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 validated:=platform_private.validate_root_fixed_ticket_payload(p_settings);def:=validated->'definition';
 schedule:=validated->>'schedule';expiry:=validated->>'expiry';expiry_at:=(validated->>'expiryAt')::date;
 schedule_month:=(validated->>'scheduleMonth')::int;schedule_day:=(validated->>'scheduleDay')::int;
 weekday:=(validated->>'weekday')::int;expiry_days:=(validated->>'expiryDays')::int;
 capacity:=(validated->>'capacity')::int;notify_at:=(validated->>'notifyAt')::time;
 show_calendar:=(validated->>'showCalendar')::boolean;
$body$ from first_pos for end_pos-first_pos);
 EXECUTE replace(src,' h text; saved text;',' validated jsonb; h text; saved text;');
END $patch$;

CREATE TABLE platform_private.root_fixed_ticket_drafts(
 tenant_id uuid NOT NULL REFERENCES platform_private.tenants(id) ON DELETE CASCADE,
 draft_id text NOT NULL CHECK(draft_id~'^[A-Za-z0-9_-]{1,120}$'),
 base_version timestamptz,
 CHECK(base_version IS NOT NULL OR draft_id~'^FT-DRAFT-[a-f0-9]{32}$'),
 actor text NOT NULL,
 issued_at timestamptz NOT NULL,
 publish_request_id uuid NOT NULL UNIQUE,
 settings jsonb NOT NULL,
 projection jsonb NOT NULL,
 version timestamptz NOT NULL,
 PRIMARY KEY(tenant_id,draft_id)
);
ALTER TABLE platform_private.root_fixed_ticket_drafts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON platform_private.root_fixed_ticket_drafts FROM PUBLIC,anon,authenticated,service_role;

-- Store only the deferred choice and exact published version. This is not
-- a worker or a ticket/calendar job, and is inaccessible to API roles.
CREATE TABLE platform_private.root_fixed_ticket_calendar_drafts(
 tenant_id uuid NOT NULL REFERENCES platform_private.tenants(id) ON DELETE CASCADE,
 template_id text NOT NULL,
 actor text NOT NULL,
 issued_at timestamptz NOT NULL,
 base_version timestamptz NOT NULL,
 enabled boolean NOT NULL,
 PRIMARY KEY(tenant_id,template_id)
);
ALTER TABLE platform_private.root_fixed_ticket_calendar_drafts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE platform_private.root_fixed_ticket_calendar_drafts FROM PUBLIC,anon,authenticated,service_role;

-- Project template settings only, never issued grants, birthdays of individual
-- members, or current jobs.
CREATE FUNCTION platform_private.root_closed_fixed_ticket_templates(p_profile text,p_tenant uuid,p_id text DEFAULT NULL)
 RETURNS SETOF jsonb LANGUAGE plpgsql STABLE SET search_path='' AS $templates$
BEGIN
 RETURN QUERY EXECUTE format($read$
  SELECT jsonb_build_object('id',f.fixed_ticket_id,'updatedAt',f.updated_at,
   'definition',jsonb_build_object('title',f.title,'description',f.description,'usageMethod',f.usage_method,
    'usageInstructions',f.usage_instructions,'status',f.status,'redemptionLocations',f.redemption_locations,'requiresLocation',f.requires_location),
   'scheduleType',f.schedule_type,'scheduleMonth',f.schedule_month,'scheduleDay',f.schedule_day,'scheduleWeekday',f.schedule_weekday,
   'expiryMode',f.expiry_mode,'expiryDate',f.expiry_date,'expiryDays',f.expiry_days,'quota',f.quota,'accent',f.accent,
   'allowedTierKeys',f.allowed_tier_keys,'notifyLine',f.notify_line,'notifyTime',to_char(f.notify_time,'HH24:MI'),
   'calendarEnabled',coalesce(cl.enabled,f.calendar_enabled),'existingDefinition',true)
   FROM %I.fixed_ticket_templates f
   LEFT JOIN platform_private.root_fixed_ticket_calendar_drafts cl
    ON cl.tenant_id=$2 AND cl.template_id=f.fixed_ticket_id AND cl.base_version=f.updated_at
   WHERE f.deleted_at IS NULL AND ($1 IS NULL OR f.fixed_ticket_id=$1)
 $read$,p_profile) USING p_id,p_tenant;
END $templates$;
REVOKE ALL ON FUNCTION platform_private.root_closed_fixed_ticket_templates(text,uuid,text) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION platform_private.root_closed_fixed_ticket(t platform_private.tenants,a jsonb,p_action text,p_input jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SET search_path='' AS $draft$
DECLARE d platform_private.root_fixed_ticket_drafts; prior platform_private.requests;
 id text; v timestamptz; official_version timestamptz; official jsonb; req uuid; hash text; settings jsonb; norm jsonb; kind text; drafts jsonb; result jsonb:='{}';
BEGIN
 IF t.features->'events'='true'::jsonb OR p_action NOT IN ('admin.fixed-tickets.save','admin.fixed-tickets.list','admin.fixed-tickets.delete')
 THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;
 IF p_action<>'admin.fixed-tickets.list' AND (a->>'sessionExpiresAt')::timestamptz<=clock_timestamp()
 THEN RAISE EXCEPTION 'WORKBENCH_SESSION_INVALID'; END IF;
 id:=p_input->>'id';
 IF p_action='admin.fixed-tickets.delete' THEN
  DELETE FROM platform_private.root_fixed_ticket_drafts
   WHERE tenant_id=t.id AND draft_id=id AND version=(p_input->>'expectedUpdatedAt')::timestamptz RETURNING * INTO d;
  IF NOT FOUND THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
  INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
   VALUES(a->>'actor',t.id,'ROOT_FIXED_TICKET_DRAFT_DISCARDED',jsonb_build_object('draftId',id));
  result:=jsonb_build_object('deleted',true,'fixedTicketId',id,'draftOnly',true,'restoredExisting',d.base_version IS NOT NULL);
 ELSIF p_action='admin.fixed-tickets.save' THEN
  req:=(p_input->>'requestId')::uuid;
  IF req IS NULL OR coalesce(p_input->>'payloadHash','')!~'^[a-f0-9]{64}$'
   THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
  hash:=encode(sha256(convert_to(t.id::text||':'||(p_input->>'payloadHash'),'UTF8')),'hex');
  PERFORM pg_advisory_xact_lock(hashtextextended(req::text,0));
  SELECT * INTO prior FROM platform_private.requests WHERE request_id=req;
  IF FOUND THEN
   IF prior.actor IS DISTINCT FROM a->>'actor' OR prior.operation<>'root_fixed_ticket_draft' OR prior.payload_hash IS DISTINCT FROM hash
    THEN RAISE EXCEPTION 'PLATFORM_REQUEST_CONFLICT'; END IF;
   RETURN prior.result;
  END IF;
  IF id IS NOT NULL THEN
   IF id!~'^[A-Za-z0-9_-]{1,120}$' THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
   SELECT * INTO d FROM platform_private.root_fixed_ticket_drafts WHERE tenant_id=t.id AND draft_id=id;
   IF NOT FOUND OR d.base_version IS NOT NULL THEN
    EXECUTE format('SELECT updated_at FROM %I.fixed_ticket_templates WHERE fixed_ticket_id=$1 AND deleted_at IS NULL FOR UPDATE',
      t.runtime_schema) INTO official_version USING id;
    IF official_version IS NULL OR (d.base_version IS NOT NULL AND d.base_version IS DISTINCT FROM official_version)
     THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
    SELECT projected INTO STRICT official FROM platform_private.root_closed_fixed_ticket_templates(t.runtime_schema,t.id,id) projected;
   END IF;
   IF coalesce(d.version,official_version) IS DISTINCT FROM (p_input->>'expectedUpdatedAt')::timestamptz
    THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
  ELSIF p_input->>'expectedUpdatedAt' IS NOT NULL THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
  settings:=p_input->'settings';
  IF jsonb_typeof(settings) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
  IF t.entitlements->'membershipTierEnabled'='false'::jsonb THEN
   settings:=jsonb_set(settings,'{allowedTierKeys}',coalesce(official->'allowedTierKeys',d.settings->'allowedTierKeys','["general","silver","gold","platinum"]'));
  END IF;
  norm:=platform_private.validate_root_fixed_ticket_payload(settings);
  IF (norm->>'expiryAt')::date<(clock_timestamp() AT TIME ZONE 'Asia/Taipei')::date
    AND (norm#>>'{definition,status}'='active' OR (norm->>'expiryAt')::date IS DISTINCT FROM (official->>'expiryDate')::date)
   THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
  kind:=CASE norm->>'schedule' WHEN 'birthday_month' THEN 'birthday' ELSE 'fixed' END;
  IF NOT platform_private.activity_ticket_type_enabled(t.runtime_schema,kind)
    AND (norm->>'schedule' IS DISTINCT FROM official->>'scheduleType'
      OR (norm#>>'{definition,status}'='active' AND official#>>'{definition,status}' IS DISTINCT FROM 'active'))
   THEN RAISE EXCEPTION 'EVENT_TICKET_TYPE_DISABLED'; END IF;
  id:=coalesce(id,'FT-DRAFT-'||replace(gen_random_uuid()::text,'-',''));
  v:=greatest(clock_timestamp(),coalesce(d.version,official_version)+interval '1 microsecond');
  INSERT INTO platform_private.root_fixed_ticket_drafts(tenant_id,draft_id,base_version,actor,issued_at,publish_request_id,settings,projection,version)
   VALUES(t.id,id,official_version,a->>'actor',(a->>'issuedAt')::timestamptz,gen_random_uuid(),settings,
    settings||jsonb_build_object('id',id,'updatedAt',v,'definition',norm->'definition',
      'existingDefinition',official_version IS NOT NULL,'hasPendingDefinition',true),v)
  ON CONFLICT(tenant_id,draft_id) DO UPDATE SET actor=excluded.actor,issued_at=excluded.issued_at,
   settings=excluded.settings,projection=excluded.projection,version=excluded.version;
  INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
   VALUES(a->>'actor',t.id,'ROOT_FIXED_TICKET_DRAFT_STAGED',jsonb_build_object('draftId',id));
  result:=jsonb_build_object('savedId',id);
 END IF;
 WITH saved_drafts AS (
  SELECT draft_id,projection FROM platform_private.root_fixed_ticket_drafts WHERE tenant_id=t.id
 ), combined AS (
  SELECT projection AS offer FROM saved_drafts
  UNION ALL
  SELECT projection FROM platform_private.root_closed_fixed_ticket_templates(t.runtime_schema,t.id) projection
   WHERE NOT EXISTS(SELECT 1 FROM saved_drafts WHERE draft_id=projection->>'id')
 )
 SELECT coalesce(jsonb_agg(offer ORDER BY offer#>>'{definition,title}',offer->>'id'),'[]') INTO drafts FROM combined;
 result:=result||jsonb_build_object('templates',drafts,'pendingActivation',true);
 IF req IS NOT NULL THEN
  INSERT INTO platform_private.requests(request_id,actor,operation,payload_hash,result)
   VALUES(req,a->>'actor','root_fixed_ticket_draft',hash,result);
 END IF;
 RETURN result;
END $draft$;
REVOKE ALL ON FUNCTION platform_private.root_closed_fixed_ticket(platform_private.tenants,jsonb,text,jsonb)
 FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION platform_private.apply_root_fixed_ticket_drafts() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $apply$
DECLARE d platform_private.root_fixed_ticket_drafts; link platform_private.root_fixed_ticket_calendar_drafts;
 published jsonb; staged_settings jsonb; saved_id text; saved_version timestamptz;
 current_calendar boolean; desired_calendar boolean; conflict_reason text; schedule text;
BEGIN
 IF NEW.features->'events' IS DISTINCT FROM 'true'::jsonb THEN RETURN NEW; END IF;
 IF OLD.features->'events' IS DISTINCT FROM 'true'::jsonb THEN
  FOR d IN SELECT * FROM platform_private.root_fixed_ticket_drafts WHERE tenant_id=NEW.id ORDER BY version,draft_id LOOP
   staged_settings:=d.settings;
   desired_calendar:=(d.settings->>'calendarEnabled')::boolean;
   current_calendar:=false;
   IF NEW.features->'calendar' IS DISTINCT FROM 'true'::jsonb THEN
    IF d.base_version IS NOT NULL THEN
     EXECUTE format('SELECT calendar_enabled FROM %I.fixed_ticket_templates
      WHERE fixed_ticket_id=$1 AND updated_at=$2 AND deleted_at IS NULL FOR UPDATE',NEW.runtime_schema)
      INTO current_calendar USING d.draft_id,d.base_version;
    END IF;
    staged_settings:=jsonb_set(staged_settings,'{calendarEnabled}',to_jsonb(coalesce(current_calendar,false)));
   END IF;
   published:=public.platform_root_merchant_fixed_ticket_settings(d.actor,NEW.slug,d.issued_at,
    CASE WHEN d.base_version IS NOT NULL THEN d.draft_id END,d.base_version,d.publish_request_id,
    encode(sha256(convert_to(d.settings::text,'UTF8')),'hex'),staged_settings);
   saved_id:=published->>'id';
   IF NEW.features->'calendar' IS DISTINCT FROM 'true'::jsonb AND current_calendar IS DISTINCT FROM desired_calendar THEN
    EXECUTE format('SELECT updated_at FROM %I.fixed_ticket_templates WHERE fixed_ticket_id=$1',NEW.runtime_schema)
     INTO STRICT saved_version USING saved_id;
    INSERT INTO platform_private.root_fixed_ticket_calendar_drafts(tenant_id,template_id,actor,issued_at,base_version,enabled)
     VALUES(NEW.id,saved_id,d.actor,d.issued_at,saved_version,desired_calendar)
     ON CONFLICT(tenant_id,template_id) DO UPDATE SET actor=excluded.actor,issued_at=excluded.issued_at,
      base_version=excluded.base_version,enabled=excluded.enabled;
   ELSE
    DELETE FROM platform_private.root_fixed_ticket_calendar_drafts WHERE tenant_id=NEW.id AND template_id=saved_id;
   END IF;
   INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
    VALUES(d.actor,NEW.id,'ROOT_FIXED_TICKET_DRAFT_APPLIED',jsonb_build_object('draftId',d.draft_id,'templateId',saved_id));
   DELETE FROM platform_private.root_fixed_ticket_drafts WHERE tenant_id=NEW.id AND draft_id=d.draft_id;
  END LOOP;
 END IF;
 IF NEW.features->'calendar' IS DISTINCT FROM 'true'::jsonb THEN RETURN NEW; END IF;
 FOR link IN SELECT * FROM platform_private.root_fixed_ticket_calendar_drafts WHERE tenant_id=NEW.id ORDER BY template_id LOOP
  conflict_reason:=NULL;
  BEGIN
   PERFORM platform_private.require_root_merchant_settings_target(link.actor,NEW.slug,link.issued_at);
   EXECUTE format('SELECT schedule_type FROM %I.fixed_ticket_templates
    WHERE fixed_ticket_id=$1 AND updated_at=$2 AND deleted_at IS NULL FOR UPDATE',NEW.runtime_schema)
    INTO schedule USING link.template_id,link.base_version;
   IF schedule IS NULL THEN
    conflict_reason:='definition_changed';
   ELSIF link.enabled AND NOT platform_private.activity_ticket_type_enabled(NEW.runtime_schema,
     CASE schedule WHEN 'birthday_month' THEN 'birthday' ELSE 'fixed' END) THEN
    conflict_reason:='type_unavailable';
   ELSE
    -- Only the calendar flag; never touch issuance or notification columns.
    EXECUTE format('UPDATE %I.fixed_ticket_templates SET calendar_enabled=$1,updated_by=$2,
      updated_at=greatest(clock_timestamp(),updated_at+interval ''1 microsecond'')
      WHERE fixed_ticket_id=$3 AND updated_at=$4 AND deleted_at IS NULL',NEW.runtime_schema)
     USING link.enabled,link.actor,link.template_id,link.base_version;
   END IF;
  EXCEPTION WHEN raise_exception THEN
   IF SQLERRM NOT IN ('PLATFORM_ADMIN_REQUIRED','BUSINESS_FORBIDDEN') THEN RAISE; END IF;
   conflict_reason:='authority_changed';
  END;
  INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
   VALUES(CASE WHEN conflict_reason IS NULL THEN link.actor ELSE coalesce(NEW.updated_by,'system') END,NEW.id,
    CASE WHEN conflict_reason IS NULL THEN 'ROOT_FIXED_CALENDAR_DRAFT_APPLIED' ELSE 'ROOT_FIXED_CALENDAR_DRAFT_NOT_APPLIED' END,
    jsonb_build_object('templateId',link.template_id,'reason',conflict_reason));
  DELETE FROM platform_private.root_fixed_ticket_calendar_drafts WHERE tenant_id=NEW.id AND template_id=link.template_id;
 END LOOP;
 RETURN NEW;
END $apply$;
REVOKE ALL ON FUNCTION platform_private.apply_root_fixed_ticket_drafts() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER apply_root_fixed_ticket_drafts_on_activation AFTER UPDATE OF features ON platform_private.tenants FOR EACH ROW
 WHEN ((OLD.features->'events' IS DISTINCT FROM NEW.features->'events' AND NEW.features->'events'='true'::jsonb)
    OR (OLD.features->'calendar' IS DISTINCT FROM NEW.features->'calendar' AND NEW.features->'calendar'='true'::jsonb))
 EXECUTE FUNCTION platform_private.apply_root_fixed_ticket_drafts();

DO $patch$
DECLARE src text; anchor constant text:=' IF t.features->''events'' IS DISTINCT FROM ''true''::jsonb THEN RAISE EXCEPTION ''PLATFORM_FEATURE_DISABLED''; END IF;';
BEGIN
 src:=pg_get_functiondef('public.platform_root_native_fixed_offer_settings(text,text,text,jsonb)'::regprocedure);
 IF length(src)-length(replace(src,anchor,''))<>length(anchor) THEN RAISE EXCEPTION 'ROOT_FIXED_DRAFT_CONTRACT_CHANGED'; END IF;
 EXECUTE replace(src,anchor,$closed$
 IF p_action<>'admin.fixed-tickets.list' AND (
  (p_input ? 'draftOnly' AND jsonb_typeof(p_input->'draftOnly') IS DISTINCT FROM 'boolean') OR
  ((p_input->'draftOnly' IS NOT DISTINCT FROM 'true'::jsonb)
       IS DISTINCT FROM (t.features->'events' IS DISTINCT FROM 'true'::jsonb)))
 THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
 IF t.features->'events' IS DISTINCT FROM 'true'::jsonb THEN
  RETURN platform_private.root_closed_fixed_ticket(t,a,p_action,p_input);
 END IF;
$closed$);
END $patch$;
NOTIFY pgrst,'reload schema';

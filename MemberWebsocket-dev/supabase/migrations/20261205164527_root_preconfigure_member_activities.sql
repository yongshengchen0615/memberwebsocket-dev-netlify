-- Root settings may be staged without opening the customer or staff calendar.
CREATE FUNCTION platform_private.validate_root_member_activity(p_activity jsonb)
RETURNS void LANGUAGE plpgsql IMMUTABLE SET search_path='' AS $validate$
DECLARE starts date; ends date; key text; text_value text; limit_value integer;
BEGIN
 IF jsonb_typeof(p_activity) IS DISTINCT FROM 'object'
    OR p_activity-ARRAY['title','description','status','startsOn','endsOn','linkLabel','linkUrl','rules']<>'{}'::jsonb
    OR coalesce(p_activity->>'linkUrl','')~'[?&]source=event-ticket-calendar(&|$)'
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 FOREACH key IN ARRAY ARRAY['title','description','status','startsOn','endsOn','linkLabel','linkUrl'] LOOP
    limit_value:=CASE key WHEN 'title' THEN 100 WHEN 'description' THEN 1200
       WHEN 'linkLabel' THEN 100 WHEN 'linkUrl' THEN 1200 ELSE 20 END;
    text_value:=p_activity->>key;
    IF jsonb_typeof(p_activity->key) IS DISTINCT FROM 'string' OR char_length(text_value)>limit_value
       OR replace(replace(text_value,chr(10),''),chr(13),'')~'[[:cntrl:]]'
    THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 END LOOP;
 IF btrim(p_activity->>'title')='' OR p_activity->>'status' NOT IN ('draft','active','archived')
    OR p_activity->>'startsOn' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    OR p_activity->>'endsOn' !~ '^([0-9]{4}-[0-9]{2}-[0-9]{2})?$'
    OR (p_activity->>'linkUrl'<>'' AND p_activity->>'linkUrl' !~ '^https://[A-Za-z0-9][^[:space:][:cntrl:]<>]*$')
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 BEGIN starts:=(p_activity->>'startsOn')::date;ends:=nullif(p_activity->>'endsOn','')::date;
 EXCEPTION WHEN invalid_datetime_format OR datetime_field_overflow THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END;
 IF ends<starts THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
END $validate$;
REVOKE ALL ON FUNCTION platform_private.validate_root_member_activity(jsonb) FROM PUBLIC,anon,authenticated,service_role;

DO $patch$
DECLARE src text; first_pos int; end_pos int;
BEGIN
 src:=pg_get_functiondef('public.platform_root_merchant_member_activities(text,text,timestamptz,text,timestamptz,uuid,text,jsonb)'::regprocedure);
 first_pos:=strpos(src,' FOREACH key IN ARRAY');
 end_pos:=strpos(src,' PERFORM pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));');
 IF first_pos<1 OR end_pos<=first_pos THEN RAISE EXCEPTION 'ROOT_MEMBER_ACTIVITY_CONTRACT_CHANGED'; END IF;
 src:=overlay(src placing E' PERFORM platform_private.validate_root_member_activity(p_activity);\n' from first_pos for end_pos-first_pos);
 EXECUTE replace(src,'AND item_type=''''event'''' AND source_event_ticket_id IS NULL FOR UPDATE',
  'AND item_type=''''event'''' AND status IN (''''active'''',''''draft'''',''''archived'''') AND source_event_ticket_id IS NULL AND coalesce(link_url,'''''''')!~''''[?&]source=event-ticket-calendar(&|$)'''' FOR UPDATE');
END $patch$;

CREATE TABLE platform_private.root_member_activity_drafts(
 tenant_id uuid NOT NULL REFERENCES platform_private.tenants(id) ON DELETE CASCADE,
 draft_id text NOT NULL CHECK(draft_id~'^[A-Za-z0-9_-]{1,120}$'),
 base_version timestamptz,
 CHECK(base_version IS NOT NULL OR draft_id~'^CAL-DRAFT-[a-f0-9]{32}$'),
 actor text NOT NULL,
 issued_at timestamptz NOT NULL,
 publish_request_id uuid NOT NULL UNIQUE,
 payload jsonb NOT NULL,
 projected jsonb NOT NULL,
 version timestamptz NOT NULL,
 PRIMARY KEY(tenant_id,draft_id)
);
ALTER TABLE platform_private.root_member_activity_drafts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON platform_private.root_member_activity_drafts FROM PUBLIC,anon,authenticated,service_role;

-- Inactive workbench lists only manual activity definitions, never
-- operational or generated dates, nor any redemptions or member records.
CREATE FUNCTION platform_private.root_closed_manual_activity_settings(p_profile text,p_id text DEFAULT NULL)
RETURNS SETOF jsonb LANGUAGE plpgsql STABLE SET search_path='' AS $settings$
BEGIN
 RETURN QUERY EXECUTE format($manual$
  SELECT to_jsonb(settings) FROM (
   SELECT calendar_item_id,item_type,title,description,status,starts_on,ends_on,link_label,link_url,accent,
    allowed_tier_keys,visibility_policy,required_service_ids,required_service_match_mode,required_service_groups,
    min_booking_amount_mode,min_booking_amount,min_booking_service_ids,min_booking_party_size,max_booking_party_size,created_at,updated_at
   FROM %I.calendar_items WHERE item_type='event' AND status IN ('active','draft','archived') AND source_event_ticket_id IS NULL
    AND coalesce(link_url,'')!~'[?&]source=event-ticket-calendar(&|$)' AND ($1 IS NULL OR calendar_item_id=$1)
  ) settings
 $manual$,p_profile) USING p_id;
END $settings$;
REVOKE ALL ON FUNCTION platform_private.root_closed_manual_activity_settings(text,text) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION platform_private.root_closed_member_activity(t platform_private.tenants,a jsonb,p_action text,p_input jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SET search_path='' AS $draft$
DECLARE d platform_private.root_member_activity_drafts; prior platform_private.requests;
 oid text; v timestamptz; official_version timestamptz; official jsonb; previous jsonb; req uuid; h text; body jsonb; r jsonb; row_data jsonb; offers jsonb; result jsonb;
 tiers jsonb:='[]'; services jsonb:='[]';
BEGIN
 IF t.features->'calendar'='true'::jsonb OR p_action NOT IN ('admin.calendar-items.save','admin.calendar-items.list','admin.calendar-items.delete')
 THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;
 IF p_action<>'admin.calendar-items.list' AND (a->>'sessionExpiresAt')::timestamptz<=clock_timestamp()
 THEN RAISE EXCEPTION 'WORKBENCH_SESSION_INVALID'; END IF;
 oid:=p_input->>'id';
 IF p_action='admin.calendar-items.delete' THEN
  DELETE FROM platform_private.root_member_activity_drafts
   WHERE tenant_id=t.id AND draft_id=oid AND version=(p_input->>'expectedUpdatedAt')::timestamptz RETURNING * INTO d;
  IF NOT FOUND THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
  INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
   VALUES(a->>'actor',t.id,'ROOT_MEMBER_ACTIVITY_DRAFT_DISCARDED',jsonb_build_object('draftId',oid));
  RETURN jsonb_build_object('deleted',true,'calendarItemId',oid,'draftOnly',true,'restoredExisting',d.base_version IS NOT NULL);
 END IF;
 IF p_action='admin.calendar-items.save' THEN
  req:=(p_input->>'requestId')::uuid;
  IF req IS NULL OR coalesce(p_input->>'payloadHash','')!~'^[a-f0-9]{64}$'
   THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
  h:=encode(sha256(convert_to(t.id::text||':'||(p_input->>'payloadHash'),'UTF8')),'hex');
  PERFORM pg_advisory_xact_lock(hashtextextended(req::text,0));
  SELECT * INTO prior FROM platform_private.requests WHERE request_id=req;
  IF FOUND THEN
   IF prior.actor IS DISTINCT FROM a->>'actor' OR prior.operation<>'root_member_activity_draft' OR prior.payload_hash IS DISTINCT FROM h
    THEN RAISE EXCEPTION 'PLATFORM_REQUEST_CONFLICT'; END IF;
   RETURN prior.result;
  END IF;
  IF oid IS NOT NULL THEN
   IF oid!~'^[A-Za-z0-9_-]{1,120}$' THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
   SELECT * INTO d FROM platform_private.root_member_activity_drafts WHERE tenant_id=t.id AND draft_id=oid;
   IF NOT FOUND OR d.base_version IS NOT NULL THEN
    EXECUTE format($row$SELECT updated_at FROM %I.calendar_items WHERE calendar_item_id=$1
     AND item_type='event' AND status IN ('active','draft','archived') AND source_event_ticket_id IS NULL AND coalesce(link_url,'')!~'[?&]source=event-ticket-calendar(&|$)'
     FOR UPDATE$row$,t.runtime_schema) INTO official_version USING oid;
    IF official_version IS NULL OR (d.base_version IS NOT NULL AND d.base_version IS DISTINCT FROM official_version)
     THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
    SELECT settings INTO STRICT official FROM platform_private.root_closed_manual_activity_settings(t.runtime_schema,oid) settings;
   END IF;
   IF coalesce(d.version,official_version) IS DISTINCT FROM (p_input->>'expectedUpdatedAt')::timestamptz
    THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
  ELSIF p_input->>'expectedUpdatedAt' IS NOT NULL THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
  previous:=coalesce(d.projected,official);
  body:=p_input->'offer';
  PERFORM platform_private.validate_root_member_activity(body);
  r:=body->'rules';
  IF jsonb_typeof(r) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
  IF t.entitlements->'membershipTierEnabled'='false'::jsonb THEN
   r:=(r-ARRAY['allowedTierKeys','visibilityPolicy'])
    ||(platform_private.root_offer_rule_fields(previous)-ARRAY['requiredServiceIds','requiredServiceMatchMode',
     'requiredServiceGroups','minBookingAmountMode','minBookingAmount','minBookingServiceIds','minBookingPartySize','maxBookingPartySize']);
  END IF;
  IF t.features->'booking' IS DISTINCT FROM 'true'::jsonb THEN
   r:=(platform_private.root_offer_rule_fields(previous)-ARRAY['allowedTierKeys','visibilityPolicy'])
     ||jsonb_build_object('allowedTierKeys',r->'allowedTierKeys','visibilityPolicy',r->'visibilityPolicy');
  END IF;
  PERFORM platform_private.validate_root_offer_rules(t,r,previous);
  body:=jsonb_set(body,'{rules}',r);
  oid:=coalesce(oid,'CAL-DRAFT-'||replace(gen_random_uuid()::text,'-',''));
  v:=greatest(clock_timestamp(),coalesce(d.version,official_version)+interval '1 microsecond');
  row_data:=jsonb_build_object('calendar_item_id',oid,'item_type','event','title',btrim(body->>'title'),
   'description',body->'description','status',body->'status','starts_on',body->'startsOn','ends_on',body->'endsOn',
   'link_label',body->'linkLabel','link_url',body->'linkUrl','accent','tier:lowest','allowed_tier_keys',r->'allowedTierKeys',
   'visibility_policy',r->'visibilityPolicy','required_service_ids',r->'requiredServiceIds','required_service_match_mode',r->'requiredServiceMatchMode',
   'required_service_groups',r->'requiredServiceGroups','min_booking_amount_mode',r->'minBookingAmountMode',
   'min_booking_amount',r->'minBookingAmount','min_booking_service_ids',r->'minBookingServiceIds',
   'min_booking_party_size',r->'minBookingPartySize','max_booking_party_size',r->'maxBookingPartySize',
   'created_at',coalesce((previous->>'created_at')::timestamptz,v),'updated_at',v,
   'existing_definition',official_version IS NOT NULL,'has_pending_definition',true);
  INSERT INTO platform_private.root_member_activity_drafts(tenant_id,draft_id,base_version,actor,issued_at,publish_request_id,payload,projected,version)
   VALUES(t.id,oid,official_version,a->>'actor',(a->>'issuedAt')::timestamptz,gen_random_uuid(),body,row_data,v)
  ON CONFLICT(tenant_id,draft_id) DO UPDATE SET actor=excluded.actor,issued_at=excluded.issued_at,
   payload=excluded.payload,projected=excluded.projected,version=excluded.version;
  INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
   VALUES(a->>'actor',t.id,'ROOT_MEMBER_ACTIVITY_DRAFT_STAGED',jsonb_build_object('draftId',oid));
  offers:=jsonb_build_array(row_data);
 ELSE
  WITH drafts AS (
   SELECT draft_id,projected FROM platform_private.root_member_activity_drafts WHERE tenant_id=t.id
  ), definitions AS (
   SELECT projected AS offer FROM drafts
   UNION ALL
   SELECT setting||jsonb_build_object('existing_definition',true)
    FROM platform_private.root_closed_manual_activity_settings(t.runtime_schema) setting
    WHERE NOT EXISTS(SELECT 1 FROM drafts WHERE draft_id=setting->>'calendar_item_id')
  )
  SELECT coalesce(jsonb_agg(offer ORDER BY offer->>'starts_on' DESC,offer->>'calendar_item_id'),'[]') INTO offers FROM definitions;
  IF t.features->'booking'='true'::jsonb THEN
   EXECUTE format($services$SELECT coalesce(jsonb_agg(jsonb_build_object('serviceId',id,'title',title,'serviceType',service_type,
    'isActive',is_active) ORDER BY created_at,id),'[]') FROM %I.booking_services WHERE deleted_at IS NULL
    AND id<>'00000000-0000-4000-8000-000000000010'::uuid$services$,t.runtime_schema) INTO services;
  END IF;
 END IF;
 IF t.features->'membership'='true'::jsonb AND t.entitlements->'membershipTierEnabled' IS DISTINCT FROM 'false'::jsonb THEN
  EXECUTE format($tiers$SELECT coalesce(jsonb_agg(jsonb_build_object('tierKey',tier_key,'styleKey',style_key) ORDER BY tier_key),'[]')
   FROM %I.membership_tier_settings$tiers$,t.runtime_schema) INTO tiers;
 END IF;
 result:=jsonb_build_object('offers',offers,'bookingServices',services,'tiers',tiers,'pendingActivation',true,
  'tiersEnabled',t.entitlements->'membershipTierEnabled' IS DISTINCT FROM 'false'::jsonb);
 IF req IS NOT NULL THEN
  INSERT INTO platform_private.requests(request_id,actor,operation,payload_hash,result)
   VALUES(req,a->>'actor','root_member_activity_draft',h,result);
 END IF;
 RETURN result;
END $draft$;
REVOKE ALL ON FUNCTION platform_private.root_closed_member_activity(platform_private.tenants,jsonb,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION platform_private.apply_root_member_activity_drafts() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $apply$
DECLARE d platform_private.root_member_activity_drafts; published jsonb;
BEGIN
 FOR d IN SELECT * FROM platform_private.root_member_activity_drafts WHERE tenant_id=NEW.id ORDER BY version,draft_id LOOP
  published:=public.platform_root_merchant_member_activities(d.actor,NEW.slug,d.issued_at,
   CASE WHEN d.base_version IS NOT NULL THEN d.draft_id END,d.base_version,d.publish_request_id,
   encode(sha256(convert_to(d.payload::text,'UTF8')),'hex'),d.payload);
  INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
   VALUES(d.actor,NEW.id,'ROOT_MEMBER_ACTIVITY_DRAFT_APPLIED',jsonb_build_object('draftId',d.draft_id,'calendarItemId',published->>'id'));
  DELETE FROM platform_private.root_member_activity_drafts WHERE tenant_id=NEW.id AND draft_id=d.draft_id;
 END LOOP;
 RETURN NEW;
END $apply$;
REVOKE ALL ON FUNCTION platform_private.apply_root_member_activity_drafts() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER apply_root_member_activity_drafts_on_activation AFTER UPDATE OF features ON platform_private.tenants FOR EACH ROW
 WHEN (OLD.features->'calendar' IS DISTINCT FROM NEW.features->'calendar' AND NEW.features->'calendar'='true'::jsonb)
 EXECUTE FUNCTION platform_private.apply_root_member_activity_drafts();

DO $patch$
DECLARE src text; anchor constant text:=' IF t.features->(CASE WHEN event_module THEN ''events'' ELSE ''calendar'' END) IS DISTINCT FROM ''true''::jsonb';
BEGIN
 src:=pg_get_functiondef('public.platform_root_native_admin_offers(text,text,text,jsonb)'::regprocedure);
 IF length(src)-length(replace(src,anchor,''))<>length(anchor) THEN RAISE EXCEPTION 'ROOT_ACTIVITY_DRAFT_CONTRACT_CHANGED'; END IF;
 src:=replace(src,$old$AND item_type=''event'' AND source_event_ticket_id IS NULL$old$,
  $new$AND item_type=''event'' AND status IN (''active'',''draft'',''archived'') AND source_event_ticket_id IS NULL$new$);
 EXECUTE replace(src,anchor,$closed$
 IF NOT event_module THEN
  IF p_action<>'admin.calendar-items.list' AND (
    (p_input ? 'draftOnly' AND jsonb_typeof(p_input->'draftOnly') IS DISTINCT FROM 'boolean') OR
    ((p_input->'draftOnly' IS NOT DISTINCT FROM 'true'::jsonb)
        IS DISTINCT FROM (t.features->'calendar' IS DISTINCT FROM 'true'::jsonb)))
  THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
  IF t.features->'calendar' IS DISTINCT FROM 'true'::jsonb THEN
   RETURN platform_private.root_closed_member_activity(t,a,p_action,p_input);
  END IF;
 END IF;
$closed$||anchor);
END $patch$;
NOTIFY pgrst,'reload schema';

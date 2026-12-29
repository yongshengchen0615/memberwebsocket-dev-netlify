-- Keep the same normalized definition and validation for closed staging and
-- open writes. No operation writes a public ticket while its feature is closed.
CREATE FUNCTION platform_private.validate_root_event_ticket_payload(p_event jsonb) RETURNS jsonb
 LANGUAGE plpgsql VOLATILE SET search_path='' AS $fn$
DECLARE norm jsonb; rules jsonb; validity text; days integer; capacity integer;
 starts date; ends date; link_url text; link_label text;
BEGIN
 IF jsonb_typeof(p_event) IS DISTINCT FROM 'object'
    OR p_event-ARRAY['definition','rules','startsOn','endsOn','validityMode','validityDays','quota','link']<>'{}'::jsonb
    OR NOT p_event ?& ARRAY['definition','rules','startsOn','endsOn','validityMode','validityDays','quota']
    OR jsonb_typeof(p_event->'quota') IS DISTINCT FROM 'number' OR p_event->>'quota' !~ '^(0|[1-9][0-9]{0,6})$'
    OR jsonb_typeof(p_event->'validityMode') IS DISTINCT FROM 'string' OR p_event->>'validityMode' NOT IN ('fixed','relative','both')
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 norm:=platform_private.normalize_root_ticket_definition(p_event->'definition',true);
 rules:=p_event->'rules'; capacity:=(p_event->>'quota')::integer; validity:=p_event->>'validityMode';
 IF capacity>1000000 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 IF p_event ? 'link' THEN
   IF jsonb_typeof(p_event->'link') IS DISTINCT FROM 'object'
      OR (p_event->'link')-ARRAY['url','label','expectedUrl','expectedLabel']<>'{}'::jsonb
      OR jsonb_typeof(p_event#>'{link,url}') IS DISTINCT FROM 'string'
      OR jsonb_typeof(p_event#>'{link,label}') IS DISTINCT FROM 'string'
      OR jsonb_typeof(p_event#>'{link,expectedUrl}') IS DISTINCT FROM 'string'
      OR jsonb_typeof(p_event#>'{link,expectedLabel}') IS DISTINCT FROM 'string'
   THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
   link_url:=p_event#>>'{link,url}';
   link_label:=CASE WHEN link_url='' THEN '' ELSE btrim(p_event#>>'{link,label}') END;
   IF length(link_url)>2048 OR length(link_label)>120 OR link_label~'[[:cntrl:]]'
      OR (link_url<>'' AND (link_url!~'^https://[A-Za-z0-9][^[:space:][:cntrl:]<>]*$'
        OR split_part(substr(link_url,9),'/',1)~'[@\\]'))
   THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 END IF;
 IF validity='fixed' THEN
    IF p_event->'validityDays' IS DISTINCT FROM 'null'::jsonb THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 ELSE
    IF jsonb_typeof(p_event->'validityDays') IS DISTINCT FROM 'number' OR p_event->>'validityDays'!~'^[1-9][0-9]{0,3}$'
    THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
    days:=(p_event->>'validityDays')::integer;
    IF days>3650 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 END IF;
 IF (p_event->>'startsOn' IS NOT NULL AND p_event->>'startsOn' !~ '^([0-9]{4}-[0-9]{2}-[0-9]{2})?$')
    OR (p_event->>'endsOn' IS NOT NULL AND p_event->>'endsOn' !~ '^([0-9]{4}-[0-9]{2}-[0-9]{2})?$')
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 BEGIN starts:=nullif(p_event->>'startsOn','')::date;ends:=nullif(p_event->>'endsOn','')::date;
 EXCEPTION WHEN invalid_datetime_format OR datetime_field_overflow THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END;
 IF (validity='both' AND ends IS NULL) OR (validity='relative' AND ends IS NOT NULL) OR ends<starts
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 RETURN jsonb_build_object('definition',norm,'rules',rules,'startsOn',starts,'endsOn',ends,
  'validityMode',validity,'validityDays',days,'quota',capacity,'linkUrl',link_url,'linkLabel',link_label);
END $fn$;
REVOKE ALL ON FUNCTION platform_private.validate_root_event_ticket_payload(jsonb) FROM PUBLIC,anon,authenticated,service_role;

CREATE TABLE platform_private.root_new_event_ticket_drafts(
 tenant_id uuid NOT NULL REFERENCES platform_private.tenants(id) ON DELETE CASCADE,
 event_ticket_id text NOT NULL CHECK(event_ticket_id ~ '^[A-Za-z0-9_-]{1,120}$'),
 base_version timestamptz,
 CHECK(base_version IS NOT NULL OR event_ticket_id ~ '^EVT-[a-f0-9]{32}$'),
 publish_request_id uuid NOT NULL UNIQUE,
 publish_hash text NOT NULL CHECK(publish_hash ~ '^[a-f0-9]{64}$'),
 actor text NOT NULL,
 issued_at timestamptz NOT NULL,
 definition jsonb NOT NULL,
 projected jsonb NOT NULL,
 calendar_origin text,
 calendar_enabled boolean,
 calendar_base jsonb,
 created_at timestamptz NOT NULL,
 PRIMARY KEY(tenant_id,event_ticket_id)
);
ALTER TABLE platform_private.root_new_event_ticket_drafts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE platform_private.root_new_event_ticket_drafts FROM PUBLIC,anon,authenticated,service_role;

-- Reuse the live validator and reserve the final ID only on an exact match
-- with a private draft's unpublished, independent server-side publish request.
DO $patch$
DECLARE src text; first_pos int; end_pos int;
 start_marker constant text:='    OR jsonb_typeof(p_event) IS DISTINCT FROM ''object''';
 end_marker constant text:=' PERFORM pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));';
 insert_marker constant text:='VALUES(%1$I.new_public_id(''EVT''),';
 using_marker constant text:='INTO saved USING norm,rules,starts,ends,validity,days,capacity,p_actor;';
 decl_marker constant text:=' h text; saved text;';
BEGIN
 src:=pg_get_functiondef('public.platform_root_merchant_event_tickets(text,text,timestamptz,text,timestamptz,uuid,text,jsonb)'::regprocedure);
 first_pos:=strpos(src,start_marker);
 end_pos:=strpos(src,end_marker);
 IF first_pos<1 OR end_pos<=first_pos OR strpos(src,decl_marker)<1 OR
    strpos(src,insert_marker)<1 OR strpos(src,using_marker)<1 THEN RAISE EXCEPTION 'ROOT_LIVE_EVENT_CONTRACT_CHANGED'; END IF;
 src:=overlay(src placing $validation$
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 validated:=platform_private.validate_root_event_ticket_payload(p_event);
 norm:=validated->'definition'; rules:=validated->'rules';
 starts:=(validated->>'startsOn')::date; ends:=(validated->>'endsOn')::date;
 capacity:=(validated->>'quota')::int; validity:=validated->>'validityMode';days:=(validated->>'validityDays')::int;
 link_url:=validated->>'linkUrl';link_label:=validated->>'linkLabel';

$validation$ from first_pos for end_pos-first_pos);
 src:=replace(src,decl_marker,' validated jsonb; draft_id text; h text; saved text;');
 src:=replace(src,' IF p_ticket_id IS NULL THEN', $reservation$
 IF p_ticket_id IS NULL THEN
    SELECT d.event_ticket_id INTO draft_id FROM platform_private.root_new_event_ticket_drafts d
     WHERE d.tenant_id=t.id AND d.publish_request_id=p_request_id AND d.publish_hash=p_payload_hash
       AND d.actor=p_actor AND d.definition=p_event;$reservation$);
 src:=replace(src,insert_marker,'VALUES(coalesce($9,%1$I.new_public_id(''EVT'')),');
 src:=replace(src,using_marker,'INTO saved USING norm,rules,starts,ends,validity,days,capacity,p_actor,draft_id;');
 EXECUTE src;
END $patch$;

-- Select settings only: usage, actors and individual claims are never
-- read for the closed workbench. Linked-calendar state is separate.
CREATE FUNCTION platform_private.root_closed_event_ticket_settings(p_profile text,p_id text DEFAULT NULL)
RETURNS SETOF jsonb LANGUAGE plpgsql STABLE SET search_path='' AS $settings$
BEGIN
 RETURN QUERY EXECUTE format($tickets$
  SELECT to_jsonb(settings) FROM (
   SELECT event_ticket_id,title,ticket_type,description,usage_method,usage_instructions,prizes,status,
    starts_on,ends_on,validity_mode,validity_days,quota,requires_location,redemption_locations,allowed_tier_keys,
    visibility_policy,required_service_ids,required_service_match_mode,required_service_groups,min_booking_amount_mode,
    min_booking_amount,min_booking_service_ids,min_booking_party_size,max_booking_party_size,created_at,updated_at,
    activity_url,activity_link_name
   FROM %I.event_tickets WHERE deleted_at IS NULL AND referral_source_event_ticket_id IS NULL
    AND fixed_ticket_template_id IS NULL AND ($1 IS NULL OR event_ticket_id=$1)
  ) settings
 $tickets$,p_profile) USING p_id;
END $settings$;
REVOKE ALL ON FUNCTION platform_private.root_closed_event_ticket_settings(text,text) FROM PUBLIC,anon,authenticated,service_role;

-- Match precisely the existing native sync ownership rule. The profile is
-- from the checked workbench tenant, never a caller-provided schema.
CREATE FUNCTION platform_private.root_event_calendar_versions(p_profile text,p_ticket_id text,p_lock boolean)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SET search_path='' AS $versions$
DECLARE matches jsonb; ticket_pk uuid;
BEGIN
 IF p_ticket_id IS NULL OR p_ticket_id!~'^[A-Za-z0-9_-]{1,120}$' THEN RETURN '[]'::jsonb; END IF;
 EXECUTE format('SELECT id FROM %I.event_tickets WHERE event_ticket_id=$1',p_profile)
  INTO ticket_pk USING p_ticket_id;
 IF ticket_pk IS NULL THEN RETURN '[]'::jsonb; END IF;
 EXECUTE format($match$
  SELECT coalesce(jsonb_agg(jsonb_build_array(id,updated_at,link_url) ORDER BY id),'[]')
  FROM (SELECT id,updated_at,link_url FROM %I.calendar_items WHERE item_type='event'
   AND (source_event_ticket_id=$1 OR (source_event_ticket_id IS NULL AND link_url~$2)) ORDER BY id %s) m
 $match$,p_profile,CASE WHEN p_lock THEN 'FOR UPDATE' ELSE '' END) INTO matches USING ticket_pk,
   '^https?://[^/]+/event/[?]source=event-ticket-calendar&eventTicketId='||p_ticket_id||'$';
 RETURN matches;
END $versions$;
REVOKE ALL ON FUNCTION platform_private.root_event_calendar_versions(text,text,boolean) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION platform_private.root_closed_new_event_ticket(
 t platform_private.tenants,a jsonb,p_action text,p_input jsonb
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SET search_path='' AS $fn$
DECLARE definition jsonb; v jsonb; n jsonb; r jsonb; projected jsonb; offers jsonb; services jsonb:='[]'; tiers jsonb:='[]';
 origin text; calendar_choice boolean; calendar_base jsonb; h text; key uuid; id text; at_time timestamptz; prior platform_private.requests; result jsonb;
 d platform_private.root_new_event_ticket_drafts; live_settings jsonb; previous jsonb; base_version timestamptz;
BEGIN
 IF t.features->'events'='true'::jsonb OR p_action NOT IN ('admin.event-tickets.list','admin.event-tickets.save','admin.event-tickets.delete')
 THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;
 IF p_action<>'admin.event-tickets.list' AND (a->>'sessionExpiresAt')::timestamptz<=clock_timestamp()
 THEN RAISE EXCEPTION 'WORKBENCH_SESSION_INVALID'; END IF;
 IF p_action='admin.event-tickets.delete' THEN
  DELETE FROM platform_private.root_new_event_ticket_drafts AS candidate
   WHERE candidate.tenant_id=t.id AND candidate.event_ticket_id=p_input->>'id' AND
    (candidate.projected->>'updated_at')::timestamptz=(p_input->>'expectedUpdatedAt')::timestamptz RETURNING * INTO d;
  IF NOT FOUND THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
  INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
   VALUES(a->>'actor',t.id,'ROOT_EVENT_TICKET_DEFINITION_DISCARDED',jsonb_build_object('eventTicketId',d.event_ticket_id));
  RETURN jsonb_build_object('deleted',true,'eventTicketId',d.event_ticket_id,'draftOnly',true,'restoredExisting',d.base_version IS NOT NULL);
 END IF;
 IF p_action='admin.event-tickets.save' THEN
  IF coalesce(p_input->>'payloadHash','')!~'^[a-f0-9]{64}$' OR (p_input->>'requestId')::uuid IS NULL
     OR jsonb_typeof(p_input->'offer') IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
  key:=(p_input->>'requestId')::uuid;
  h:=encode(sha256(convert_to(t.id::text||':'||(p_input->>'payloadHash'),'UTF8')),'hex');
  PERFORM pg_advisory_xact_lock(hashtextextended(key::text,0));
  SELECT * INTO prior FROM platform_private.requests WHERE request_id=key;
  IF FOUND THEN
   IF prior.actor IS DISTINCT FROM a->>'actor' OR prior.operation<>'root_closed_new_event_ticket' OR prior.payload_hash IS DISTINCT FROM h
   THEN RAISE EXCEPTION 'PLATFORM_REQUEST_CONFLICT'; END IF;
   RETURN prior.result;
  END IF;
  id:=p_input->>'id';
  IF id IS NOT NULL THEN
   IF id!~'^[A-Za-z0-9_-]{1,120}$' THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
   SELECT * INTO d FROM platform_private.root_new_event_ticket_drafts WHERE tenant_id=t.id AND event_ticket_id=id;
   IF NOT FOUND OR d.base_version IS NOT NULL THEN
    EXECUTE format('SELECT updated_at FROM %I.event_tickets WHERE event_ticket_id=$1 AND deleted_at IS NULL
      AND referral_source_event_ticket_id IS NULL AND fixed_ticket_template_id IS NULL FOR UPDATE',t.runtime_schema)
     INTO base_version USING id;
    IF base_version IS NULL OR (d.base_version IS NOT NULL AND d.base_version IS DISTINCT FROM base_version)
     THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
    SELECT row_data INTO STRICT live_settings FROM platform_private.root_closed_event_ticket_settings(t.runtime_schema,id) row_data;
   END IF;
   IF coalesce((d.projected->>'updated_at')::timestamptz,base_version) IS DISTINCT FROM (p_input->>'expectedUpdatedAt')::timestamptz
    THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
  ELSIF p_input->>'expectedUpdatedAt' IS NOT NULL THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
  previous:=coalesce(d.projected,live_settings);
  definition:=p_input->'offer';r:=definition->'rules';
  IF t.entitlements->'membershipTierEnabled'='false'::jsonb THEN
   r:=(r-ARRAY['allowedTierKeys','visibilityPolicy'])
    || (platform_private.root_offer_rule_fields(previous)-ARRAY['requiredServiceIds','requiredServiceMatchMode',
      'requiredServiceGroups','minBookingAmountMode','minBookingAmount','minBookingServiceIds','minBookingPartySize','maxBookingPartySize']);
  END IF;
  IF t.features->'booking' IS DISTINCT FROM 'true'::jsonb THEN
   r:=(platform_private.root_offer_rule_fields(previous)-ARRAY['allowedTierKeys','visibilityPolicy'])
    || jsonb_build_object('allowedTierKeys',r->'allowedTierKeys','visibilityPolicy',r->'visibilityPolicy');
  END IF;
  definition:=jsonb_set(definition,'{rules}',r);
  v:=platform_private.validate_root_event_ticket_payload(definition);n:=v->'definition';
  PERFORM platform_private.validate_root_offer_rules(t,r,previous);
  IF NOT platform_private.activity_ticket_type_enabled(t.runtime_schema,n->>'ticketType')
     AND ((live_settings->>'ticket_type') IS DISTINCT FROM n->>'ticketType'
       OR (n->>'status'='active' AND live_settings->>'status' IS DISTINCT FROM 'active'))
   THEN RAISE EXCEPTION 'EVENT_TICKET_TYPE_DISABLED'; END IF;
  IF p_input ? 'calendarEnabled' THEN
   IF jsonb_typeof(p_input->'calendarEnabled') IS DISTINCT FROM 'boolean'
    THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
   calendar_choice:=(p_input->>'calendarEnabled')::boolean;
   IF calendar_choice THEN
    origin:=p_input->>'origin';
    IF origin IS NULL OR origin!~'^https?://[A-Za-z0-9.-]+(:[0-9]{1,5})?$'
     THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
   END IF;
   calendar_base:=platform_private.root_event_calendar_versions(t.runtime_schema,id,true);
  ELSE
   calendar_choice:=d.calendar_enabled;
   calendar_base:=d.calendar_base;
   origin:=d.calendar_origin;
  END IF;
  IF calendar_choice IS TRUE AND v->>'startsOn' IS NULL THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
  IF definition ? 'link' AND (definition#>>'{link,expectedUrl}' IS DISTINCT FROM coalesce(live_settings->>'activity_url','')
      OR definition#>>'{link,expectedLabel}' IS DISTINCT FROM coalesce(live_settings->>'activity_link_name',''))
   THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
  id:=coalesce(id,'EVT-'||replace(gen_random_uuid()::text,'-',''));
  at_time:=greatest(clock_timestamp(),(previous->>'updated_at')::timestamptz+interval '1 microsecond');
  projected:=jsonb_build_object('event_ticket_id',id,'title',n->'title','ticket_type',n->'ticketType',
   'description',n->'description','usage_method',n->'usageMethod','usage_instructions',n->'usageInstructions',
   'prizes',n->'prizes','status',n->'status','starts_on',v->'startsOn','ends_on',v->'endsOn','validity_mode',v->'validityMode',
   'validity_days',v->'validityDays','quota',v->'quota','requires_location',n->'requiresLocation',
   'redemption_locations',n->'redemptionLocations','accent','tier:lowest','allowed_tier_keys',r->'allowedTierKeys',
   'visibility_policy',r->'visibilityPolicy','required_service_ids',r->'requiredServiceIds',
   'required_service_match_mode',r->'requiredServiceMatchMode','required_service_groups',r->'requiredServiceGroups',
   'min_booking_amount_mode',r->'minBookingAmountMode','min_booking_amount',r->'minBookingAmount',
   'min_booking_service_ids',r->'minBookingServiceIds','min_booking_party_size',r->'minBookingPartySize',
   'max_booking_party_size',r->'maxBookingPartySize','created_at',coalesce((previous->>'created_at')::timestamptz,at_time),'updated_at',at_time,
   'calendar_enabled',coalesce(calendar_choice,platform_private.root_event_calendar_versions(t.runtime_schema,id,false)<>'[]'),
   'has_pending_definition',true,'existing_definition',base_version IS NOT NULL);
  INSERT INTO platform_private.root_new_event_ticket_drafts
   (tenant_id,event_ticket_id,base_version,publish_request_id,publish_hash,actor,issued_at,definition,projected,
    calendar_origin,calendar_enabled,calendar_base,created_at)
   VALUES(t.id,id,base_version,gen_random_uuid(),encode(sha256(convert_to(definition::text,'UTF8')),'hex'),
    a->>'actor',(a->>'issuedAt')::timestamptz,definition,projected,origin,calendar_choice,calendar_base,coalesce(d.created_at,at_time))
   ON CONFLICT(tenant_id,event_ticket_id) DO UPDATE SET actor=excluded.actor,issued_at=excluded.issued_at,
    publish_hash=excluded.publish_hash,definition=excluded.definition,projected=excluded.projected,
    calendar_origin=excluded.calendar_origin,calendar_enabled=excluded.calendar_enabled,calendar_base=excluded.calendar_base;
  INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
   VALUES(a->>'actor',t.id,'ROOT_EVENT_TICKET_DEFINITION_STAGED',jsonb_build_object('eventTicketId',id));
  offers:=jsonb_build_array(projected);
 ELSE
  WITH drafts AS (
   SELECT ds.event_ticket_id,ds.projected FROM platform_private.root_new_event_ticket_drafts ds WHERE ds.tenant_id=t.id
  ), combined AS (
   SELECT drafts.projected AS offer FROM drafts
   UNION ALL
   SELECT (row_data-ARRAY['activity_url','activity_link_name'])||jsonb_build_object('existing_definition',true,
    'calendar_enabled',platform_private.root_event_calendar_versions(t.runtime_schema,row_data->>'event_ticket_id',false)<>'[]')
    FROM platform_private.root_closed_event_ticket_settings(t.runtime_schema) row_data
    WHERE NOT EXISTS(SELECT 1 FROM drafts WHERE event_ticket_id=row_data->>'event_ticket_id')
  )
  SELECT coalesce(jsonb_agg(offer ORDER BY offer->>'created_at' DESC,offer->>'event_ticket_id'),'[]') INTO offers FROM combined;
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
 IF key IS NOT NULL THEN
  INSERT INTO platform_private.requests(request_id,actor,operation,payload_hash,result)
   VALUES(key,a->>'actor','root_closed_new_event_ticket',h,result);
 END IF;
 RETURN result;
END $fn$;
REVOKE ALL ON FUNCTION platform_private.root_closed_new_event_ticket(platform_private.tenants,jsonb,text,jsonb)
 FROM PUBLIC,anon,authenticated,service_role;

-- A calendar choice may outlive the opening of the ticket feature. Keep
-- it private until both modules are available; do not block ticket opening.
CREATE TABLE platform_private.root_event_ticket_calendar_drafts(
 tenant_id uuid NOT NULL REFERENCES platform_private.tenants(id) ON DELETE CASCADE,
 event_ticket_id text NOT NULL,
 actor text NOT NULL,
 issued_at timestamptz NOT NULL,
 calendar_origin text,
 enabled boolean NOT NULL,
 base_versions jsonb NOT NULL,
 PRIMARY KEY(tenant_id,event_ticket_id)
);
ALTER TABLE platform_private.root_event_ticket_calendar_drafts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE platform_private.root_event_ticket_calendar_drafts FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION platform_private.apply_root_new_event_ticket_drafts() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE d platform_private.root_new_event_ticket_drafts; link platform_private.root_event_ticket_calendar_drafts;
 saved jsonb; eligible boolean; conflict_reason text;
BEGIN
 IF NEW.features->'events' IS DISTINCT FROM 'true'::jsonb THEN RETURN NEW; END IF;
 IF OLD.features->'events' IS DISTINCT FROM 'true'::jsonb THEN
  FOR d IN SELECT * FROM platform_private.root_new_event_ticket_drafts WHERE tenant_id=NEW.id ORDER BY created_at,event_ticket_id LOOP
   saved:=public.platform_root_merchant_event_tickets(d.actor,NEW.slug,d.issued_at,
     CASE WHEN d.base_version IS NOT NULL THEN d.event_ticket_id END,d.base_version,d.publish_request_id,d.publish_hash,d.definition);
   IF saved->>'id' IS DISTINCT FROM d.event_ticket_id THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
   IF d.calendar_enabled IS NOT NULL THEN
    INSERT INTO platform_private.root_event_ticket_calendar_drafts(tenant_id,event_ticket_id,actor,issued_at,calendar_origin,enabled,base_versions)
     VALUES(NEW.id,d.event_ticket_id,d.actor,d.issued_at,d.calendar_origin,d.calendar_enabled,d.calendar_base)
     ON CONFLICT(tenant_id,event_ticket_id) DO UPDATE SET actor=excluded.actor,issued_at=excluded.issued_at,
      calendar_origin=excluded.calendar_origin,enabled=excluded.enabled,base_versions=excluded.base_versions;
   END IF;
   DELETE FROM platform_private.root_new_event_ticket_drafts WHERE tenant_id=NEW.id AND event_ticket_id=d.event_ticket_id;
  END LOOP;
 END IF;
 IF NEW.features->'calendar' IS DISTINCT FROM 'true'::jsonb THEN RETURN NEW; END IF;
 FOR link IN SELECT * FROM platform_private.root_event_ticket_calendar_drafts WHERE tenant_id=NEW.id ORDER BY event_ticket_id LOOP
  conflict_reason:=NULL;
  BEGIN
   PERFORM platform_private.require_root_merchant_settings_target(link.actor,NEW.slug,link.issued_at);
   EXECUTE format($eligible$SELECT EXISTS(SELECT 1 FROM %I.event_tickets WHERE event_ticket_id=$1 AND deleted_at IS NULL
    AND ($2 IS FALSE OR starts_on IS NOT NULL) AND referral_source_event_ticket_id IS NULL AND fixed_ticket_template_id IS NULL)$eligible$,
    NEW.runtime_schema) INTO eligible USING link.event_ticket_id,link.enabled;
   IF eligible AND platform_private.root_event_calendar_versions(NEW.runtime_schema,link.event_ticket_id,true)
       IS DISTINCT FROM link.base_versions THEN
    conflict_reason:='calendar_changed';
   ELSIF eligible THEN
    PERFORM platform_private.sync_root_native_ticket_calendar(NEW.runtime_schema,link.actor,link.event_ticket_id,link.enabled,link.calendar_origin);
    EXECUTE format('INSERT INTO %I.realtime_events(scope,event_type) VALUES (''calendar'',''admin.event-tickets.save'')',NEW.runtime_schema);
   ELSE
    conflict_reason:='definition_unavailable';
   END IF;
  EXCEPTION WHEN raise_exception THEN
   IF SQLERRM NOT IN ('PLATFORM_ADMIN_REQUIRED','BUSINESS_FORBIDDEN') THEN RAISE; END IF;
   conflict_reason:='authority_changed';
  END;
  IF conflict_reason IS NOT NULL THEN
   INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
    VALUES(coalesce(NEW.updated_by,'system'),NEW.id,'ROOT_EVENT_CALENDAR_DRAFT_NOT_APPLIED',
     jsonb_build_object('eventTicketId',link.event_ticket_id,'reason',conflict_reason));
  END IF;
  DELETE FROM platform_private.root_event_ticket_calendar_drafts WHERE tenant_id=NEW.id AND event_ticket_id=link.event_ticket_id;
 END LOOP;
 RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION platform_private.apply_root_new_event_ticket_drafts() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER apply_root_new_event_ticket_drafts_on_activation AFTER UPDATE OF features ON platform_private.tenants FOR EACH ROW
 WHEN (OLD.features->'events' IS DISTINCT FROM NEW.features->'events' OR OLD.features->'calendar' IS DISTINCT FROM NEW.features->'calendar')
 EXECUTE FUNCTION platform_private.apply_root_new_event_ticket_drafts();

DO $patch$
DECLARE src text; anchor constant text:=' event_module:=p_action IN (''admin.event-tickets.list'',''admin.event-tickets.save'',''admin.event-tickets.delete'');';
BEGIN
 src:=pg_get_functiondef('public.platform_root_native_admin_offers(text,text,text,jsonb)'::regprocedure);
 IF length(src)-length(replace(src,anchor,''))<>length(anchor) THEN RAISE EXCEPTION 'ROOT_EVENT_DRAFT_CONTRACT_CHANGED'; END IF;
 EXECUTE replace(src,anchor,anchor||$closed$
 IF event_module AND p_action<>'admin.event-tickets.list' THEN
  IF p_input ? 'draftOnly' AND jsonb_typeof(p_input->'draftOnly') IS DISTINCT FROM 'boolean'
   THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
  -- Bind the customer's confirmation to the intended mode while the tenant
  -- row is locked. Do not reinterpret a pending-only write as a live write.
  IF (p_input->'draftOnly' IS NOT DISTINCT FROM 'true'::jsonb)
       IS DISTINCT FROM (t.features->'events' IS DISTINCT FROM 'true'::jsonb)
   THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
 END IF;
 IF event_module AND t.features->'events' IS DISTINCT FROM 'true'::jsonb THEN
  RETURN platform_private.root_closed_new_event_ticket(t,a,p_action,p_input);
 END IF;$closed$);
END $patch$;
NOTIFY pgrst,'reload schema';

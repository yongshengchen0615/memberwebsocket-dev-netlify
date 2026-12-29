-- Shared cross-module offer rule validation. The caller supplies a trusted,
-- already locked merchant and (if editing) the exact pre-change rule JSON.
CREATE FUNCTION platform_private.root_offer_rule_fields(p_record jsonb) RETURNS jsonb
 LANGUAGE sql IMMUTABLE SET search_path='' AS $fields$
 SELECT jsonb_build_object('allowedTierKeys',coalesce(p_record->'allowed_tier_keys','["general","silver","gold","platinum"]'),
  'visibilityPolicy',coalesce(p_record->>'visibility_policy','eligible_only'),
  'requiredServiceIds',coalesce(p_record->'required_service_ids','[]'),
  'requiredServiceMatchMode',coalesce(p_record->>'required_service_match_mode','any'),
  'requiredServiceGroups',coalesce(p_record->'required_service_groups','[]'),
  'minBookingAmountMode',coalesce(p_record->>'min_booking_amount_mode','none'),
  'minBookingAmount',coalesce(p_record->'min_booking_amount','0'),
  'minBookingServiceIds',coalesce(p_record->'min_booking_service_ids','[]'),
  'minBookingPartySize',coalesce(p_record->'min_booking_party_size','0'),
  'maxBookingPartySize',coalesce(p_record->'max_booking_party_size','0'))
$fields$;
REVOKE ALL ON FUNCTION platform_private.root_offer_rule_fields(jsonb) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION platform_private.validate_root_offer_rules(t platform_private.tenants,p_rules jsonb,p_before jsonb) RETURNS void
 LANGUAGE plpgsql VOLATILE SET search_path='' AS $rules$
DECLARE names constant text[]:=ARRAY['allowedTierKeys','visibilityPolicy','requiredServiceIds','requiredServiceMatchMode',
 'requiredServiceGroups','minBookingAmountMode','minBookingAmount','minBookingServiceIds','minBookingPartySize','maxBookingPartySize'];
 tier_keys constant text[]:=ARRAY['allowedTierKeys','visibilityPolicy']; old jsonb; k text;
 amount int; low int; high int; bad boolean;
BEGIN
 IF jsonb_typeof(p_rules) IS DISTINCT FROM 'object' OR NOT p_rules ?& names OR p_rules-names<>'{}'::jsonb
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 FOREACH k IN ARRAY ARRAY['allowedTierKeys','requiredServiceIds','requiredServiceGroups','minBookingServiceIds'] LOOP
   IF jsonb_typeof(p_rules->k) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 END LOOP;
 FOREACH k IN ARRAY ARRAY['visibilityPolicy','requiredServiceMatchMode','minBookingAmountMode'] LOOP
   IF jsonb_typeof(p_rules->k) IS DISTINCT FROM 'string' THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 END LOOP;
 FOREACH k IN ARRAY ARRAY['minBookingAmount','minBookingPartySize','maxBookingPartySize'] LOOP
   IF jsonb_typeof(p_rules->k) IS DISTINCT FROM 'number' OR p_rules->>k!~'^(0|[1-9][0-9]{0,7})$'
   THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 END LOOP;
 old:=platform_private.root_offer_rule_fields(p_before);
 IF t.entitlements->'membershipTierEnabled'='false'::jsonb
  AND (p_rules->'allowedTierKeys' IS DISTINCT FROM old->'allowedTierKeys'
     OR p_rules->'visibilityPolicy' IS DISTINCT FROM old->'visibilityPolicy')
 THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;
 IF t.features->'booking' IS DISTINCT FROM 'true'::jsonb
  AND p_rules-tier_keys IS DISTINCT FROM old-tier_keys THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;
 amount:=(p_rules->>'minBookingAmount')::int; low:=(p_rules->>'minBookingPartySize')::int; high:=(p_rules->>'maxBookingPartySize')::int;
 IF p_rules->>'visibilityPolicy' NOT IN ('eligible_only','higher_preview')
    OR p_rules->>'requiredServiceMatchMode' NOT IN ('all','any')
    OR jsonb_array_length(p_rules->'allowedTierKeys')>4
    OR (jsonb_array_length(p_rules->'allowedTierKeys')=0 AND jsonb_array_length(old->'allowedTierKeys')<>0)
    OR EXISTS(SELECT 1 FROM jsonb_array_elements_text(p_rules->'allowedTierKeys') a(x)
      WHERE x IS NULL OR x NOT IN ('general','silver','gold','platinum'))
    OR jsonb_array_length(p_rules->'allowedTierKeys')<>(SELECT count(DISTINCT x) FROM jsonb_array_elements_text(p_rules->'allowedTierKeys') a(x))
    OR jsonb_array_length(p_rules->'requiredServiceIds')>20 OR jsonb_array_length(p_rules->'minBookingServiceIds')>20
    OR (jsonb_array_length(p_rules->'requiredServiceGroups')>0 AND jsonb_array_length(p_rules->'requiredServiceIds')>0)
    OR p_rules->>'minBookingAmountMode' NOT IN ('none','total','selected_services')
    OR (amount=0) IS DISTINCT FROM (p_rules->>'minBookingAmountMode'='none') OR amount>10000000
    OR (jsonb_array_length(p_rules->'minBookingServiceIds')>0) IS DISTINCT FROM (p_rules->>'minBookingAmountMode'='selected_services')
    OR low>20 OR high>20 OR (high>0 AND high<>low)
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 EXECUTE format('SELECT NOT %I.ticket_service_groups_valid($1)',t.runtime_schema) INTO bad USING p_rules->'requiredServiceGroups';
 IF bad IS DISTINCT FROM false THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 EXECUTE format($ids$
  SELECT EXISTS(
    SELECT 1 FROM (SELECT x FROM jsonb_array_elements_text($1) a(x) UNION
       SELECT x FROM jsonb_array_elements_text($2) b(x) UNION SELECT x
       FROM jsonb_array_elements($3) g(items) CROSS JOIN LATERAL jsonb_array_elements_text(g.items) m(x)) requested
    WHERE x IS NULL OR NOT EXISTS (SELECT 1 FROM %I.booking_services s WHERE s.id::text=x
       AND s.deleted_at IS NULL AND s.id<>'00000000-0000-4000-8000-000000000010'::uuid))
 $ids$,t.runtime_schema) INTO bad USING p_rules->'requiredServiceIds',p_rules->'minBookingServiceIds',p_rules->'requiredServiceGroups';
 IF bad THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
END $rules$;
REVOKE ALL ON FUNCTION platform_private.validate_root_offer_rules(platform_private.tenants,jsonb,jsonb)
 FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.platform_root_merchant_event_tickets(
 p_actor text,p_slug text,p_issued_at timestamptz,p_ticket_id text DEFAULT NULL,
 p_expected_updated_at timestamptz DEFAULT NULL,p_request_id uuid DEFAULT NULL,
 p_payload_hash text DEFAULT NULL,p_event jsonb DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE t platform_private.tenants; result jsonb; prior platform_private.requests; norm jsonb; rules jsonb; previous jsonb;
 h text; saved text; validity text; days integer; capacity integer; starts date; ends date; link_url text; link_label text;
BEGIN
 IF p_event IS NOT NULL THEN PERFORM platform_private.booking_price_authority_lock(); END IF;
 t:=platform_private.require_root_merchant_settings_target(p_actor,p_slug,p_issued_at);
 IF t.features->'events' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;
 IF p_event IS NULL THEN
   EXECUTE format($read$
     SELECT jsonb_build_object('business',$1,'canConfigureBooking',$2,'canConfigureTiers',$3,'disabledTypes',$4,
       'tickets',coalesce((SELECT jsonb_agg(jsonb_build_object('id',e.event_ticket_id,
          'definition',jsonb_build_object('title',e.title,'ticketType',e.ticket_type,'description',e.description,
            'usageMethod',e.usage_method,'usageInstructions',e.usage_instructions,'status',e.status,
            'prizes',e.prizes,'requiresLocation',e.requires_location,'redemptionLocations',e.redemption_locations),
          'rules',platform_private.root_offer_rule_fields(to_jsonb(e)),
          'startsOn',e.starts_on,'endsOn',e.ends_on,'validityMode',e.validity_mode,'validityDays',e.validity_days,
          'quota',e.quota,'updatedAt',e.updated_at,'linkUrl',e.activity_url,'linkLabel',e.activity_link_name) ORDER BY e.title,e.event_ticket_id)
          FROM %1$I.event_tickets e WHERE e.deleted_at IS NULL AND e.referral_source_event_ticket_id IS NULL
          AND e.fixed_ticket_template_id IS NULL),'[]'),
       'services',coalesce((SELECT jsonb_agg(jsonb_build_object('id',s.id,'title',s.title,'active',s.is_active)
          ORDER BY s.title,s.id) FROM %1$I.booking_services s WHERE $2 AND s.deleted_at IS NULL
          AND s.id<>'00000000-0000-4000-8000-000000000010'::uuid),'[]'))
   $read$,t.runtime_schema) INTO result USING t.slug,t.features->'booking' IS NOT DISTINCT FROM 'true'::jsonb,
      t.entitlements->'membershipTierEnabled' IS DISTINCT FROM 'false'::jsonb,
      coalesce(t.entitlements->'disabledEventTicketTypes','[]'::jsonb);
   RETURN result;
 END IF;

 IF p_request_id IS NULL OR coalesce(p_payload_hash,'') !~ '^[a-f0-9]{64}$'
    OR (p_ticket_id IS NULL)<>(p_expected_updated_at IS NULL) OR (p_ticket_id IS NOT NULL AND p_ticket_id !~ '^[A-Za-z0-9_-]{1,120}$')
    OR jsonb_typeof(p_event) IS DISTINCT FROM 'object'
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

 PERFORM pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));
 h:=encode(sha256(convert_to(t.id::text||':'||p_payload_hash,'UTF8')),'hex');
 SELECT * INTO prior FROM platform_private.requests WHERE request_id=p_request_id;
 IF FOUND THEN
    IF prior.actor IS DISTINCT FROM p_actor OR prior.operation IS DISTINCT FROM 'root_merchant_event_tickets'
       OR prior.payload_hash IS DISTINCT FROM h THEN RAISE EXCEPTION 'PLATFORM_REQUEST_CONFLICT'; END IF;
    RETURN prior.result;
 END IF;
 IF p_ticket_id IS NOT NULL THEN
   EXECUTE format('SELECT to_jsonb(e) FROM %I.event_tickets e WHERE event_ticket_id=$1 AND updated_at=$2
    AND deleted_at IS NULL AND referral_source_event_ticket_id IS NULL AND fixed_ticket_template_id IS NULL FOR UPDATE',
    t.runtime_schema) INTO previous USING p_ticket_id,p_expected_updated_at;
   IF previous IS NULL THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
 END IF;
 IF NOT platform_private.activity_ticket_type_enabled(t.runtime_schema,norm->>'ticketType')
    AND ((previous->>'ticket_type') IS DISTINCT FROM norm->>'ticketType'
         OR (norm->>'status'='active' AND previous->>'status' IS DISTINCT FROM 'active'))
 THEN RAISE EXCEPTION 'EVENT_TICKET_TYPE_DISABLED'; END IF;
 PERFORM platform_private.validate_root_offer_rules(t,rules,previous);
 IF p_event ? 'link' AND (p_event#>>'{link,expectedUrl}' IS DISTINCT FROM coalesce(previous->>'activity_url','')
       OR p_event#>>'{link,expectedLabel}' IS DISTINCT FROM coalesce(previous->>'activity_link_name',''))
 THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
 IF p_ticket_id IS NULL THEN
    EXECUTE format($new$INSERT INTO %1$I.event_tickets(event_ticket_id,title,ticket_type,description,usage_method,
      usage_instructions,prizes,status,requires_location,redemption_locations,starts_on,ends_on,validity_mode,
      validity_days,quota,accent,allowed_tier_keys,visibility_policy,required_service_ids,required_service_match_mode,
      required_service_groups,min_booking_amount_mode,min_booking_amount,min_booking_service_ids,min_booking_party_size,
      max_booking_party_size,created_by,updated_by)
      VALUES(%1$I.new_public_id('EVT'),$1->>'title',$1->>'ticketType',$1->>'description',$1->>'usageMethod',
        $1->>'usageInstructions',$1->'prizes',$1->>'status',($1->>'requiresLocation')::boolean,$1->'redemptionLocations',
        $3,$4,$5,$6,$7,'tier:lowest',ARRAY(SELECT jsonb_array_elements_text($2->'allowedTierKeys')),
        $2->>'visibilityPolicy',ARRAY(SELECT jsonb_array_elements_text($2->'requiredServiceIds')::uuid),$2->>'requiredServiceMatchMode',
        $2->'requiredServiceGroups',$2->>'minBookingAmountMode',($2->>'minBookingAmount')::int,
        ARRAY(SELECT jsonb_array_elements_text($2->'minBookingServiceIds')::uuid),
        ($2->>'minBookingPartySize')::int,($2->>'maxBookingPartySize')::int,$8,$8) RETURNING event_ticket_id
    $new$,t.runtime_schema) INTO saved USING norm,rules,starts,ends,validity,days,capacity,p_actor;
 ELSE
    EXECUTE format($save$UPDATE %I.event_tickets SET title=$1->>'title',ticket_type=$1->>'ticketType',description=$1->>'description',
      usage_method=$1->>'usageMethod',usage_instructions=$1->>'usageInstructions',prizes=$1->'prizes',status=$1->>'status',
      requires_location=($1->>'requiresLocation')::boolean,redemption_locations=$1->'redemptionLocations',starts_on=$3,ends_on=$4,
      validity_mode=$5,validity_days=$6,quota=$7,accent='tier:lowest',allowed_tier_keys=ARRAY(SELECT jsonb_array_elements_text($2->'allowedTierKeys')),
      visibility_policy=$2->>'visibilityPolicy',required_service_ids=ARRAY(SELECT jsonb_array_elements_text($2->'requiredServiceIds')::uuid),
      required_service_match_mode=$2->>'requiredServiceMatchMode',required_service_groups=$2->'requiredServiceGroups',
      min_booking_amount_mode=$2->>'minBookingAmountMode',min_booking_amount=($2->>'minBookingAmount')::int,
      min_booking_service_ids=ARRAY(SELECT jsonb_array_elements_text($2->'minBookingServiceIds')::uuid),
      min_booking_party_size=($2->>'minBookingPartySize')::int,max_booking_party_size=($2->>'maxBookingPartySize')::int,
      updated_by=$8,updated_at=clock_timestamp() WHERE event_ticket_id=$9 RETURNING event_ticket_id
    $save$,t.runtime_schema) INTO saved USING norm,rules,starts,ends,validity,days,capacity,p_actor,p_ticket_id;
 END IF;
 IF saved IS NULL THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
 IF p_event ? 'link' THEN
   EXECUTE format('UPDATE %I.event_tickets SET activity_url=$1,activity_link_name=$2 WHERE event_ticket_id=$3',t.runtime_schema)
     USING link_url,link_label,saved;
 END IF;
 result:=jsonb_build_object('business',t.slug,'id',saved);
 EXECUTE format('INSERT INTO %I.realtime_events(scope,event_type) VALUES
  (''event'',''admin.event-tickets.save''),(''admin'',''admin.event-tickets.save'')',t.runtime_schema);
 INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
   VALUES(p_actor,t.id,'ROOT_MERCHANT_EVENT_TICKET_SAVED',jsonb_build_object('eventTicketId',saved));
 INSERT INTO platform_private.requests(request_id,actor,operation,payload_hash,result)
   VALUES(p_request_id,p_actor,'root_merchant_event_tickets',h,result);
 RETURN result;
END $fn$;
REVOKE ALL ON FUNCTION public.platform_root_merchant_event_tickets(text,text,timestamptz,text,timestamptz,uuid,text,jsonb)
 FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_root_merchant_event_tickets(text,text,timestamptz,text,timestamptz,uuid,text,jsonb)
 TO service_role;
NOTIFY pgrst,'reload schema';

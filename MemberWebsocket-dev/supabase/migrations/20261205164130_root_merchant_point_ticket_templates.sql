-- Metadata only: never changes issued tickets, recipients, balances, or
-- redemption history. Existing tenant quotas and lottery permission apply.
CREATE FUNCTION platform_private.normalize_root_ticket_definition(p_definition jsonb,p_event boolean DEFAULT false)
 RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SET search_path='' AS $fn$
DECLARE entry jsonb; data jsonb:=p_definition; normalized jsonb; k text; limit_value integer;
 kind text; rate numeric; total numeric:=0;
BEGIN
 IF jsonb_typeof(data) IS DISTINCT FROM 'object'
    OR data - ARRAY['title','ticketType','description','usageMethod','usageInstructions','status','requiresLocation','redemptionLocations','prizes']<>'{}'::jsonb
    OR jsonb_typeof(data->'requiresLocation') IS DISTINCT FROM 'boolean'
    OR jsonb_typeof(data->'redemptionLocations') IS DISTINCT FROM 'array'
    OR jsonb_typeof(data->'prizes') IS DISTINCT FROM 'array'
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 FOREACH k IN ARRAY ARRAY['title','ticketType','description','usageMethod','usageInstructions','status'] LOOP
    limit_value:=CASE k WHEN 'title' THEN 100 WHEN 'description' THEN 240 WHEN 'usageMethod' THEN 120
      WHEN 'usageInstructions' THEN 500 ELSE 20 END;
    IF jsonb_typeof(data->k) IS DISTINCT FROM 'string' OR char_length(btrim(data->>k)) NOT BETWEEN 1 AND limit_value
      OR replace(replace(data->>k,chr(10),''),chr(13),'')~'[[:cntrl:]]'
    THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
    data:=jsonb_set(data,ARRAY[k],to_jsonb(btrim(data->>k)));
 END LOOP;
 kind:=data->>'ticketType';
 IF (kind NOT IN ('coupon','lottery') AND (NOT coalesce(p_event,false) OR kind NOT IN ('referral','membership_join')))
    OR data->>'status' NOT IN ('draft','active','archived')
    OR jsonb_array_length(data->'redemptionLocations')>20 OR jsonb_array_length(data->'prizes')>100
    OR (data->>'requiresLocation')::boolean IS DISTINCT FROM (jsonb_array_length(data->'redemptionLocations')>0)
    OR (kind='lottery') IS DISTINCT FROM (jsonb_array_length(data->'prizes')>0)
    OR (kind='referral' AND (data->>'requiresLocation')::boolean)
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 normalized:='[]'::jsonb;
 FOR entry IN SELECT value FROM jsonb_array_elements(data->'redemptionLocations') LOOP
    IF jsonb_typeof(entry) IS DISTINCT FROM 'object'
      OR entry - ARRAY['name','latitude','longitude','radiusMeters']<>'{}'::jsonb
      OR jsonb_typeof(entry->'name') IS DISTINCT FROM 'string' OR char_length(btrim(entry->>'name')) NOT BETWEEN 1 AND 100
      OR entry->>'name'~'[[:cntrl:]]'
      OR jsonb_typeof(entry->'latitude') IS DISTINCT FROM 'number'
      OR jsonb_typeof(entry->'longitude') IS DISTINCT FROM 'number'
      OR jsonb_typeof(entry->'radiusMeters') IS DISTINCT FROM 'number'
      OR entry->>'radiusMeters' !~ '^[1-9][0-9]{0,3}$'
    THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
    IF (entry->>'latitude')::numeric NOT BETWEEN -90 AND 90 OR (entry->>'longitude')::numeric NOT BETWEEN -180 AND 180
       OR (entry->>'radiusMeters')::integer NOT BETWEEN 50 AND 2000
    THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
    normalized:=normalized||jsonb_build_array(jsonb_set(entry,'{name}',to_jsonb(btrim(entry->>'name'))));
 END LOOP;
 data:=jsonb_set(data,'{redemptionLocations}',normalized);
 normalized:='[]'::jsonb;
 FOR entry IN SELECT value FROM jsonb_array_elements(data->'prizes') LOOP
    IF jsonb_typeof(entry) IS DISTINCT FROM 'object' OR entry - ARRAY['prizeTitle','prizeDescription','winRate']<>'{}'::jsonb
      OR jsonb_typeof(entry->'prizeTitle') IS DISTINCT FROM 'string' OR char_length(btrim(entry->>'prizeTitle')) NOT BETWEEN 1 AND 100
      OR jsonb_typeof(entry->'prizeDescription') IS DISTINCT FROM 'string' OR char_length(entry->>'prizeDescription')>500
      OR jsonb_typeof(entry->'winRate') IS DISTINCT FROM 'number'
    THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
    rate:=(entry->>'winRate')::numeric;
    IF rate NOT BETWEEN 0 AND 100 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
    rate:=round(rate,4); total:=total+rate;
    normalized:=normalized||jsonb_build_array(jsonb_set(jsonb_set(entry,'{prizeTitle}',to_jsonb(btrim(entry->>'prizeTitle'))),
      '{winRate}',to_jsonb(rate)));
 END LOOP;
 IF kind='lottery' AND abs(total-100)>0.001 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 RETURN jsonb_set(data,'{prizes}',normalized);
END $fn$;
REVOKE ALL ON FUNCTION platform_private.normalize_root_ticket_definition(jsonb,boolean)
 FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.platform_root_merchant_point_ticket_templates(
 p_actor text,p_slug text,p_issued_at timestamptz,p_ticket_id text DEFAULT NULL,
 p_expected_updated_at timestamptz DEFAULT NULL,p_request_id uuid DEFAULT NULL,
 p_payload_hash text DEFAULT NULL,p_ticket jsonb DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE t platform_private.tenants; result jsonb; prior platform_private.requests;
 norm jsonb; previous jsonb; h text; saved text; lottery_enabled boolean;
BEGIN
 IF p_ticket IS NOT NULL THEN PERFORM platform_private.booking_price_authority_lock(); END IF;
 t:=platform_private.require_root_merchant_settings_target(p_actor,p_slug,p_issued_at);
 IF t.features->'points' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;
 lottery_enabled:=t.entitlements->'pointLotteryEnabled' IS DISTINCT FROM 'false'::jsonb;
 IF p_ticket IS NULL THEN
   EXECUTE format($q$
     SELECT jsonb_build_object('business',$1,'canUseLottery',$2,'templates',
       coalesce(jsonb_agg(jsonb_build_object('id',ticket_template_id,'title',title,'ticketType',ticket_type,
       'description',description,'usageMethod',usage_method,'usageInstructions',usage_instructions,'status',status,
       'prizes',prizes,'requiresLocation',requires_location,'redemptionLocations',redemption_locations,'updatedAt',updated_at)
       ORDER BY title,created_at,ticket_template_id),'[]'))
     FROM %I.ticket_templates
   $q$,t.runtime_schema) INTO result USING t.slug,lottery_enabled;
   RETURN result;
 END IF;
 IF p_request_id IS NULL OR coalesce(p_payload_hash,'') !~ '^[a-f0-9]{64}$'
    OR (p_ticket_id IS NULL)<>(p_expected_updated_at IS NULL) OR (p_ticket_id IS NOT NULL AND p_ticket_id !~ '^[A-Za-z0-9_-]{1,120}$')
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 norm:=platform_private.normalize_root_ticket_definition(p_ticket);
 PERFORM pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));
 h:=encode(sha256(convert_to(t.id::text||':'||p_payload_hash,'UTF8')),'hex');
 SELECT * INTO prior FROM platform_private.requests WHERE request_id=p_request_id;
 IF FOUND THEN
    IF prior.actor IS DISTINCT FROM p_actor OR prior.operation IS DISTINCT FROM 'root_merchant_point_ticket_templates'
       OR prior.payload_hash IS DISTINCT FROM h THEN RAISE EXCEPTION 'PLATFORM_REQUEST_CONFLICT'; END IF;
    RETURN prior.result;
 END IF;
 IF norm->>'ticketType'='lottery' AND NOT lottery_enabled THEN
    EXECUTE format('SELECT jsonb_build_object(''kind'',ticket_type,''status'',status) FROM %I.ticket_templates
      WHERE ticket_template_id=$1 FOR UPDATE',t.runtime_schema) INTO previous USING p_ticket_id;
    IF previous->>'kind' IS DISTINCT FROM 'lottery'
       OR (norm->>'status'='active' AND previous->>'status' IS DISTINCT FROM 'active')
    THEN RAISE EXCEPTION 'PLATFORM_LOTTERY_DISABLED'; END IF;
 END IF;
 IF p_ticket_id IS NULL THEN
   EXECUTE format($insert$INSERT INTO %1$I.ticket_templates(ticket_template_id,title,ticket_type,description,
      usage_method,usage_instructions,prizes,status,requires_location,redemption_locations,created_by,updated_by)
      VALUES(%1$I.new_public_id('TT'),$1->>'title',$1->>'ticketType',$1->>'description',$1->>'usageMethod',
        $1->>'usageInstructions',$1->'prizes',$1->>'status',($1->>'requiresLocation')::boolean,
        $1->'redemptionLocations',$2,$2) RETURNING ticket_template_id
   $insert$,t.runtime_schema) INTO saved USING norm,p_actor;
 ELSE
   EXECUTE format($save$UPDATE %I.ticket_templates SET title=$1->>'title',ticket_type=$1->>'ticketType',
      description=$1->>'description',usage_method=$1->>'usageMethod',usage_instructions=$1->>'usageInstructions',
      prizes=$1->'prizes',status=$1->>'status',requires_location=($1->>'requiresLocation')::boolean,
      redemption_locations=$1->'redemptionLocations',updated_by=$2,updated_at=clock_timestamp()
      WHERE ticket_template_id=$3 AND updated_at=$4 RETURNING ticket_template_id
   $save$,t.runtime_schema) INTO saved USING norm,p_actor,p_ticket_id,p_expected_updated_at;
 END IF;
 IF saved IS NULL THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
 result:=jsonb_build_object('business',t.slug,'id',saved);
 EXECUTE format('INSERT INTO %I.realtime_events(scope,event_type)
   VALUES (''points'',''admin.tickets.save''),(''admin'',''admin.tickets.save'')',t.runtime_schema);
 INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
   VALUES(p_actor,t.id,'ROOT_MERCHANT_POINT_TICKET_TEMPLATE_SAVED',jsonb_build_object('templateId',saved));
 INSERT INTO platform_private.requests(request_id,actor,operation,payload_hash,result)
    VALUES(p_request_id,p_actor,'root_merchant_point_ticket_templates',h,result);
 RETURN result;
END $fn$;
REVOKE ALL ON FUNCTION public.platform_root_merchant_point_ticket_templates(text,text,timestamptz,text,timestamptz,uuid,text,jsonb)
 FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_root_merchant_point_ticket_templates(text,text,timestamptz,text,timestamptz,uuid,text,jsonb)
 TO service_role;
NOTIFY pgrst,'reload schema';

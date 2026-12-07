-- The root acts only on the selected merchant's point-card configuration.
-- Use the native card/reward transaction and existing quota/service checks.
CREATE FUNCTION public.platform_root_merchant_point_cards(
 p_actor text,p_slug text,p_issued_at timestamptz,p_card_id text DEFAULT NULL,
 p_expected_updated_at timestamptz DEFAULT NULL,p_request_id uuid DEFAULT NULL,
 p_payload_hash text DEFAULT NULL,p_card jsonb DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE t platform_private.tenants; result jsonb; prior platform_private.requests;
 h text; saved text; entry jsonb; entry_key text; text_value text; limit_value integer;
 threshold integer; thresholds integer[]:='{}'; missing boolean; expiry date; can_book boolean; stored jsonb;
 system_service constant uuid:='00000000-0000-4000-8000-000000000010';
BEGIN
 IF p_card IS NOT NULL THEN PERFORM platform_private.booking_price_authority_lock(); END IF;
 t:=platform_private.require_root_merchant_settings_target(p_actor,p_slug,p_issued_at);
 IF t.features->'points' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;
 can_book:=t.features->'booking' IS NOT DISTINCT FROM 'true'::jsonb;
 IF p_card IS NULL THEN
   EXECUTE format($q$
      SELECT jsonb_build_object('business',$1,'cards',(
        SELECT coalesce(jsonb_agg(jsonb_build_object('id',p.card_id,'title',p.title,'status',p.status,
          'accent',p.accent,'styleKey',p.style_key,'expiryMode',p.expiry_mode,'expiresOn',p.expires_on,
          'usageMethod',p.usage_method,'usageInstructions',p.usage_instructions,'benefitDescription',p.benefit_description,
          'updatedAt',p.updated_at,'rewards',(
           SELECT coalesce(jsonb_agg(jsonb_build_object('thresholdStamps',r.threshold_stamps,'ticketTemplateId',tt.ticket_template_id,
             'requiredServiceIds',coalesce(to_jsonb(r.required_service_ids),'[]'::jsonb),
             'requiredServiceMatchMode',r.required_service_match_mode,'requiredServiceGroups',r.required_service_groups)
             ORDER BY r.threshold_stamps),'[]')
           FROM %1$I.point_card_rewards r JOIN %1$I.ticket_templates tt ON tt.id=r.ticket_template_id
           WHERE r.point_card_id=p.id))
          ORDER BY p.sort_order,p.created_at,p.id),'[]') FROM %1$I.point_cards p),
       'templates',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',tt.ticket_template_id,'title',tt.title,'status',tt.status)
          ORDER BY tt.title,tt.id),'[]') FROM %1$I.ticket_templates tt
          WHERE tt.status='active' OR EXISTS(SELECT 1 FROM %1$I.point_card_rewards r WHERE r.ticket_template_id=tt.id)),
       'canConfigureBooking',$3,'services',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',s.id,'title',s.title,'active',s.is_active)
          ORDER BY s.title,s.id),'[]') FROM %1$I.booking_services s WHERE $3 AND s.deleted_at IS NULL AND s.id<>$2))
   $q$,t.runtime_schema) INTO result USING t.slug,system_service,can_book;
   RETURN result;
 END IF;

 IF p_request_id IS NULL OR coalesce(p_payload_hash,'') !~ '^[a-f0-9]{64}$'
    OR (p_card_id IS NULL)<>(p_expected_updated_at IS NULL) OR (p_card_id IS NOT NULL AND p_card_id !~ '^[A-Za-z0-9_-]{1,120}$')
    OR jsonb_typeof(p_card) IS DISTINCT FROM 'object'
    OR p_card - ARRAY['title','status','accent','styleKey','expiryMode','expiresOn','usageMethod','usageInstructions','benefitDescription','rewards']<>'{}'::jsonb
    OR jsonb_typeof(p_card->'rewards') IS DISTINCT FROM 'array'
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 FOREACH entry_key IN ARRAY ARRAY['title','status','accent','styleKey','expiryMode','expiresOn','usageMethod','usageInstructions','benefitDescription'] LOOP
    limit_value:=CASE entry_key WHEN 'title' THEN 100 WHEN 'usageMethod' THEN 120
       WHEN 'usageInstructions' THEN 500 WHEN 'benefitDescription' THEN 500 ELSE 30 END;
    text_value:=p_card->>entry_key;
    IF jsonb_typeof(p_card->entry_key) IS DISTINCT FROM 'string' OR char_length(text_value)>limit_value
       OR replace(replace(text_value,chr(10),''),chr(13),'')~'[[:cntrl:]]'
    THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 END LOOP;
 IF btrim(p_card->>'title')='' OR p_card->>'status' NOT IN ('active','draft','archived')
    OR p_card->>'styleKey' NOT IN ('citrus','coral','lagoon','skyline','violet','berry','cocoa','lime','denim','peach')
    OR p_card->>'accent' !~ '^#[0-9A-Fa-f]{6}$' OR p_card->>'expiryMode' NOT IN ('unlimited','date')
    OR (p_card->>'expiryMode'='unlimited' AND p_card->>'expiresOn'<>'')
    OR (p_card->>'expiryMode'='date' AND p_card->>'expiresOn' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$')
    OR jsonb_array_length(p_card->'rewards')>100
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 IF p_card->>'expiryMode'='date' THEN
    BEGIN expiry:=(p_card->>'expiresOn')::date;
    EXCEPTION WHEN invalid_datetime_format OR datetime_field_overflow THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END;
 END IF;
 FOR entry IN SELECT value FROM jsonb_array_elements(p_card->'rewards') LOOP
    IF jsonb_typeof(entry) IS DISTINCT FROM 'object'
       OR entry - ARRAY['thresholdStamps','ticketTemplateId','requiredServiceIds','requiredServiceMatchMode','requiredServiceGroups']<>'{}'::jsonb
       OR jsonb_typeof(entry->'thresholdStamps') IS DISTINCT FROM 'number' OR entry->>'thresholdStamps' !~ '^[1-9][0-9]{0,2}$'
       OR jsonb_typeof(entry->'ticketTemplateId') IS DISTINCT FROM 'string' OR entry->>'ticketTemplateId' !~ '^[A-Za-z0-9_-]{1,120}$'
       OR jsonb_typeof(entry->'requiredServiceMatchMode') IS DISTINCT FROM 'string' OR entry->>'requiredServiceMatchMode' NOT IN ('any','all')
       OR jsonb_typeof(entry->'requiredServiceIds') IS DISTINCT FROM 'array'
       OR jsonb_typeof(entry->'requiredServiceGroups') IS DISTINCT FROM 'array'
    THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
    threshold:=(entry->>'thresholdStamps')::integer;
    IF threshold>100 OR threshold=ANY(thresholds)
       OR jsonb_array_length(entry->'requiredServiceIds')>20
       OR jsonb_array_length(entry->'requiredServiceGroups')>10
       OR (jsonb_array_length(entry->'requiredServiceGroups')>0 AND jsonb_array_length(entry->'requiredServiceIds')>0)
    THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
    thresholds:=array_append(thresholds,threshold);
    EXECUTE format($templates$
       SELECT NOT EXISTS(SELECT 1 FROM %1$I.ticket_templates tt WHERE tt.ticket_template_id=$1
        AND (tt.status='active' OR EXISTS(SELECT 1 FROM %1$I.point_card_rewards r JOIN %1$I.point_cards pc
          ON pc.id=r.point_card_id WHERE pc.card_id=$2 AND r.ticket_template_id=tt.id AND r.threshold_stamps=$3)))
    $templates$,t.runtime_schema) INTO missing USING entry->>'ticketTemplateId',p_card_id,threshold;
    IF missing THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
    IF NOT can_book THEN
       EXECUTE format($preserve$
         SELECT jsonb_build_object('ids',coalesce(to_jsonb(r.required_service_ids),'[]'),
           'groups',r.required_service_groups,'match',r.required_service_match_mode)
           FROM %1$I.point_card_rewards r JOIN %1$I.point_cards pc ON pc.id=r.point_card_id
           WHERE pc.card_id=$1 AND r.threshold_stamps=$2
       $preserve$,t.runtime_schema) INTO stored USING p_card_id,threshold;
       IF coalesce(stored->'ids','[]'::jsonb) IS DISTINCT FROM entry->'requiredServiceIds'
          OR coalesce(stored->'groups','[]'::jsonb) IS DISTINCT FROM entry->'requiredServiceGroups'
          OR coalesce(stored->>'match','any') IS DISTINCT FROM entry->>'requiredServiceMatchMode'
       THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;
    END IF;
    EXECUTE format('SELECT NOT %I.ticket_service_groups_valid($1)',t.runtime_schema) INTO missing USING entry->'requiredServiceGroups';
    IF missing IS DISTINCT FROM false THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
    EXECUTE format($services$
      SELECT EXISTS(
         SELECT 1 FROM (SELECT x FROM jsonb_array_elements_text($1) a(x)
           UNION SELECT x FROM jsonb_array_elements($2) g(v) CROSS JOIN LATERAL jsonb_array_elements_text(g.v) f(x)) ids
         WHERE ids.x IS NULL OR NOT EXISTS (
           SELECT 1 FROM %I.booking_services s WHERE s.id::text=ids.x AND s.id<>$3 AND s.deleted_at IS NULL
         ))
    $services$,t.runtime_schema) INTO missing USING entry->'requiredServiceIds',entry->'requiredServiceGroups',system_service;
    IF missing THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 END LOOP;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));
 h:=encode(sha256(convert_to(t.id::text||':'||p_payload_hash,'UTF8')),'hex');
 SELECT * INTO prior FROM platform_private.requests WHERE request_id=p_request_id;
 IF FOUND THEN
    IF prior.actor IS DISTINCT FROM p_actor OR prior.operation IS DISTINCT FROM 'root_merchant_point_cards'
       OR prior.payload_hash IS DISTINCT FROM h THEN RAISE EXCEPTION 'PLATFORM_REQUEST_CONFLICT'; END IF;
    RETURN prior.result;
 END IF;

 BEGIN
   EXECUTE format('SELECT %I.save_point_card_service_items($1,$2,$3)',t.runtime_schema)
      INTO saved USING p_actor,p_card||jsonb_build_object('cardId',p_card_id),p_expected_updated_at;
 EXCEPTION WHEN raise_exception THEN
   IF SQLERRM IN ('CONFLICT','POINT_CARD_NOT_FOUND') THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
   IF SQLERRM IN ('TICKET_TEMPLATE_NOT_FOUND','INVALID_REWARD_THRESHOLD','INVALID_REQUIRED_SERVICE_TYPES',
       'INVALID_REQUIRED_SERVICE_IDS','INVALID_REQUIRED_SERVICE_GROUPS') THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
   RAISE;
 END;
 IF saved IS NULL THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
 result:=jsonb_build_object('business',t.slug,'id',saved);
 EXECUTE format('INSERT INTO %I.realtime_events(scope,event_type)
   VALUES (''points'',''admin.pointcards.save''),(''admin'',''admin.pointcards.save'')',t.runtime_schema);
 INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
   VALUES(p_actor,t.id,'ROOT_MERCHANT_POINT_CARD_SAVED',jsonb_build_object('cardId',saved));
 INSERT INTO platform_private.requests(request_id,actor,operation,payload_hash,result)
    VALUES(p_request_id,p_actor,'root_merchant_point_cards',h,result);
 RETURN result;
END $fn$;
REVOKE ALL ON FUNCTION public.platform_root_merchant_point_cards(text,text,timestamptz,text,timestamptz,uuid,text,jsonb)
 FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_root_merchant_point_cards(text,text,timestamptz,text,timestamptz,uuid,text,jsonb)
 TO service_role;
NOTIFY pgrst,'reload schema';

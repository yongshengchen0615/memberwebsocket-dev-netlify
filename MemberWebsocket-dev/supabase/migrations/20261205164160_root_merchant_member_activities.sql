-- The only accepted calendar mutation is a single manual member activity.
-- Generated ticket entries, operational calendar items and claims are out of scope.
CREATE FUNCTION public.platform_root_merchant_member_activities(
 p_actor text,p_slug text,p_issued_at timestamptz,p_activity_id text DEFAULT NULL,
 p_expected_updated_at timestamptz DEFAULT NULL,p_request_id uuid DEFAULT NULL,
 p_payload_hash text DEFAULT NULL,p_activity jsonb DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE t platform_private.tenants; result jsonb; prior platform_private.requests; previous jsonb; native jsonb;
 h text; saved text; starts date; ends date; key text; text_value text; limit_value integer;
BEGIN
 IF p_activity IS NOT NULL THEN PERFORM platform_private.booking_price_authority_lock(); END IF;
 t:=platform_private.require_root_merchant_settings_target(p_actor,p_slug,p_issued_at);
 IF t.features->'calendar' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;
 IF p_activity IS NULL THEN
    EXECUTE format($read$
     SELECT jsonb_build_object('business',$1,'canConfigureBooking',$2,'canConfigureTiers',$3,
       'activities',coalesce((SELECT jsonb_agg(jsonb_build_object('id',e.calendar_item_id,'title',e.title,
          'description',e.description,'status',e.status,'startsOn',e.starts_on,'endsOn',e.ends_on,
          'linkLabel',e.link_label,'linkUrl',e.link_url,'updatedAt',e.updated_at,
          'rules',platform_private.root_offer_rule_fields(to_jsonb(e)))
          ORDER BY e.starts_on DESC,e.title,e.calendar_item_id)
          FROM %1$I.calendar_items e WHERE e.item_type='event' AND e.source_event_ticket_id IS NULL),'[]'),
       'services',coalesce((SELECT jsonb_agg(jsonb_build_object('id',s.id,'title',s.title,'active',s.is_active)
          ORDER BY s.title,s.id) FROM %1$I.booking_services s WHERE $2 AND s.deleted_at IS NULL
          AND s.id<>'00000000-0000-4000-8000-000000000010'::uuid),'[]'))
    $read$,t.runtime_schema) INTO result USING t.slug,t.features->'booking' IS NOT DISTINCT FROM 'true'::jsonb,
       t.entitlements->'membershipTierEnabled' IS DISTINCT FROM 'false'::jsonb;
    RETURN result;
 END IF;

 IF p_request_id IS NULL OR coalesce(p_payload_hash,'') !~ '^[a-f0-9]{64}$'
    OR (p_activity_id IS NULL)<>(p_expected_updated_at IS NULL)
    OR (p_activity_id IS NOT NULL AND p_activity_id !~ '^[A-Za-z0-9_-]{1,120}$')
    OR jsonb_typeof(p_activity) IS DISTINCT FROM 'object'
    OR p_activity-ARRAY['title','description','status','startsOn','endsOn','linkLabel','linkUrl','rules']<>'{}'::jsonb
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

 PERFORM pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));
 h:=encode(sha256(convert_to(t.id::text||':'||p_payload_hash,'UTF8')),'hex');
 SELECT * INTO prior FROM platform_private.requests WHERE request_id=p_request_id;
 IF FOUND THEN
    IF prior.actor IS DISTINCT FROM p_actor OR prior.operation IS DISTINCT FROM 'root_merchant_member_activities'
       OR prior.payload_hash IS DISTINCT FROM h THEN RAISE EXCEPTION 'PLATFORM_REQUEST_CONFLICT'; END IF;
    RETURN prior.result;
 END IF;
 IF p_activity_id IS NOT NULL THEN
    EXECUTE format('SELECT to_jsonb(e) FROM %I.calendar_items e WHERE calendar_item_id=$1 AND updated_at=$2
       AND item_type=''event'' AND source_event_ticket_id IS NULL FOR UPDATE',
       t.runtime_schema) INTO previous USING p_activity_id,p_expected_updated_at;
    IF previous IS NULL THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
 END IF;
 PERFORM platform_private.validate_root_offer_rules(t,p_activity->'rules',previous);
 EXECUTE format('SELECT %I.apply_calendar_batch($1,$2)',t.runtime_schema)
   INTO native USING p_actor,jsonb_build_array(jsonb_build_object('action','save','expectedUpdatedAt',p_expected_updated_at,
    'calendarItem',(p_activity-'rules')||(p_activity->'rules')||jsonb_build_object('calendarItemId',p_activity_id,
      'itemType','event','accent','tier:lowest','bonusPointsEnabled',false,'bonusPoints',0)));
 saved:=native#>>'{0,calendarItemId}';
 IF saved IS NULL THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
 result:=jsonb_build_object('business',t.slug,'id',saved);
 EXECUTE format('INSERT INTO %I.realtime_events(scope,event_type) VALUES
   (''calendar'',''admin.calendar-items.save''),(''admin'',''admin.calendar-items.save'')',t.runtime_schema);
 INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
    VALUES(p_actor,t.id,'ROOT_MERCHANT_MEMBER_ACTIVITY_SAVED',jsonb_build_object('calendarItemId',saved));
 INSERT INTO platform_private.requests(request_id,actor,operation,payload_hash,result)
    VALUES(p_request_id,p_actor,'root_merchant_member_activities',h,result);
 RETURN result;
END $fn$;
REVOKE ALL ON FUNCTION public.platform_root_merchant_member_activities(text,text,timestamptz,text,timestamptz,uuid,text,jsonb)
 FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_root_merchant_member_activities(text,text,timestamptz,text,timestamptz,uuid,text,jsonb)
 TO service_role;
NOTIFY pgrst,'reload schema';

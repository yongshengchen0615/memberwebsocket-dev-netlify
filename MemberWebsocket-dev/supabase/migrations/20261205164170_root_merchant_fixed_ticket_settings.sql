-- Change automation definitions only. Never call issue_fixed_tickets or
-- deliver a LINE message from the root configuration transaction.
CREATE FUNCTION public.platform_root_merchant_fixed_ticket_settings(
 p_actor text,p_slug text,p_issued_at timestamptz,p_id text DEFAULT NULL,
 p_expected_updated_at timestamptz DEFAULT NULL,p_request_id uuid DEFAULT NULL,
 p_payload_hash text DEFAULT NULL,p_settings jsonb DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE t platform_private.tenants; result jsonb; prior platform_private.requests; previous jsonb; def jsonb;
 keys constant text[]:=ARRAY['definition','scheduleType','scheduleMonth','scheduleDay','scheduleWeekday','expiryMode','expiryDate',
   'expiryDays','accent','allowedTierKeys','quota','notifyLine','notifyTime','calendarEnabled'];
 h text; saved text; kind text; schedule text; expiry text; expiry_at date; key text; limit_value int;
 schedule_month int; schedule_day int; weekday int; expiry_days int; capacity int; notify_at time;
 show_calendar boolean;
BEGIN
 IF p_settings IS NOT NULL THEN PERFORM platform_private.booking_price_authority_lock(); END IF;
 t:=platform_private.require_root_merchant_settings_target(p_actor,p_slug,p_issued_at);
 IF t.features->'events' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;
 IF p_settings IS NULL THEN
    EXECUTE format($read$
     SELECT jsonb_build_object('business',$1,'canConfigureCalendar',$2,'canConfigureTiers',$3,'disabledTypes',$4,
       'templates',coalesce(jsonb_agg(jsonb_build_object('id',f.fixed_ticket_id,'updatedAt',f.updated_at,
        'definition',jsonb_build_object('title',f.title,'description',f.description,'usageMethod',f.usage_method,
         'usageInstructions',f.usage_instructions,'status',f.status,'redemptionLocations',f.redemption_locations,'requiresLocation',f.requires_location),
        'scheduleType',f.schedule_type,'scheduleMonth',f.schedule_month,'scheduleDay',f.schedule_day,'scheduleWeekday',f.schedule_weekday,
        'expiryMode',f.expiry_mode,'expiryDate',f.expiry_date,'expiryDays',f.expiry_days,'quota',f.quota,'accent',f.accent,
        'allowedTierKeys',f.allowed_tier_keys,'notifyLine',f.notify_line,'notifyTime',to_char(f.notify_time,'HH24:MI'),
        'calendarEnabled',f.calendar_enabled) ORDER BY f.title,f.fixed_ticket_id),'[]'))
     FROM %I.fixed_ticket_templates f WHERE f.deleted_at IS NULL
    $read$,t.runtime_schema) INTO result USING t.slug,t.features->'calendar' IS NOT DISTINCT FROM 'true'::jsonb,
      t.entitlements->'membershipTierEnabled' IS DISTINCT FROM 'false'::jsonb,coalesce(t.entitlements->'disabledEventTicketTypes','[]'::jsonb);
    RETURN result;
 END IF;
 IF p_request_id IS NULL OR coalesce(p_payload_hash,'') !~ '^[a-f0-9]{64}$'
    OR (p_id IS NULL)<>(p_expected_updated_at IS NULL) OR (p_id IS NOT NULL AND p_id !~ '^[A-Za-z0-9_-]{1,120}$')
    OR jsonb_typeof(p_settings) IS DISTINCT FROM 'object' OR NOT p_settings ?& keys OR p_settings-keys<>'{}'::jsonb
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

 PERFORM pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));
 h:=encode(sha256(convert_to(t.id::text||':'||p_payload_hash,'UTF8')),'hex');
 SELECT * INTO prior FROM platform_private.requests WHERE request_id=p_request_id;
 IF FOUND THEN
    IF prior.actor IS DISTINCT FROM p_actor OR prior.operation IS DISTINCT FROM 'root_merchant_fixed_ticket_settings'
       OR prior.payload_hash IS DISTINCT FROM h THEN RAISE EXCEPTION 'PLATFORM_REQUEST_CONFLICT'; END IF;
    RETURN prior.result;
 END IF;
 IF p_id IS NOT NULL THEN
    EXECUTE format('SELECT to_jsonb(f) FROM %I.fixed_ticket_templates f WHERE fixed_ticket_id=$1 AND updated_at=$2
       AND deleted_at IS NULL FOR UPDATE',t.runtime_schema) INTO previous USING p_id,p_expected_updated_at;
    IF previous IS NULL THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
 END IF;
 IF t.features->'calendar' IS DISTINCT FROM 'true'::jsonb
    AND show_calendar IS DISTINCT FROM coalesce((previous->>'calendar_enabled')::boolean,false)
 THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;
 IF t.entitlements->'membershipTierEnabled'='false'::jsonb
    AND p_settings->'allowedTierKeys' IS DISTINCT FROM coalesce(previous->'allowed_tier_keys','["general","silver","gold","platinum"]'::jsonb)
 THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;
 IF expiry_at<(clock_timestamp() AT TIME ZONE 'Asia/Taipei')::date
    AND (def->>'status'='active' OR expiry_at IS DISTINCT FROM (previous->>'expiry_date')::date)
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 kind:=CASE schedule WHEN 'birthday_month' THEN 'birthday' ELSE 'fixed' END;
 IF NOT platform_private.activity_ticket_type_enabled(t.runtime_schema,kind)
    AND (schedule IS DISTINCT FROM previous->>'schedule_type' OR (def->>'status'='active' AND previous->>'status' IS DISTINCT FROM 'active'))
 THEN RAISE EXCEPTION 'EVENT_TICKET_TYPE_DISABLED'; END IF;

 IF p_id IS NULL THEN
   EXECUTE format($new$INSERT INTO %1$I.fixed_ticket_templates(fixed_ticket_id,title,description,usage_method,usage_instructions,
      status,requires_location,redemption_locations,schedule_type,schedule_month,schedule_day,schedule_weekday,
      expiry_mode,expiry_date,expiry_days,quota,accent,allowed_tier_keys,notify_line,notify_time,calendar_enabled,created_by,updated_by)
      VALUES(%1$I.new_public_id('FT'),$1->>'title',$1->>'description',$1->>'usageMethod',$1->>'usageInstructions',
        $1->>'status',($1->>'requiresLocation')::boolean,$1->'redemptionLocations',$3,$4,$5,$6,$7,$8,$9,$10,
        $2->>'accent',ARRAY(SELECT jsonb_array_elements_text($2->'allowedTierKeys')),($2->>'notifyLine')::boolean,$11,$12,$13,$13)
      RETURNING fixed_ticket_id
   $new$,t.runtime_schema) INTO saved USING def,p_settings,schedule,schedule_month,schedule_day,weekday,expiry,expiry_at,
     expiry_days,capacity,notify_at,show_calendar,p_actor;
 ELSE
   EXECUTE format($save$UPDATE %I.fixed_ticket_templates SET title=$1->>'title',description=$1->>'description',
      usage_method=$1->>'usageMethod',usage_instructions=$1->>'usageInstructions',status=$1->>'status',
      requires_location=($1->>'requiresLocation')::boolean,redemption_locations=$1->'redemptionLocations',
      schedule_type=$3,schedule_month=$4,schedule_day=$5,schedule_weekday=$6,expiry_mode=$7,expiry_date=$8,expiry_days=$9,
      quota=$10,accent=$2->>'accent',allowed_tier_keys=ARRAY(SELECT jsonb_array_elements_text($2->'allowedTierKeys')),
      notify_line=($2->>'notifyLine')::boolean,notify_time=$11,calendar_enabled=$12,updated_by=$13,updated_at=clock_timestamp()
      WHERE fixed_ticket_id=$14 RETURNING fixed_ticket_id
   $save$,t.runtime_schema) INTO saved USING def,p_settings,schedule,schedule_month,schedule_day,weekday,expiry,expiry_at,
     expiry_days,capacity,notify_at,show_calendar,p_actor,p_id;
 END IF;
 IF saved IS NULL THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
 result:=jsonb_build_object('business',t.slug,'id',saved);
 INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
   VALUES(p_actor,t.id,'ROOT_MERCHANT_FIXED_TICKET_SAVED',jsonb_build_object('templateId',saved,'schedule',schedule));
 INSERT INTO platform_private.requests(request_id,actor,operation,payload_hash,result)
   VALUES(p_request_id,p_actor,'root_merchant_fixed_ticket_settings',h,result);
 RETURN result;
END $fn$;
REVOKE ALL ON FUNCTION public.platform_root_merchant_fixed_ticket_settings(text,text,timestamptz,text,timestamptz,uuid,text,jsonb)
 FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_root_merchant_fixed_ticket_settings(text,text,timestamptz,text,timestamptz,uuid,text,jsonb)
 TO service_role;
NOTIFY pgrst,'reload schema';

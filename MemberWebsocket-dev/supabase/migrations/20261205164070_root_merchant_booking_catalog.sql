-- Configuration only. The regular price publishing, booking, and roster
-- transactions keep their own authority. Changes to existing metadata may
-- not rewrite prices or identify a service by its display name.
CREATE FUNCTION public.platform_root_merchant_booking_catalog(
 p_actor text,p_slug text,p_issued_at timestamptz,p_command text,
 p_service_id uuid DEFAULT NULL,p_expected_updated_at timestamptz DEFAULT NULL,
 p_request_id uuid DEFAULT NULL,p_payload_hash text DEFAULT NULL,p_item jsonb DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE t platform_private.tenants; prior platform_private.requests; r jsonb;
 h text; service_name text; type_id uuid; type_name text; service_id uuid;
 system_service constant uuid:='00000000-0000-4000-8000-000000000010';
BEGIN
 IF p_command IN ('create','update') THEN
   PERFORM platform_private.booking_price_authority_lock();
 END IF;
 t:=platform_private.require_root_merchant_settings_target(p_actor,p_slug,p_issued_at);
 IF t.features->'booking' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;

 IF p_command='get' THEN
   EXECUTE format($read$
     SELECT jsonb_build_object('business',$1,'types',
       (SELECT coalesce(jsonb_agg(v ORDER BY (v->>'sortOrder')::integer,v->>'name',v->>'id'),'[]')
         FROM (SELECT jsonb_build_object('id',bt.id,'name',bt.name,'updatedAt',bt.updated_at,
           'sortOrder',bt.sort_order,'rewardMinutes',$3 AND r.minutes_per_point IS NOT NULL,
           'minutesPerPoint',CASE WHEN $3 THEN r.minutes_per_point END,
           'pointCardId',CASE WHEN $3 THEN r.point_card_id END) v FROM %1$I.booking_service_types bt
           LEFT JOIN %1$I.booking_service_type_rewards r ON r.service_type_id=bt.id) types),
       'canConfigureRewards',$3,
       'pointCards',CASE WHEN $3 THEN
         (SELECT coalesce(jsonb_agg(v ORDER BY v->>'title',v->>'id'),'[]') FROM (
           SELECT jsonb_build_object('id',pc.id,'title',pc.title) v FROM %1$I.point_cards pc
             WHERE pc.status='active' AND (pc.expiry_mode='unlimited' OR pc.expires_on >= (clock_timestamp() AT TIME ZONE 'Asia/Taipei')::date)
         ) cards) ELSE '[]'::jsonb END,
       'services',
       (SELECT coalesce(jsonb_agg(v ORDER BY v->>'title',v->>'id'),'[]') FROM (
         SELECT jsonb_build_object('id',s.id,'title',s.title,'typeId',bt.id,
          'durationMinutes',s.duration_minutes,'active',s.is_active,
          'requiresCompanionService',s.requires_companion_service,
          'femaleRequiresFemaleTechnician',s.female_requires_female_technician,'updatedAt',s.updated_at) v
         FROM %1$I.booking_services s LEFT JOIN %1$I.booking_service_types bt
           ON lower(btrim(bt.name))=lower(btrim(s.service_type))
         WHERE s.deleted_at IS NULL AND s.id<>$2) services))
   $read$,t.runtime_schema) INTO r USING t.slug,system_service,t.features->'points' IS NOT DISTINCT FROM 'true'::jsonb;
   RETURN r;
 END IF;
 IF p_command IS NULL OR p_command NOT IN ('create','update') OR p_request_id IS NULL
    OR coalesce(p_payload_hash,'') !~ '^[a-f0-9]{64}$'
    OR (p_command='create' AND (p_service_id IS NOT NULL OR p_expected_updated_at IS NOT NULL))
    OR (p_command='update' AND (p_service_id IS NULL OR p_service_id=system_service OR p_expected_updated_at IS NULL))
    OR jsonb_typeof(p_item) IS DISTINCT FROM 'object'
    OR NOT p_item ?& ARRAY['title','typeId','durationMinutes','active','requiresCompanionService','femaleRequiresFemaleTechnician']
    OR p_item - ARRAY['title','typeId','durationMinutes','active','requiresCompanionService','femaleRequiresFemaleTechnician','initialPrice']<>'{}'::jsonb
    OR jsonb_typeof(p_item->'title') IS DISTINCT FROM 'string'
    OR jsonb_typeof(p_item->'typeId') IS DISTINCT FROM 'string'
    OR (p_item->>'typeId') !~ '^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$'
    OR jsonb_typeof(p_item->'durationMinutes') IS DISTINCT FROM 'number'
    OR (p_item->>'durationMinutes') !~ '^[1-9][0-9]{0,2}$'
    OR jsonb_typeof(p_item->'active') IS DISTINCT FROM 'boolean'
    OR jsonb_typeof(p_item->'requiresCompanionService') IS DISTINCT FROM 'boolean'
    OR jsonb_typeof(p_item->'femaleRequiresFemaleTechnician') IS DISTINCT FROM 'boolean'
    OR (p_command='update' AND p_item ? 'initialPrice')
    OR (p_command='create' AND (jsonb_typeof(p_item->'initialPrice') IS DISTINCT FROM 'number'
      OR (p_item->>'initialPrice') !~ '^(0|[1-9][0-9]{0,7})$'))
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 service_name:=btrim(p_item->>'title');
 IF char_length(service_name) NOT BETWEEN 1 AND 100 OR service_name~'[[:cntrl:]]'
    OR (p_item->>'durationMinutes')::integer NOT BETWEEN 1 AND 720
    OR (p_command='create' AND (p_item->>'initialPrice')::integer >10000000)
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;

 PERFORM pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));
 h:=encode(sha256(convert_to(t.id::text||':'||p_payload_hash,'UTF8')),'hex');
 SELECT * INTO prior FROM platform_private.requests WHERE request_id=p_request_id;
 IF FOUND THEN
   IF prior.actor IS DISTINCT FROM p_actor OR prior.operation IS DISTINCT FROM 'root_merchant_booking_catalog'
     OR prior.payload_hash IS DISTINCT FROM h THEN RAISE EXCEPTION 'PLATFORM_REQUEST_CONFLICT'; END IF;
   RETURN prior.result;
 END IF;
 type_id:=(p_item->>'typeId')::uuid;
 EXECUTE format('SELECT name FROM %I.booking_service_types WHERE id=$1 FOR SHARE',t.runtime_schema)
   INTO type_name USING type_id;
 IF type_name IS NULL THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;

 IF p_command='create' THEN
   EXECUTE format($insert$
    INSERT INTO %I.booking_services (title,description,service_type,duration_minutes,price_amount,
       counts_toward_membership,is_active,requires_companion_service,female_requires_female_technician,created_by)
    VALUES ($1,'__TYPE__:'||$2,$2,($3->>'durationMinutes')::integer,($3->>'initialPrice')::integer,
       true,($3->>'active')::boolean,($3->>'requiresCompanionService')::boolean,
       ($3->>'femaleRequiresFemaleTechnician')::boolean,$4)
    RETURNING id
   $insert$,t.runtime_schema) INTO service_id USING service_name,type_name,p_item,p_actor;
 ELSE
   EXECUTE format($update$
    UPDATE %I.booking_services SET title=$1,description='__TYPE__:'||$2,service_type=$2,
       duration_minutes=($3->>'durationMinutes')::integer,is_active=($3->>'active')::boolean,
       requires_companion_service=($3->>'requiresCompanionService')::boolean,
       female_requires_female_technician=($3->>'femaleRequiresFemaleTechnician')::boolean,
       updated_at=clock_timestamp()
    WHERE id=$4 AND deleted_at IS NULL AND updated_at=$5 RETURNING id
   $update$,t.runtime_schema) INTO service_id USING service_name,type_name,p_item,p_service_id,p_expected_updated_at;
   IF service_id IS NULL THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
 END IF;
 r:=jsonb_build_object('business',t.slug,'id',service_id);
 INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
   VALUES(p_actor,t.id,'ROOT_MERCHANT_BOOKING_SERVICE_SAVED',r-'business'||jsonb_build_object('operation',p_command));
 INSERT INTO platform_private.requests(request_id,actor,operation,payload_hash,result)
   VALUES(p_request_id,p_actor,'root_merchant_booking_catalog',h,r);
 RETURN r;
END $fn$;
REVOKE ALL ON FUNCTION public.platform_root_merchant_booking_catalog(text,text,timestamptz,text,uuid,timestamptz,uuid,text,jsonb)
 FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_root_merchant_booking_catalog(text,text,timestamptz,text,uuid,timestamptz,uuid,text,jsonb)
 TO service_role;

-- Reuse native type edits, including any item/active-reservation consistency
-- updates. The caller cannot invoke any other merchant transaction.
CREATE FUNCTION public.platform_root_merchant_booking_type(
 p_actor text,p_slug text,p_issued_at timestamptz,p_type_id uuid,p_expected_updated_at timestamptz,
 p_request_id uuid,p_payload_hash text,p_name text,p_reward_minutes integer,p_reward_card uuid
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE t platform_private.tenants; prior platform_private.requests; r jsonb; h text;
 current_version timestamptz; existing_reward boolean;
BEGIN
 PERFORM platform_private.booking_price_authority_lock();
 t:=platform_private.require_root_merchant_settings_target(p_actor,p_slug,p_issued_at);
 IF t.features->'booking' IS DISTINCT FROM 'true'::jsonb
   OR (p_reward_card IS NOT NULL AND t.features->'points' IS DISTINCT FROM 'true'::jsonb)
 THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;
 IF (p_type_id IS NULL)<>(p_expected_updated_at IS NULL) OR p_request_id IS NULL
   OR coalesce(p_payload_hash,'') !~ '^[a-f0-9]{64}$' OR p_name IS NULL
   OR char_length(btrim(p_name)) NOT BETWEEN 1 AND 80 OR p_name~'[[:cntrl:]]'
   OR (p_reward_minutes IS NULL)<>(p_reward_card IS NULL)
   OR p_reward_minutes NOT BETWEEN 1 AND 10080
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));
 h:=encode(sha256(convert_to(t.id::text||':'||p_payload_hash,'UTF8')),'hex');
 SELECT * INTO prior FROM platform_private.requests WHERE request_id=p_request_id;
 IF FOUND THEN
    IF prior.actor IS DISTINCT FROM p_actor OR prior.operation IS DISTINCT FROM 'root_merchant_booking_type'
      OR prior.payload_hash IS DISTINCT FROM h THEN RAISE EXCEPTION 'PLATFORM_REQUEST_CONFLICT'; END IF;
    RETURN prior.result;
 END IF;
 IF p_type_id IS NOT NULL THEN
   -- Native booking writes are serialized by the price-authority lock
   -- before taking any type or reward locks in the selected tenant.
   EXECUTE format('SELECT updated_at FROM %I.booking_service_types WHERE id=$1 FOR UPDATE',t.runtime_schema)
     INTO current_version USING p_type_id;
   IF current_version IS DISTINCT FROM p_expected_updated_at THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
   IF t.features->'points' IS DISTINCT FROM 'true'::jsonb THEN
     EXECUTE format('SELECT EXISTS(SELECT 1 FROM %I.booking_service_type_rewards WHERE service_type_id=$1)',t.runtime_schema)
       INTO existing_reward USING p_type_id;
     IF existing_reward THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;
   END IF;
 END IF;
 BEGIN
   EXECUTE format('SELECT %I.save_booking_service_type($1,$2,$3,$4,$5)',t.runtime_schema)
     INTO r USING p_type_id,btrim(p_name),p_reward_minutes,p_reward_card,p_actor;
 EXCEPTION WHEN raise_exception OR unique_violation THEN
   IF SQLERRM IN ('DUPLICATE_SERVICE_TYPE','BOOKING_SERVICE_TYPE_NOT_FOUND','BOOKING_REWARD_POINT_CARD_UNAVAILABLE')
     OR SQLSTATE='23505' THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
   RAISE;
 END;
 IF r->>'id' IS NULL THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
 r:=jsonb_build_object('business',t.slug,'id',r->>'id');
 INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
    VALUES(p_actor,t.id,'ROOT_MERCHANT_BOOKING_TYPE_SAVED',r-'business');
 INSERT INTO platform_private.requests(request_id,actor,operation,payload_hash,result)
    VALUES(p_request_id,p_actor,'root_merchant_booking_type',h,r);
 RETURN r;
END $fn$;
REVOKE ALL ON FUNCTION public.platform_root_merchant_booking_type(text,text,timestamptz,uuid,timestamptz,uuid,text,text,integer,uuid)
 FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_root_merchant_booking_type(text,text,timestamptz,uuid,timestamptz,uuid,text,text,integer,uuid)
 TO service_role;
NOTIFY pgrst,'reload schema';

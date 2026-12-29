-- An authorized root edits preset text, but cannot send a message, schedule
-- delivery or fetch recipient information through this endpoint.
CREATE FUNCTION public.platform_root_merchant_grant_messages(
 p_actor text,p_slug text,p_issued_at timestamptz,p_id text DEFAULT NULL,
 p_expected_updated_at timestamptz DEFAULT NULL,p_request_id uuid DEFAULT NULL,
 p_payload_hash text DEFAULT NULL,p_preset jsonb DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE t platform_private.tenants; result jsonb; prior platform_private.requests; h text; saved text;
BEGIN
 t:=platform_private.require_root_merchant_settings_target(p_actor,p_slug,p_issued_at);
 IF t.features->'membership' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;
 IF p_preset IS NULL THEN
    EXECUTE format($read$SELECT jsonb_build_object('business',$1,
      'presets',coalesce(jsonb_agg(jsonb_build_object('id',preset_id,'title',title,'message',message,
        'status',status,'sortOrder',sort_order,'updatedAt',updated_at) ORDER BY sort_order,title,preset_id),'[]'))
      FROM %I.grant_message_presets
    $read$,t.runtime_schema) INTO result USING t.slug;
    RETURN result;
 END IF;
 IF p_request_id IS NULL OR coalesce(p_payload_hash,'') !~ '^[a-f0-9]{64}$'
    OR (p_id IS NULL)<>(p_expected_updated_at IS NULL) OR (p_id IS NOT NULL AND p_id !~ '^[A-Za-z0-9_-]{1,120}$')
    OR jsonb_typeof(p_preset) IS DISTINCT FROM 'object'
    OR p_preset-ARRAY['title','message','status','sortOrder']<>'{}'::jsonb
    OR jsonb_typeof(p_preset->'title') IS DISTINCT FROM 'string'
    OR char_length(btrim(p_preset->>'title')) NOT BETWEEN 1 AND 80 OR p_preset->>'title'~'[[:cntrl:]]'
    OR jsonb_typeof(p_preset->'message') IS DISTINCT FROM 'string'
    OR char_length(btrim(p_preset->>'message')) NOT BETWEEN 1 AND 1000
    OR replace(replace(p_preset->>'message',chr(10),''),chr(13),'')~'[[:cntrl:]]'
    OR jsonb_typeof(p_preset->'status') IS DISTINCT FROM 'string' OR p_preset->>'status' NOT IN ('active','archived')
    OR jsonb_typeof(p_preset->'sortOrder') IS DISTINCT FROM 'number' OR p_preset->>'sortOrder' !~ '^(0|[1-9][0-9]{0,5})$'
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 IF (p_preset->>'sortOrder')::int>100000 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));
 h:=encode(sha256(convert_to(t.id::text||':'||p_payload_hash,'UTF8')),'hex');
 SELECT * INTO prior FROM platform_private.requests WHERE request_id=p_request_id;
 IF FOUND THEN
    IF prior.actor IS DISTINCT FROM p_actor OR prior.operation IS DISTINCT FROM 'root_merchant_grant_messages'
       OR prior.payload_hash IS DISTINCT FROM h THEN RAISE EXCEPTION 'PLATFORM_REQUEST_CONFLICT'; END IF;
    RETURN prior.result;
 END IF;
 IF p_id IS NULL THEN
   EXECUTE format($insert$ INSERT INTO %I.grant_message_presets(preset_id,title,message,status,sort_order,created_by,updated_by)
     VALUES('GMP-'||upper(substr(replace(gen_random_uuid()::text,'-',''),1,16)),btrim($1->>'title'),
       btrim($1->>'message'),$1->>'status',($1->>'sortOrder')::int,$2,$2) RETURNING preset_id
   $insert$,t.runtime_schema) INTO saved USING p_preset,p_actor;
 ELSE
   EXECUTE format($save$UPDATE %I.grant_message_presets SET title=btrim($1->>'title'),message=btrim($1->>'message'),
      status=$1->>'status',sort_order=($1->>'sortOrder')::int,updated_by=$2,updated_at=clock_timestamp()
      WHERE preset_id=$3 AND updated_at=$4 RETURNING preset_id
   $save$,t.runtime_schema) INTO saved USING p_preset,p_actor,p_id,p_expected_updated_at;
 END IF;
 IF saved IS NULL THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
 result:=jsonb_build_object('business',t.slug,'id',saved);
 EXECUTE format('INSERT INTO %I.realtime_events(scope,event_type) VALUES (''admin'',''admin.grant-message-presets.save'')',t.runtime_schema);
 INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
   VALUES(p_actor,t.id,'ROOT_MERCHANT_GRANT_MESSAGE_PRESET_SAVED',jsonb_build_object('presetId',saved));
 INSERT INTO platform_private.requests(request_id,actor,operation,payload_hash,result)
   VALUES(p_request_id,p_actor,'root_merchant_grant_messages',h,result);
 RETURN result;
END $fn$;
REVOKE ALL ON FUNCTION public.platform_root_merchant_grant_messages(text,text,timestamptz,text,timestamptz,uuid,text,jsonb)
 FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_root_merchant_grant_messages(text,text,timestamptz,text,timestamptz,uuid,text,jsonb)
 TO service_role;
NOTIFY pgrst,'reload schema';

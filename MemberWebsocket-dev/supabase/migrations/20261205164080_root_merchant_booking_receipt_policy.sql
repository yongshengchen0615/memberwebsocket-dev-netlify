-- Store-service policy and allowed receipt geofences are configuration,
-- never a projection of uploaded receipts or actual member coordinates.
CREATE FUNCTION public.platform_root_merchant_booking_receipt_policy(
 p_actor text,p_slug text,p_issued_at timestamptz,p_expected_updated_at timestamptz DEFAULT NULL,
 p_request_id uuid DEFAULT NULL,p_payload_hash text DEFAULT NULL,p_settings jsonb DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE t platform_private.tenants; prior platform_private.requests; r jsonb;
 h text; allow_snapshot boolean; point jsonb; locations jsonb:='[]'::jsonb;
 minutes integer; location_required boolean; updated_count integer;
 store_id constant uuid:='00000000-0000-4000-8000-000000000010';
BEGIN
 IF p_settings IS NOT NULL THEN PERFORM platform_private.booking_price_authority_lock(); END IF;
 t:=platform_private.require_root_merchant_settings_target(p_actor,p_slug,p_issued_at);
 IF t.features->'booking' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;
 allow_snapshot:=t.features->'points' IS NOT DISTINCT FROM 'true'::jsonb
                 OR t.features->'events' IS NOT DISTINCT FROM 'true'::jsonb
                 OR t.features->'calendar' IS NOT DISTINCT FROM 'true'::jsonb;
 IF p_settings IS NULL THEN
   EXECUTE format($q$
      SELECT jsonb_build_object('business',$1,'updatedAt',b.updated_at,
        'storeMinutes',s.duration_minutes,'canConfigureSnapshot',$2,
        'snapshotRequired',CASE WHEN $2 THEN b.snapshot_location_required END,
        'locations',CASE WHEN $2 THEN b.snapshot_locations END)
      FROM %1$I.booking_settings b JOIN %1$I.booking_services s ON s.id=$3 AND s.deleted_at IS NULL
      WHERE b.id=1
   $q$,t.runtime_schema) INTO r USING t.slug,allow_snapshot,store_id;
   IF r IS NULL THEN RAISE EXCEPTION 'BUSINESS_FORBIDDEN'; END IF;
   RETURN r;
 END IF;
 IF p_expected_updated_at IS NULL OR p_request_id IS NULL OR coalesce(p_payload_hash,'') !~ '^[a-f0-9]{64}$'
   OR jsonb_typeof(p_settings) IS DISTINCT FROM 'object'
   OR p_settings - ARRAY['storeMinutes','snapshotRequired','locations']<>'{}'::jsonb
   OR jsonb_typeof(p_settings->'storeMinutes') IS DISTINCT FROM 'number'
   OR (p_settings->>'storeMinutes') !~ '^[1-9][0-9]{0,2}$'
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 minutes:=(p_settings->>'storeMinutes')::integer;
 IF minutes NOT BETWEEN 1 AND 720 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 IF NOT allow_snapshot AND (p_settings ? 'locations' OR p_settings ? 'snapshotRequired') THEN
   RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED';
 END IF;
 IF p_settings ? 'locations' OR p_settings ? 'snapshotRequired' THEN
   IF jsonb_typeof(p_settings->'snapshotRequired') IS DISTINCT FROM 'boolean'
     OR jsonb_typeof(p_settings->'locations') IS DISTINCT FROM 'array'
   THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
   location_required:=(p_settings->>'snapshotRequired')::boolean;
   IF jsonb_array_length(p_settings->'locations')>20 OR (location_required AND jsonb_array_length(p_settings->'locations')=0)
   THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
   FOR point IN SELECT value FROM jsonb_array_elements(p_settings->'locations') LOOP
    IF jsonb_typeof(point) IS DISTINCT FROM 'object'
      OR point - ARRAY['name','latitude','longitude','radiusMeters']<>'{}'::jsonb
      OR jsonb_typeof(point->'name') IS DISTINCT FROM 'string'
      OR btrim(point->>'name')~'[[:cntrl:]]' OR char_length(btrim(point->>'name')) NOT BETWEEN 1 AND 100
      OR jsonb_typeof(point->'latitude') IS DISTINCT FROM 'number'
      OR jsonb_typeof(point->'longitude') IS DISTINCT FROM 'number'
      OR jsonb_typeof(point->'radiusMeters') IS DISTINCT FROM 'number'
      OR (point->>'radiusMeters') !~ '^[1-9][0-9]{0,3}$'
    THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
    IF (point->>'latitude')::numeric NOT BETWEEN -90 AND 90
      OR (point->>'longitude')::numeric NOT BETWEEN -180 AND 180
      OR (point->>'radiusMeters')::integer NOT BETWEEN 50 AND 2000
    THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
    locations:=locations||jsonb_build_array(jsonb_set(point,'{name}',to_jsonb(btrim(point->>'name'))));
   END LOOP;
 END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));
 h:=encode(sha256(convert_to(t.id::text||':'||p_payload_hash,'UTF8')),'hex');
 SELECT * INTO prior FROM platform_private.requests WHERE request_id=p_request_id;
 IF FOUND THEN
   IF prior.actor IS DISTINCT FROM p_actor OR prior.operation IS DISTINCT FROM 'root_merchant_booking_receipt_policy'
     OR prior.payload_hash IS DISTINCT FROM h THEN RAISE EXCEPTION 'PLATFORM_REQUEST_CONFLICT'; END IF;
   RETURN prior.result;
 END IF;
 -- Same row and lock order as the merchant's ordinary shared-settings save.
 EXECUTE format($u$
   UPDATE %I.booking_settings SET snapshot_location_required=coalesce($1,snapshot_location_required),
      snapshot_locations=CASE WHEN $1 IS NULL THEN snapshot_locations ELSE $2 END,
      updated_by=$3,updated_at=clock_timestamp()
   WHERE id=1 AND updated_at=$4 RETURNING jsonb_build_object('updatedAt',updated_at)
 $u$,t.runtime_schema) INTO r USING location_required,locations,p_actor,p_expected_updated_at;
 IF r IS NULL THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
 EXECUTE format('UPDATE %I.booking_services SET duration_minutes=$1,updated_at=clock_timestamp()
   WHERE id=$2 AND deleted_at IS NULL',t.runtime_schema) USING minutes,store_id;
 GET DIAGNOSTICS updated_count=ROW_COUNT;
 IF updated_count<>1 THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
 r:=r||jsonb_build_object('business',t.slug);
 INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail) VALUES
   (p_actor,t.id,'ROOT_MERCHANT_BOOKING_RECEIPT_POLICY_SAVED',jsonb_build_object('storeMinutes',minutes,
     'snapshotChanged',location_required IS NOT NULL,'configuredLocationCount',jsonb_array_length(locations)));
 INSERT INTO platform_private.requests(request_id,actor,operation,payload_hash,result)
    VALUES(p_request_id,p_actor,'root_merchant_booking_receipt_policy',h,r);
 RETURN r;
END $fn$;
REVOKE ALL ON FUNCTION public.platform_root_merchant_booking_receipt_policy(text,text,timestamptz,timestamptz,uuid,text,jsonb)
 FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_root_merchant_booking_receipt_policy(text,text,timestamptz,timestamptz,uuid,text,jsonb)
 TO service_role;
NOTIFY pgrst,'reload schema';

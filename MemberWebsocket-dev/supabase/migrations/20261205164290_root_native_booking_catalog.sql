-- Named catalog operations only, never a schema or function chosen by the
-- client. Reuse native type/batch constraints and checked price publications.
CREATE FUNCTION public.platform_root_native_booking_catalog(
 p_slug text,p_session_hash text,p_action text,p_input jsonb DEFAULT '{}'::jsonb
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE a jsonb; t platform_private.tenants; actor text; issued timestamptz; p text;
 id uuid; minutes int; card uuid; version_at timestamptz; expected timestamptz; op jsonb;
 operations jsonb:='[]'; kind text; current_price jsonb; base_price int; result jsonb; details jsonb:='{}';
 price_command text; price_proof jsonb; old_type text; next_type text; matching boolean; req uuid; h text; prior platform_private.requests;
 store_id constant uuid:='00000000-0000-4000-8000-000000000010';
BEGIN
 IF p_action IS NULL OR p_action NOT IN ('admin.booking.type.create','admin.booking.type.update','admin.booking.type.delete',
   'admin.booking.type.reorder','admin.booking.service.save','admin.booking.service.delete','admin.booking.services.batch',
   'admin.booking.price.catalog','admin.booking.price.publish','admin.booking.price.reschedule','admin.booking.price.cancel')
   OR jsonb_typeof(p_input) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 a:=public.platform_root_merchant_workbench_session(p_slug,'admin',p_session_hash);
 SELECT * INTO STRICT t FROM platform_private.tenants tenant WHERE tenant.id=(a->>'tenantId')::uuid;
 p:=t.runtime_schema;
 IF p_action<>'admin.booking.price.catalog' THEN
  PERFORM platform_private.booking_price_authority_lock();
  a:=platform_private.lock_root_native_workbench_session_target(p_slug,'admin',p_session_hash,t.id,p);
  SELECT * INTO STRICT t FROM platform_private.tenants tenant WHERE tenant.id=t.id;
 END IF;
 actor:=a->>'actor'; issued:=(a->>'issuedAt')::timestamptz;
 IF t.features->'booking' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;
 IF p_action IN ('admin.booking.price.catalog','admin.booking.price.publish','admin.booking.price.reschedule','admin.booking.price.cancel') THEN
  price_command:=substring(p_action from length('admin.booking.price.')+1);
  IF price_command='catalog' THEN price_command:='get'; END IF;
  result:=public.platform_root_merchant_booking_prices(actor,p_slug,issued,price_command,
   (p_input->>'serviceId')::uuid,(p_input->>'publicationId')::uuid,(p_input->>'expectedPriceVersion')::uuid,
   (p_input->>'priceAmount')::int,(p_input->>'publishAt')::timestamptz,(p_input->>'expectedUpdatedAt')::timestamptz,
   (p_input->>'requestId')::uuid,p_input->>'payloadHash');
  IF price_command='get' THEN RETURN jsonb_build_object('publications',result->'publications'); END IF;
  RETURN jsonb_build_object('publication',result);
 END IF;

 req:=(p_input->>'requestId')::uuid;
 IF req IS NULL OR coalesce(p_input->>'payloadHash','')!~'^[a-f0-9]{64}$' THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(req::text,0));
 h:=encode(sha256(convert_to(t.id::text||':'||(p_input->>'payloadHash'),'UTF8')),'hex');
 SELECT * INTO prior FROM platform_private.requests WHERE request_id=req;
 IF FOUND THEN
  IF prior.actor IS DISTINCT FROM actor OR prior.operation IS DISTINCT FROM 'native_root_booking_catalog'
    OR prior.payload_hash IS DISTINCT FROM h THEN RAISE EXCEPTION 'PLATFORM_REQUEST_CONFLICT'; END IF;
  RETURN prior.result;
 END IF;

 IF p_action IN ('admin.booking.type.create','admin.booking.type.update','admin.booking.type.delete') THEN
   id:=(p_input->>'typeId')::uuid;
   IF p_action<>'admin.booking.type.create' THEN
    expected:=(p_input->>'expectedUpdatedAt')::timestamptz;
    EXECUTE format('SELECT updated_at,name FROM %I.booking_service_types WHERE id=$1 FOR UPDATE',p) INTO version_at,old_type USING id;
    IF expected IS NULL OR version_at IS DISTINCT FROM expected THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
   END IF;
   IF p_action='admin.booking.type.delete' THEN
     EXECUTE format('SELECT %I.delete_booking_service_type($1,$2)',p) USING id,actor;
     result:=jsonb_build_object('deleted',true);
   ELSE
    IF t.features->'points'='true'::jsonb AND (p_input ? 'rewardMinutesPerPoint' AND p_input ? 'rewardPointCardId') THEN
     minutes:=(p_input->>'rewardMinutesPerPoint')::int;
     card:=(p_input->>'rewardPointCardId')::uuid;
    ELSIF id IS NOT NULL THEN
     EXECUTE format('SELECT minutes_per_point,point_card_id FROM %I.booking_service_type_rewards WHERE service_type_id=$1',p)
       INTO minutes,card USING id;
     IF minutes IS NOT NULL AND t.features->'points' IS DISTINCT FROM 'true'::jsonb THEN
      -- A normal rename must not revalidate or clear an existing reward
      -- whose feature is now disabled. Use the current canonical rename
      -- behavior without touching the preserved reward row.
      IF EXISTS(SELECT 1 FROM jsonb_each(p_input) e WHERE e.key IN ('rewardMinutesPerPoint','rewardPointCardId'))
        THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;
      next_type:=btrim(p_input->>'name');
      IF length(coalesce(next_type,'')) NOT BETWEEN 1 AND 80 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
      EXECUTE format('SELECT EXISTS(SELECT 1 FROM %I.booking_service_types WHERE id<>$1 AND lower(btrim(name))=lower($2))',p)
        INTO matching USING id,next_type;
      IF matching THEN RAISE EXCEPTION 'DUPLICATE_SERVICE_TYPE'; END IF;
      EXECUTE format('UPDATE %I.booking_service_types SET name=$1,updated_at=clock_timestamp()
        WHERE id=$2',p) USING next_type,id;
      IF lower(btrim(old_type))<>lower(next_type) THEN
       EXECUTE format($rename$
        UPDATE %I.booking_services SET service_type=$1,description='__TYPE__:'||$1
        WHERE counts_toward_membership IS DISTINCT FROM false AND lower(btrim(service_type))=lower(btrim($2))
       $rename$,p) USING next_type,old_type;
       EXECUTE format($rename$
        UPDATE %1$I.booking_items i SET service_type=$1 FROM %1$I.bookings b
         WHERE b.id=i.booking_id AND b.status IN ('pending','confirmed') AND lower(btrim(i.service_type))=lower(btrim($2))
       $rename$,p) USING next_type,old_type;
       EXECUTE format($rename$
        UPDATE %1$I.booking_participant_items i SET service_type=$1 FROM %1$I.booking_participants p
         JOIN %1$I.bookings b ON b.id=p.booking_id
         WHERE p.id=i.participant_id AND b.status IN ('pending','confirmed') AND lower(btrim(i.service_type))=lower(btrim($2))
       $rename$,p) USING next_type,old_type;
      END IF;
      result:=jsonb_build_object('id',id);
     END IF;
    END IF;
    IF result IS NULL THEN
      EXECUTE format('SELECT %I.save_booking_service_type($1,$2,$3,$4,$5)',p)
        INTO result USING id,p_input->>'name',minutes,card,actor;
    END IF;
   END IF;
   details:=jsonb_build_object('typeId',coalesce(to_jsonb(id),result->'id'));
 ELSIF p_action='admin.booking.type.reorder' THEN
   PERFORM public.platform_root_merchant_catalog_order(actor,p_slug,issued,'booking-types',p_input->'order');
   result:=jsonb_build_object('reordered',true);
 ELSE
   IF jsonb_typeof(p_input->'operations') IS DISTINCT FROM 'array' OR jsonb_array_length(p_input->'operations') NOT BETWEEN 1 AND 100
   THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
   FOR op IN SELECT value FROM jsonb_array_elements(p_input->'operations') LOOP
    kind:=op->>'op';
    IF kind IS NULL OR kind NOT IN ('create','update','delete') THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
    IF kind<>'create' THEN
      id:=(op->>'serviceId')::uuid;
      IF id IS NULL OR id=store_id OR op->>'expectedUpdatedAt' IS NULL THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
    END IF;
    IF p_input->'scheduledPrices'='true'::jsonb AND kind='update'
       AND to_regclass(format('%I.booking_services_priced',p)) IS NOT NULL THEN
      price_proof:=op->'priceProof';
      EXECUTE format('SELECT %I.booking_price_resolve($1)',p) INTO current_price USING id;
      EXECUTE format('SELECT price_amount FROM %I.booking_services WHERE id=$1 AND deleted_at IS NULL FOR UPDATE',p)
       INTO base_price USING id;
      IF base_price IS NULL OR jsonb_typeof(price_proof) IS DISTINCT FROM 'object'
       OR price_proof->>'priceVersion' IS DISTINCT FROM current_price->>'priceVersion'
       OR price_proof->'priceAmount' IS DISTINCT FROM current_price->'priceAmount'
       OR op->'priceAmount' IS DISTINCT FROM current_price->'priceAmount'
      THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
      op:=jsonb_set(op,'{priceAmount}',to_jsonb(base_price));
    END IF;
    operations:=operations||jsonb_build_array(op-'priceProof');
   END LOOP;
   EXECUTE format('SELECT %I.apply_booking_service_batch($1,$2)',p) INTO result USING operations,actor;
   details:=jsonb_build_object('operationCount',jsonb_array_length(operations),'summary',result);
   result:=jsonb_build_object('summary',result);
 END IF;
 INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
   VALUES(actor,t.id,'ROOT_NATIVE_BOOKING_CATALOG_UPDATED',details||jsonb_build_object('action',p_action));
 INSERT INTO platform_private.requests(request_id,actor,operation,payload_hash,result)
   VALUES(req,actor,'native_root_booking_catalog',h,result);
 EXECUTE format('INSERT INTO %I.realtime_events(scope,event_type) VALUES (''member'',$1),(''admin'',$1)',p) USING p_action;
 RETURN result;
END $fn$;
REVOKE ALL ON FUNCTION public.platform_root_native_booking_catalog(text,text,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_root_native_booking_catalog(text,text,text,jsonb) TO service_role;
NOTIFY pgrst,'reload schema';

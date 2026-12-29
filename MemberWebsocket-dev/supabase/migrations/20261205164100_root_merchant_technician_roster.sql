-- Scope root access to public scheduling metadata. Pairing, approval,
-- technician applications, and LINE identities are never read or written.
CREATE FUNCTION public.platform_root_merchant_technician_roster(
 p_actor text,p_slug text,p_issued_at timestamptz,p_technician uuid DEFAULT NULL,
 p_expected_updated_at timestamptz DEFAULT NULL,p_request_id uuid DEFAULT NULL,
 p_payload_hash text DEFAULT NULL,p_profile jsonb DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE t platform_private.tenants; result jsonb; prior platform_private.requests;
 h text; tech_id uuid; is_primary boolean; allowed uuid[]; valid_count integer;
 store_id constant uuid:='00000000-0000-4000-8000-000000000010';
BEGIN
 IF p_profile IS NOT NULL THEN PERFORM platform_private.booking_price_authority_lock(); END IF;
 t:=platform_private.require_root_merchant_settings_target(p_actor,p_slug,p_issued_at);
 IF t.features->'booking' IS DISTINCT FROM 'true'::jsonb OR t.features->'technician'='false'::jsonb
 THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;

 IF p_profile IS NULL THEN
    EXECUTE format($q$
     SELECT jsonb_build_object('business',$1,'technicians',(
        SELECT coalesce(jsonb_agg(jsonb_build_object('id',k.id,'name',k.name,'active',k.is_active,
          'gender',k.gender,'sortOrder',k.sort_order,'allowedServiceIds',coalesce(to_jsonb(k.allowed_service_ids),'[]'::jsonb),
          'updatedAt',k.updated_at) ORDER BY k.sort_order,k.name,k.id),'[]') FROM %1$I.booking_technicians k
        WHERE to_jsonb(k)->>'removed_at' IS NULL),
       'services',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',s.id,'title',s.title)
        ORDER BY s.title,s.id),'[]') FROM %1$I.booking_services s WHERE s.deleted_at IS NULL AND s.is_active AND s.id<>$2))
    $q$,t.runtime_schema) INTO result USING t.slug,store_id;
    RETURN result;
 END IF;

 IF p_request_id IS NULL OR coalesce(p_payload_hash,'') !~ '^[a-f0-9]{64}$'
    OR (p_technician IS NULL)<>(p_expected_updated_at IS NULL)
    OR jsonb_typeof(p_profile) IS DISTINCT FROM 'object'
    OR p_profile - ARRAY['name','gender','sortOrder','active','serviceIds']<>'{}'::jsonb
    OR jsonb_typeof(p_profile->'name') IS DISTINCT FROM 'string'
    OR char_length(btrim(p_profile->>'name')) NOT BETWEEN 1 AND 80 OR p_profile->>'name'~'[[:cntrl:]]'
    OR jsonb_typeof(p_profile->'gender') IS DISTINCT FROM 'string'
    OR (p_profile->>'gender') NOT IN ('male','female')
    OR jsonb_typeof(p_profile->'sortOrder') IS DISTINCT FROM 'number' OR (p_profile->>'sortOrder') !~ '^(0|[1-9][0-9]{0,3})$'
    OR jsonb_typeof(p_profile->'active') IS DISTINCT FROM 'boolean'
    OR jsonb_typeof(p_profile->'serviceIds') IS DISTINCT FROM 'array'
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 IF jsonb_array_length(p_profile->'serviceIds')>200 OR EXISTS(
    SELECT 1 FROM jsonb_array_elements(p_profile->'serviceIds') v(x)
    WHERE jsonb_typeof(v.x) IS DISTINCT FROM 'string'
      OR (v.x#>>'{}') !~ '^[a-fA-F0-9]{8}(-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}$')
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;

 PERFORM pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));
 h:=encode(sha256(convert_to(t.id::text||':'||p_payload_hash,'UTF8')),'hex');
 SELECT * INTO prior FROM platform_private.requests WHERE request_id=p_request_id;
 IF FOUND THEN
   IF prior.actor IS DISTINCT FROM p_actor OR prior.operation IS DISTINCT FROM 'root_merchant_technician_roster'
      OR prior.payload_hash IS DISTINCT FROM h THEN RAISE EXCEPTION 'PLATFORM_REQUEST_CONFLICT'; END IF;
   RETURN prior.result;
 END IF;

 SELECT coalesce(array_agg(DISTINCT a.x::uuid),'{}'::uuid[]) INTO allowed
    FROM jsonb_array_elements_text(p_profile->'serviceIds') a(x);
 IF cardinality(allowed)<>jsonb_array_length(p_profile->'serviceIds') OR store_id=ANY(allowed)
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 IF (p_profile->>'active')::boolean AND cardinality(allowed)=0 THEN RAISE EXCEPTION 'TECHNICIAN_SERVICE_REQUIRED'; END IF;
 EXECUTE format('SELECT count(*)::int FROM (SELECT id FROM %I.booking_services
   WHERE id=ANY($1) AND is_active AND deleted_at IS NULL FOR SHARE) s',t.runtime_schema) INTO valid_count USING allowed;
 IF valid_count<>cardinality(allowed) THEN RAISE EXCEPTION 'INVALID_TECHNICIAN_SERVICES'; END IF;

 BEGIN
    IF p_technician IS NULL THEN
       EXECUTE format($i$INSERT INTO %I.booking_technicians(name,gender,sort_order,is_active,allowed_service_ids,created_by)
         VALUES(btrim($1->>'name'),$1->>'gender',($1->>'sortOrder')::integer,($1->>'active')::boolean,$2,$3)
         RETURNING id$i$,t.runtime_schema) INTO tech_id USING p_profile,allowed,p_actor;
    ELSE
       IF NOT (p_profile->>'active')::boolean THEN
          EXECUTE format('SELECT primary_technician_id=$1 FROM %I.booking_settings WHERE id=1 FOR SHARE',t.runtime_schema)
            INTO is_primary USING p_technician;
          IF is_primary THEN RAISE EXCEPTION 'BOOKING_PRIMARY_TECHNICIAN_DISABLED'; END IF;
       END IF;
       EXECUTE format($u$UPDATE %I.booking_technicians k
         SET name=btrim($1->>'name'),gender=$1->>'gender',sort_order=($1->>'sortOrder')::integer,
             is_active=($1->>'active')::boolean,allowed_service_ids=$2,updated_at=clock_timestamp()
         WHERE id=$3 AND updated_at=$4 AND to_jsonb(k)->>'removed_at' IS NULL RETURNING id$u$,t.runtime_schema)
          INTO tech_id USING p_profile,allowed,p_technician,p_expected_updated_at;
       IF tech_id IS NULL THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
    END IF;
 EXCEPTION WHEN unique_violation THEN RAISE EXCEPTION 'DUPLICATE_TECHNICIAN'; END;
 result:=jsonb_build_object('business',t.slug,'id',tech_id);
 INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
   VALUES(p_actor,t.id,'ROOT_MERCHANT_TECHNICIAN_ROSTER_SAVED',jsonb_build_object('technicianId',tech_id));
 INSERT INTO platform_private.requests(request_id,actor,operation,payload_hash,result)
   VALUES(p_request_id,p_actor,'root_merchant_technician_roster',h,result);
 RETURN result;
END $fn$;
REVOKE ALL ON FUNCTION public.platform_root_merchant_technician_roster(text,text,timestamptz,uuid,timestamptz,uuid,text,jsonb)
 FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_root_merchant_technician_roster(text,text,timestamptz,uuid,timestamptz,uuid,text,jsonb)
 TO service_role;
NOTIFY pgrst,'reload schema';

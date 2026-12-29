-- Selected-merchant booking rules. No appointment, member or payment
-- access is conferred by configuring a primary technician or capacity.
CREATE FUNCTION public.platform_root_merchant_booking_resources(
 p_actor text,p_slug text,p_issued_at timestamptz,p_expected_updated_at timestamptz DEFAULT NULL,
 p_max_party integer DEFAULT NULL,p_primary uuid DEFAULT NULL,p_require_primary boolean DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE t platform_private.tenants; result jsonb; allowed boolean;
BEGIN
 IF p_max_party IS NOT NULL THEN PERFORM platform_private.booking_price_authority_lock(); END IF;
 t:=platform_private.require_root_merchant_settings_target(p_actor,p_slug,p_issued_at);
 IF t.features->'booking' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;
 IF p_max_party IS NULL THEN
   IF p_expected_updated_at IS NOT NULL OR p_primary IS NOT NULL OR p_require_primary IS NOT NULL
   THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
   EXECUTE format($read$
     SELECT jsonb_build_object('business',$1,'updatedAt',s.updated_at,'maxPartySize',s.max_party_size,
       'primaryTechnicianId',s.primary_technician_id,'requirePrimaryTechnician',s.require_primary_technician,
       'technicians',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',k.id,'name',k.name)
           ORDER BY k.sort_order,k.name,k.id),'[]') FROM %1$I.booking_technicians k
           WHERE k.is_active AND to_jsonb(k)->>'removed_at' IS NULL))
     FROM %1$I.booking_settings s WHERE id=1
   $read$,t.runtime_schema) INTO result USING t.slug;
 ELSE
   IF p_max_party NOT BETWEEN 1 AND 10 OR p_expected_updated_at IS NULL OR NOT isfinite(p_expected_updated_at)
      OR p_require_primary IS NULL OR (p_require_primary AND p_primary IS NULL)
   THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
   IF p_primary IS NOT NULL THEN
      EXECUTE format('SELECT is_active FROM %I.booking_technicians k WHERE id=$1 AND to_jsonb(k)->>''removed_at'' IS NULL FOR SHARE',
        t.runtime_schema) INTO allowed USING p_primary;
      IF allowed IS DISTINCT FROM true THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
   END IF;
   EXECUTE format($save$UPDATE %I.booking_settings SET max_party_size=$1,primary_technician_id=$2,
     require_primary_technician=$3,updated_by=$4,updated_at=clock_timestamp()
     WHERE id=1 AND updated_at=$5 RETURNING jsonb_build_object('business',$6,'updatedAt',updated_at)
   $save$,t.runtime_schema) INTO result USING p_max_party,p_primary,p_require_primary,p_actor,p_expected_updated_at,t.slug;
   IF result IS NULL THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
   INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
     VALUES(p_actor,t.id,'ROOT_MERCHANT_BOOKING_RESOURCES_SAVED',jsonb_build_object(
       'maxPartySize',p_max_party,'primaryTechnicianId',p_primary,'requirePrimaryTechnician',p_require_primary));
 END IF;
 IF result IS NULL THEN RAISE EXCEPTION 'BUSINESS_FORBIDDEN'; END IF;
 RETURN result;
END $fn$;
REVOKE ALL ON FUNCTION public.platform_root_merchant_booking_resources(text,text,timestamptz,timestamptz,integer,uuid,boolean)
 FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_root_merchant_booking_resources(text,text,timestamptz,timestamptz,integer,uuid,boolean)
 TO service_role;
NOTIFY pgrst,'reload schema';

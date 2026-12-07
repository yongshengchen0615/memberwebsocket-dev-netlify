-- Use the ordinary roster form contract. Editing a displayed profile must
-- not detach its approved LINE applicant or replace legacy availability.
CREATE FUNCTION public.platform_root_native_roster_profile(p_slug text,p_session_hash text,p_input jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE a jsonb; t platform_private.tenants; actor text; tech uuid; nonce uuid; expected timestamptz;
 enabled boolean; is_primary boolean; result jsonb; saved jsonb; lifecycle boolean;
BEGIN
 IF jsonb_typeof(p_input) IS DISTINCT FROM 'object'
   OR p_input-ARRAY['technicianId','expectedUpdatedAt','requestId','hash','profile','isActive','lifecycleOnly']<>'{}'::jsonb
   OR jsonb_typeof(p_input->'isActive') IS DISTINCT FROM 'boolean'
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 tech:=(p_input->>'technicianId')::uuid; expected:=(p_input->>'expectedUpdatedAt')::timestamptz;
 enabled:=(p_input->>'isActive')::boolean;
 lifecycle:=p_input->'lifecycleOnly' IS NOT DISTINCT FROM 'true'::jsonb;
 IF (tech IS NULL)<>(expected IS NULL) OR (lifecycle AND (tech IS NULL OR p_input ? 'profile'))
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 a:=public.platform_root_merchant_workbench_session(p_slug,'admin',p_session_hash);
 SELECT * INTO STRICT t FROM platform_private.tenants WHERE id=(a->>'tenantId')::uuid;
 PERFORM platform_private.booking_price_authority_lock();
 a:=platform_private.lock_root_native_workbench_session_target(p_slug,'admin',p_session_hash,t.id,t.runtime_schema);
 SELECT * INTO STRICT t FROM platform_private.tenants WHERE id=t.id;
 actor:=a->>'actor';
 IF t.features->'booking' IS DISTINCT FROM 'true'::jsonb OR t.features->'technician'='false'::jsonb
    OR t.runtime_schema IS DISTINCT FROM ('business_'||replace(t.id::text,'-',''))
 THEN RAISE EXCEPTION 'TECHNICIAN_UNAVAILABLE'; END IF;
 IF lifecycle THEN
  IF NOT enabled THEN
   EXECUTE format('SELECT primary_technician_id=$1 FROM %I.booking_settings WHERE id=1 FOR SHARE',t.runtime_schema)
    INTO is_primary USING tech;
   IF is_primary THEN RAISE EXCEPTION 'BOOKING_PRIMARY_TECHNICIAN_DISABLED'; END IF;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('technician:availability:'||t.id::text||':'||tech::text,0));
  IF (a->>'sessionExpiresAt')::timestamptz<=clock_timestamp() THEN RAISE EXCEPTION 'WORKBENCH_SESSION_INVALID'; END IF;
  EXECUTE format($sql$UPDATE %I.booking_technicians SET is_active=$1,updated_at=clock_timestamp()
   WHERE id=$2 AND removed_at IS NULL AND updated_at=$3 RETURNING id$sql$,t.runtime_schema) INTO tech USING enabled,tech,expected;
  IF tech IS NULL THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
  INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
   VALUES(actor,t.id,'ROOT_MERCHANT_TECHNICIAN_ROSTER_SAVED',jsonb_build_object('technicianId',tech,'isActive',enabled));
 ELSE
  nonce:=(p_input->>'requestId')::uuid;
  IF nonce IS NULL OR jsonb_typeof(p_input->'profile') IS DISTINCT FROM 'object'
     OR p_input#>'{profile,active}' IS DISTINCT FROM p_input->'isActive'
  THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(nonce::text,0));
  IF (a->>'sessionExpiresAt')::timestamptz<=clock_timestamp() THEN RAISE EXCEPTION 'WORKBENCH_SESSION_INVALID'; END IF;
  saved:=public.platform_root_merchant_technician_roster(actor,p_slug,(a->>'issuedAt')::timestamptz,
    tech,expected,nonce,p_input->>'hash',p_input->'profile');
  tech:=(saved->>'id')::uuid;
 END IF;
 EXECUTE format($sql$SELECT jsonb_build_object('technicianId',id,'name',name,'isActive',is_active,
   'sortOrder',sort_order,'gender',coalesce(gender,'unspecified'),'allowedServiceIds',allowed_service_ids,
   'updatedAt',updated_at) FROM %I.booking_technicians WHERE id=$1 AND removed_at IS NULL$sql$,t.runtime_schema) INTO result USING tech;
 IF result IS NULL THEN RAISE EXCEPTION 'TECHNICIAN_NOT_FOUND'; END IF;
 RETURN jsonb_build_object('technician',result);
END $fn$;
REVOKE ALL ON FUNCTION public.platform_root_native_roster_profile(text,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_root_native_roster_profile(text,text,jsonb) TO service_role;
NOTIFY pgrst,'reload schema';

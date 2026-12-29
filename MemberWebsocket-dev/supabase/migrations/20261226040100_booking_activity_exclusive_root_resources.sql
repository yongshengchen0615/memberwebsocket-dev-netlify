-- #505 native root resource setting shares same ordered designation contract.
CREATE FUNCTION platform_private.save_root_booking_activity_exclusive_resources(
 p_actor text,p_slug text,p_issued_at timestamptz,p_expected_updated_at timestamptz,p_max_party integer,p_input jsonb
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE t platform_private.tenants; result jsonb; ids uuid[]; old_ids uuid[]; legacy uuid;
BEGIN
 IF p_max_party IS NULL OR p_max_party NOT BETWEEN 1 AND 10 OR p_expected_updated_at IS NULL
    OR NOT isfinite(p_expected_updated_at) OR jsonb_typeof(p_input) IS DISTINCT FROM 'object'
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 PERFORM platform_private.booking_price_authority_lock();
 t:=platform_private.require_root_merchant_settings_target(p_actor,p_slug,p_issued_at);
 -- As before, root may prepare these resource settings before feature activation,
 -- without opening any booking or granting merchant authority.
 EXECUTE format('SELECT primary_technician_ids FROM %I.booking_settings WHERE id=1 AND updated_at=$1 FOR UPDATE',t.runtime_schema)
 INTO old_ids USING p_expected_updated_at;
 IF old_ids IS NULL THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
 ids:=old_ids;
 IF p_input ? 'primaryTechnicianIds' THEN
  IF jsonb_typeof(p_input->'primaryTechnicianIds') IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
  IF jsonb_array_length(p_input->'primaryTechnicianIds')>500 OR EXISTS(
   SELECT 1 FROM jsonb_array_elements(p_input->'primaryTechnicianIds') item WHERE jsonb_typeof(item)<>'string'
    OR (item#>>'{}') !~* '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$')
  THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
  SELECT coalesce(array_agg(value::uuid ORDER BY ord),'{}'::uuid[]) INTO ids
    FROM jsonb_array_elements_text(p_input->'primaryTechnicianIds') WITH ORDINALITY x(value,ord);
 ELSIF p_input ? 'primaryTechnicianId' THEN
  IF p_input->'primaryTechnicianId'<>'null'::jsonb AND jsonb_typeof(p_input->'primaryTechnicianId') IS DISTINCT FROM 'string'
  THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
  legacy:=nullif(p_input->>'primaryTechnicianId','')::uuid;
  IF legacy IS DISTINCT FROM old_ids[1] THEN ids:=CASE WHEN legacy IS NULL THEN '{}'
    ELSE ARRAY[legacy] END; END IF;
 END IF;
 IF cardinality(ids)<>(SELECT count(DISTINCT id) FROM unnest(ids) x(id)) THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 EXECUTE format($save$UPDATE %I.booking_settings SET max_party_size=$1,primary_technician_ids=$2,
     updated_by=$3,updated_at=clock_timestamp()
     WHERE id=1 AND updated_at=$4 RETURNING jsonb_build_object('business',$5,'updatedAt',updated_at,
       'primaryTechnicianId',coalesce(primary_technician_id::text,''),'primaryTechnicianIds',primary_technician_ids,
       'requirePrimaryTechnician',require_primary_technician)
   $save$,t.runtime_schema) INTO result USING p_max_party,ids,p_actor,p_expected_updated_at,t.slug;
 IF result IS NULL THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
 INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
 VALUES(p_actor,t.id,'ROOT_MERCHANT_BOOKING_RESOURCES_SAVED',jsonb_build_object(
   'maxPartySize',p_max_party,'primaryTechnicianId',ids[1],'primaryTechnicianIds',ids,'requirePrimaryTechnician',cardinality(ids)>0));
 RETURN result;
END;
$fn$;
REVOKE ALL ON FUNCTION platform_private.save_root_booking_activity_exclusive_resources(text,text,timestamptz,timestamptz,integer,jsonb)
 FROM PUBLIC,anon,authenticated,service_role;

DO $native$
DECLARE d text;
BEGIN
 d:=pg_get_functiondef('public.platform_root_native_booking_settings(text,text,text,jsonb)'::regprocedure);
 d:=platform_private.booking_roster_replace_once(d,
 $old$result:=public.platform_root_merchant_booking_resources(actor,p_slug,issued,expected,
    (p_input->>'maxPartySize')::int,nullif(p_input->>'primaryTechnicianId','')::uuid,
    (p_input->>'requirePrimaryTechnician')::boolean);$old$,
 $new$result:=platform_private.save_root_booking_activity_exclusive_resources(actor,p_slug,issued,expected,
    (p_input->>'maxPartySize')::int,p_input);$new$);
 d:=platform_private.booking_roster_replace_once(d,
 $old$'primaryTechnicianId',coalesce(primary_technician_id::text,''),'updatedAt',updated_at$old$,
 $new$'primaryTechnicianId',coalesce(primary_technician_id::text,''),'primaryTechnicianIds',primary_technician_ids,'updatedAt',updated_at$new$);
 d:=platform_private.booking_roster_replace_once(d,
 $old$jsonb_build_object(''allowMemberOnsiteFemale'',allow_member_onsite_female,
       ''allowMemberOnsiteGeneral'',allow_member_onsite_general)$old$,
 $new$jsonb_build_object(''allowMemberOnsiteFemale'',allow_member_onsite_female,
       ''allowMemberOnsiteGeneral'',allow_member_onsite_general,
       ''primaryTechnicianId'',coalesce(primary_technician_id::text,''''),''primaryTechnicianIds'',primary_technician_ids,
       ''requirePrimaryTechnician'',require_primary_technician)$new$);
 EXECUTE d;
 d:=pg_get_functiondef('public.platform_root_merchant_booking_resources(text,text,timestamptz,timestamptz,integer,uuid,boolean)'::regprocedure);
 d:=platform_private.booking_roster_replace_once(d,
 $old$'primaryTechnicianId',s.primary_technician_id,'requirePrimaryTechnician',s.require_primary_technician,$old$,
 $new$'primaryTechnicianId',s.primary_technician_id,'primaryTechnicianIds',s.primary_technician_ids,'requirePrimaryTechnician',s.require_primary_technician,$new$);
 EXECUTE d;
END;
$native$;
NOTIFY pgrst,'reload schema';

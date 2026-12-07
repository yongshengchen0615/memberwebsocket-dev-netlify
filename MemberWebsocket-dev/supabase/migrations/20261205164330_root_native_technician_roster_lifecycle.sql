-- Reuse the checked roster transaction after its ordinary authority block.
-- Bind the authorized root subject and selected tenant before touching a row.
DO $install$
DECLARE src text; body text; at_start integer; at_end integer;
 begin_anchor constant text:=' request_hash:=encode(sha256(convert_to(jsonb_build_array(';
 end_anchor constant text:=' return result;';
 operator_gate constant text:=' perform platform_private.require_operator_action(p_actor,p_tenant_id,p_issued_at,''booking.roster'');';
 request_lock constant text:=' perform pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));';
 availability_lock constant text:=' perform pg_advisory_xact_lock(hashtextextended(''technician:availability:''||t.id::text||'':''||p_technician_id::text,0));';
 expiry_gate constant text:=' IF (a->>''sessionExpiresAt'')::timestamptz<=clock_timestamp() THEN RAISE EXCEPTION ''WORKBENCH_SESSION_INVALID''; END IF;';
 anchor text;
BEGIN
 SELECT pg_get_functiondef('public.platform_technician_roster_lifecycle(text,uuid,timestamptz,text,uuid,timestamptz,uuid,uuid)'::regprocedure) INTO STRICT src;
 FOREACH anchor IN ARRAY ARRAY[begin_anchor,end_anchor,operator_gate,request_lock,availability_lock]
 LOOP
  IF length(src)-length(replace(src,anchor,''))<>length(anchor) THEN
   RAISE EXCEPTION 'ROOT_NATIVE_ROSTER_LIFECYCLE_CONTRACT_CHANGED';
  END IF;
 END LOOP;
 at_start:=position(begin_anchor IN src); at_end:=position(end_anchor IN src);
 IF at_end<=at_start THEN RAISE EXCEPTION 'ROOT_NATIVE_ROSTER_LIFECYCLE_CONTRACT_CHANGED'; END IF;
 body:=substr(src,at_start,at_end-at_start+length(end_anchor));
 IF position(operator_gate IN body)=0 OR position('TECHNICIAN_PAIRING_BOOKING_CONFLICT' IN body)=0
   OR position('TECHNICIAN_ROSTER_REMOVED' IN body)=0
 THEN RAISE EXCEPTION 'ROOT_NATIVE_ROSTER_LIFECYCLE_CONTRACT_CHANGED'; END IF;
 body:=replace(body,operator_gate,'');
 IF position('p_issued_at' IN body)>0 OR position('p_tenant_id' IN body)>0 THEN
  RAISE EXCEPTION 'ROOT_NATIVE_ROSTER_LIFECYCLE_CONTRACT_CHANGED';
 END IF;
 body:=replace(replace(body,request_lock,request_lock||E'\n'||expiry_gate),
  availability_lock,availability_lock||E'\n'||expiry_gate);
 EXECUTE $sql$
CREATE FUNCTION public.platform_root_native_technician_roster_lifecycle(
 p_slug text,p_session_hash text,p_action text,p_technician_id uuid,p_expected_updated_at timestamptz,
 p_expected_application_id uuid,p_request_id uuid
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE a jsonb; t platform_private.tenants; p_actor text; link uuid; previous timestamptz; removed timestamptz;
 active boolean; current_updated timestamptz; blocked boolean; primary_selected boolean; request_hash text; audit_action text;
 replay platform_private.requests; result jsonb;
BEGIN
 IF p_action IS NULL OR p_action NOT IN ('roster.unlink','roster.remove') OR p_technician_id IS NULL
    OR p_expected_updated_at IS NULL OR NOT isfinite(p_expected_updated_at) OR p_request_id IS NULL
    OR (p_action='roster.unlink') IS DISTINCT FROM (p_expected_application_id IS NOT NULL)
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 a:=public.platform_root_merchant_workbench_session(p_slug,'admin',p_session_hash);
 SELECT * INTO STRICT t FROM platform_private.tenants WHERE id=(a->>'tenantId')::uuid;
 a:=platform_private.lock_root_native_workbench_session_target(p_slug,'admin',p_session_hash,t.id,t.runtime_schema);
 SELECT * INTO STRICT t FROM platform_private.tenants WHERE id=t.id;
 p_actor:=a->>'actor';
 IF t.features->'booking' IS DISTINCT FROM 'true'::jsonb OR t.features->'technician'='false'::jsonb
   OR t.runtime_schema IS DISTINCT FROM ('business_'||replace(t.id::text,'-',''))
 THEN RAISE EXCEPTION 'TECHNICIAN_UNAVAILABLE'; END IF;
 $sql$||body||$sql$
END $fn$;
$sql$;
END $install$;
REVOKE ALL ON FUNCTION public.platform_root_native_technician_roster_lifecycle(text,text,text,uuid,timestamptz,uuid,uuid)
 FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_root_native_technician_roster_lifecycle(text,text,text,uuid,timestamptz,uuid,uuid)
 TO service_role;
NOTIFY pgrst,'reload schema';

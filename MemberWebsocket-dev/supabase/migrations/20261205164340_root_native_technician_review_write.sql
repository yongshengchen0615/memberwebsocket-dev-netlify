-- Copy only the review and roster edits after their ordinary authority and
-- LINE-settings branch. Each call comes from the native, locked admin scope.
DO $install$
DECLARE src text; definitions text; body text; at_declare integer; at_begin integer; at_start integer; at_end integer;
 declare_anchor constant text:=E'\ndeclare\n';
 begin_anchor constant text:=E'\nbegin\n if p_action is null';
 review_anchor constant text:=' elsif p_action=''review'' then';
 view_anchor constant text:=' select coalesce(jsonb_agg(jsonb_build_object(''id'',a.id,''displayName'',a.display_name,''status'',a.status,';
 request_lock constant text:='  perform pg_advisory_xact_lock(hashtextextended(request_id_value::text,0));';
 review_write constant text:='    update platform_private.technician_applications set status=status_value,technician_id=tech_id,';
 pairing_write constant text:='   if existing_applicant is not null then';
 roster_write constant text:=E'  begin\n   if p_action=''roster.update'' then';
 expiry_gate constant text:=' IF p_expires<=clock_timestamp() THEN RAISE EXCEPTION ''WORKBENCH_SESSION_INVALID''; END IF;';
 anchor text;
BEGIN
 SELECT pg_get_functiondef('public.platform_technician_admin(text,uuid,timestamptz,text,jsonb)'::regprocedure) INTO STRICT src;
 FOREACH anchor IN ARRAY ARRAY[declare_anchor,begin_anchor,review_anchor,view_anchor]
 LOOP
  IF length(src)-length(replace(src,anchor,''))<>length(anchor) THEN RAISE EXCEPTION 'ROOT_NATIVE_TECHNICIAN_REVIEW_CONTRACT_CHANGED'; END IF;
 END LOOP;
 at_declare:=position(declare_anchor IN src)+length(declare_anchor);
 at_begin:=position(begin_anchor IN src); at_start:=position(review_anchor IN src); at_end:=position(view_anchor IN src);
 IF NOT (at_declare<at_begin AND at_begin<at_start AND at_start<at_end) THEN RAISE EXCEPTION 'ROOT_NATIVE_TECHNICIAN_REVIEW_CONTRACT_CHANGED'; END IF;
 definitions:=replace(substr(src,at_declare,at_begin-at_declare),' t platform_private.tenants;','');
 body:=substr(src,at_start,at_end-at_start);
 FOREACH anchor IN ARRAY ARRAY[request_lock,review_write,pairing_write,roster_write]
 LOOP
  IF length(body)-length(replace(body,anchor,''))<>length(anchor) THEN RAISE EXCEPTION 'ROOT_NATIVE_TECHNICIAN_REVIEW_CONTRACT_CHANGED'; END IF;
 END LOOP;
 IF position('p_issued_at' IN body)>0 OR position('p_tenant_id' IN body)>0 OR
   position('TECHNICIAN_PAIRING_BOOKING_CONFLICT' IN body)=0 OR position('TECHNICIAN_APPLICATION_REVIEWED' IN body)=0
 THEN RAISE EXCEPTION 'ROOT_NATIVE_TECHNICIAN_REVIEW_CONTRACT_CHANGED'; END IF;
 body:=replace(body,review_anchor,' IF p_action=''review'' THEN');
 body:=replace(body,request_lock,request_lock||E'\n'||expiry_gate);
 body:=replace(body,review_write,expiry_gate||E'\n'||review_write);
 body:=replace(body,pairing_write,expiry_gate||E'\n'||pairing_write);
 body:=replace(body,roster_write,expiry_gate||E'\n'||roster_write);
 EXECUTE $sql$
CREATE FUNCTION platform_private.root_native_technician_review_apply(
 t platform_private.tenants,p_actor text,p_expires timestamptz,p_action text,p_body jsonb
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SET search_path='' AS $fn$
DECLARE
$sql$||definitions||$sql$
BEGIN
 SELECT * INTO existing_route FROM platform_private.technician_routes WHERE tenant_id=t.id FOR UPDATE;
 IF p_expires<=clock_timestamp() THEN RAISE EXCEPTION 'WORKBENCH_SESSION_INVALID'; END IF;
 cfg:=coalesce(existing_route.config,'{}'::jsonb);
 version_value:=coalesce((cfg->>'revision')::int,1);
$sql$||body||$sql$
 RETURN CASE WHEN notification IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('notification',notification) END;
END $fn$;
$sql$;
END $install$;
REVOKE ALL ON FUNCTION platform_private.root_native_technician_review_apply(platform_private.tenants,text,timestamptz,text,jsonb)
 FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.platform_root_native_technician_review_write(p_slug text,p_session_hash text,p_action text,p_input jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE a jsonb; t platform_private.tenants; actor text; deadline timestamptz; cfg jsonb;
 app platform_private.technician_applications; nonce uuid; fingerprint text; replay platform_private.requests;
 reviewed jsonb; created jsonb; projection jsonb;
BEGIN
 IF p_action IS NULL OR p_action NOT IN ('review','approve','roster.create','roster.update') OR
    jsonb_typeof(p_input) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 a:=public.platform_root_merchant_workbench_session(p_slug,'admin',p_session_hash);
 SELECT * INTO STRICT t FROM platform_private.tenants WHERE id=(a->>'tenantId')::uuid;
 a:=platform_private.lock_root_native_workbench_session_target(p_slug,'admin',p_session_hash,t.id,t.runtime_schema);
 SELECT * INTO STRICT t FROM platform_private.tenants WHERE id=t.id;
 actor:=a->>'actor'; deadline:=(a->>'sessionExpiresAt')::timestamptz;
 IF t.features->'booking' IS DISTINCT FROM 'true'::jsonb OR t.features->'technician'='false'::jsonb
  OR t.runtime_schema IS DISTINCT FROM ('business_'||replace(t.id::text,'-','')) THEN RAISE EXCEPTION 'TECHNICIAN_UNAVAILABLE'; END IF;
 IF p_action<>'approve' THEN
  RETURN platform_private.root_native_technician_review_apply(t,actor,deadline,p_action,p_input);
 END IF;

 -- Retain the established single transaction and replay identity for
 -- provisioning: either both approval and named roster creation succeed, or neither does.
 SELECT r.config INTO cfg FROM platform_private.technician_routes r WHERE tenant_id=t.id FOR UPDATE;
 IF cfg->'enabled' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'TECHNICIAN_UNAVAILABLE'; END IF;
 IF p_input->>'status' IS DISTINCT FROM 'approved' OR
   coalesce(p_input->>'applicationId','') !~ '^[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}$'
   OR coalesce(p_input->>'requestId','') !~ '^[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}$'
   OR jsonb_typeof(p_input->'roster') IS DISTINCT FROM 'object'
   OR coalesce(p_input#>>'{roster,gender}','') NOT IN ('male','female','unspecified')
   OR coalesce(p_input->>'expectedVersion','') !~ '^[1-9][0-9]{0,9}$'
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 nonce:=(p_input->>'requestId')::uuid;
 fingerprint:=encode(sha256(convert_to((p_input-'requestId')::text,'UTF8')),'hex');
 PERFORM pg_advisory_xact_lock(hashtextextended(nonce::text,0));
 IF deadline<=clock_timestamp() THEN RAISE EXCEPTION 'WORKBENCH_SESSION_INVALID'; END IF;
 SELECT * INTO replay FROM platform_private.requests WHERE request_id=nonce;
 IF FOUND THEN
  IF replay.actor<>actor OR replay.operation<>'technician:review.provision:'||t.id::text
     OR replay.payload_hash<>fingerprint THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
  RETURN replay.result-'tenantId';
 END IF;
 SELECT * INTO app FROM platform_private.technician_applications
  WHERE id=(p_input->>'applicationId')::uuid AND tenant_id=t.id AND login_channel_id=cfg->>'loginChannelId' FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'TECHNICIAN_NOT_FOUND'; END IF;
 IF to_jsonb(app.version) IS DISTINCT FROM p_input->'expectedVersion' THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
 IF app.technician_id IS NOT NULL THEN RAISE EXCEPTION 'TECHNICIAN_ALREADY_LINKED'; END IF;
 reviewed:=platform_private.root_native_technician_review_apply(t,actor,deadline,'review',
  jsonb_build_object('applicationId',app.id,'expectedVersion',p_input->'expectedVersion','status','approved'));
 created:=platform_private.root_native_technician_review_apply(t,actor,deadline,'roster.create',jsonb_build_object(
  'requestId',gen_random_uuid(),'applicantId',app.id,'name',p_input#>>'{roster,name}','gender',p_input#>>'{roster,gender}',
  'sortOrder',p_input#>'{roster,sortOrder}','serviceIds',p_input#>'{roster,serviceIds}','isActive',true));
 IF created->>'createdTechnicianId' IS NULL THEN RAISE EXCEPTION 'TECHNICIAN_NOT_FOUND'; END IF;
 projection:=jsonb_build_object('createdTechnicianId',created->'createdTechnicianId');
 INSERT INTO platform_private.requests(request_id,actor,operation,payload_hash,result)
 VALUES(nonce,actor,'technician:review.provision:'||t.id::text,fingerprint,projection||jsonb_build_object('tenantId',t.id));
 RETURN projection||CASE WHEN reviewed ? 'notification' THEN jsonb_build_object('notification',reviewed->'notification') ELSE '{}'::jsonb END;
END $fn$;
REVOKE ALL ON FUNCTION public.platform_root_native_technician_review_write(text,text,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_root_native_technician_review_write(text,text,text,jsonb) TO service_role;
NOTIFY pgrst,'reload schema';

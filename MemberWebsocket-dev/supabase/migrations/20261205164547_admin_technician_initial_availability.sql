-- Keep roster, work hours and vacation edits in one transaction. Only explicit
-- removal dates cancel existing leave; an empty list leaves it untouched.
ALTER TABLE platform_private.technician_schedules ADD COLUMN admin_setup_completed boolean NOT NULL DEFAULT false;

-- Invoked with the availability lock already held, including during LINE re-pairing.
CREATE FUNCTION platform_private.assert_admin_technician_setup_version(
 t platform_private.tenants, tech uuid, setup jsonb
) RETURNS void LANGUAGE plpgsql SET search_path='' AS $fn$
BEGIN
 IF setup ? 'expectedVersion' AND setup->>'expectedVersion' IS DISTINCT FROM
  encode(sha256(convert_to(platform_private.technician_availability_state(t,tech,false)::text,'UTF8')),'hex')
 THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
END $fn$;
REVOKE ALL ON FUNCTION platform_private.assert_admin_technician_setup_version(platform_private.tenants,uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION platform_private.assert_admin_technician_setup_version(platform_private.tenants,uuid,jsonb) TO service_role;

CREATE FUNCTION platform_private.apply_admin_technician_setup(
 t platform_private.tenants, tech uuid, setup jsonb
) RETURNS void LANGUAGE plpgsql SET search_path='' AS $fn$
DECLARE snapshot jsonb; removals jsonb;
BEGIN
 removals:=coalesce(setup->'removeVacationDates','[]'::jsonb);
 IF jsonb_typeof(setup) IS DISTINCT FROM 'object'
  OR setup-ARRAY['workStartTime','workEndTime','vacationDates','removeVacationDates','expectedVersion']<>'{}'::jsonb
  OR jsonb_typeof(setup->'vacationDates') IS DISTINCT FROM 'array'
  OR jsonb_typeof(removals) IS DISTINCT FROM 'array'
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 IF jsonb_array_length(setup->'vacationDates')+jsonb_array_length(removals)>62
   OR (jsonb_array_length(removals)>0 AND NOT setup ? 'expectedVersion') THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('technician:availability:'||t.id::text||':'||tech::text,0));
 PERFORM platform_private.assert_admin_technician_setup_version(t,tech,setup);
 PERFORM platform_private.technician_availability_write_by_authority(t,tech,'schedule.save',setup,true);
 IF jsonb_array_length(setup->'vacationDates')+jsonb_array_length(removals)>0 THEN
  snapshot:=platform_private.technician_availability_state(t,tech,false);
  PERFORM platform_private.technician_availability_edit_dates(t,tech,jsonb_build_object(
   'expectedVersion',encode(sha256(convert_to(snapshot::text,'UTF8')),'hex'),
   'addDates',setup->'vacationDates','removeDates',removals),true);
 END IF;
 UPDATE platform_private.technician_schedules SET admin_setup_completed=true
  WHERE tenant_id=t.id AND technician_id=tech AND archived_at IS NULL AND NOT admin_setup_completed;
END $fn$;
REVOKE ALL ON FUNCTION platform_private.apply_admin_technician_setup(platform_private.tenants,uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION platform_private.apply_admin_technician_setup(platform_private.tenants,uuid,jsonb) TO service_role;

-- A store-wide fallback is not an explicit personal schedule. Existing
-- personal leave counts as a prior setup, even after its dates pass.
CREATE FUNCTION platform_private.admin_technician_setup_state(t platform_private.tenants,tech uuid)
RETURNS jsonb LANGUAGE sql STABLE SET search_path='' AS $fn$
 SELECT jsonb_build_object(
   'hoursConfigured',EXISTS(SELECT 1 FROM platform_private.technician_schedules h
    WHERE h.tenant_id=t.id AND h.technician_id=tech AND h.archived_at IS NULL),
   'leaveConfigured',EXISTS(SELECT 1 FROM platform_private.technician_schedules h
    WHERE h.tenant_id=t.id AND h.technician_id=tech AND h.archived_at IS NULL AND h.admin_setup_completed)
    OR EXISTS(SELECT 1 FROM platform_private.technician_vacations v
    WHERE v.tenant_id=t.id AND v.technician_id=tech AND v.archived_at IS NULL));
$fn$;
REVOKE ALL ON FUNCTION platform_private.admin_technician_setup_state(platform_private.tenants,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION platform_private.admin_technician_setup_state(platform_private.tenants,uuid) TO service_role;

CREATE FUNCTION platform_private.require_admin_technician_setup(t platform_private.tenants,tech uuid)
RETURNS void LANGUAGE plpgsql SET search_path='' AS $fn$
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('technician:availability:'||t.id::text||':'||tech::text,0));
 IF NOT (platform_private.admin_technician_setup_state(t,tech) @> '{"hoursConfigured":true,"leaveConfigured":true}'::jsonb)
 THEN RAISE EXCEPTION 'TECHNICIAN_SETUP_REQUIRED'; END IF;
END $fn$;
REVOKE ALL ON FUNCTION platform_private.require_admin_technician_setup(platform_private.tenants,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION platform_private.require_admin_technician_setup(platform_private.tenants,uuid) TO service_role;

-- Keep existing owner/operator authorization, tenant isolation, service
-- validation and replay. The hook runs only on a new profile mutation.
DO $patch$
DECLARE src text;
 pairing_anchor constant text:=E'   if existing_applicant is not null then\n    update platform_private.technician_applications set technician_id=null';
 anchor constant text:='  insert into platform_private.audit_events(actor,tenant_id,action,detail)
   values(p_actor,t.id,''TECHNICIAN_ROSTER_SAVED'',';
BEGIN
 src:=pg_get_functiondef('public.platform_technician_admin(text,uuid,timestamptz,text,jsonb)'::regprocedure);
 IF length(src)-length(replace(src,anchor,''))<>length(anchor)
 THEN RAISE EXCEPTION 'ADMIN_TECHNICIAN_INITIAL_AVAILABILITY_CONTRACT_CHANGED'; END IF;
 IF length(src)-length(replace(src,pairing_anchor,''))<>length(pairing_anchor)
 THEN RAISE EXCEPTION 'ADMIN_TECHNICIAN_PAIRING_SETUP_CONTRACT_CHANGED'; END IF;
 -- Replay was hashed before this local normalization. Check against the old
 -- schedule under the lock, then write the new one after archiving the old.
 src:=replace(src,pairing_anchor,$pair$   if existing_applicant is not null then
    IF p_body ? 'availability' THEN
     PERFORM platform_private.assert_admin_technician_setup_version(t,tech_id,p_body->'availability');
     p_body:=jsonb_set(p_body,'{availability}',(p_body->'availability')-'expectedVersion');
    END IF;
    update platform_private.technician_applications set technician_id=null$pair$);
 EXECUTE replace(src,anchor,$hook$  IF p_body ? 'availability' THEN
   PERFORM platform_private.apply_admin_technician_setup(t,created_id,p_body->'availability');
  ELSIF p_body->'requireSetup'='true'::jsonb THEN
   PERFORM platform_private.require_admin_technician_setup(t,created_id);
  END IF;
  IF p_body->'requireSetup'='true'::jsonb THEN
   EXECUTE format('INSERT INTO %I.booking_audit_events
    (actor_line_user_id,actor_role,action,target_type,target_id,result,metadata)
    VALUES($1,''admin'',$2,''booking_technician'',$3,''success'',$4)',t.runtime_schema)
   USING p_actor,CASE WHEN p_action='roster.create' THEN 'BOOKING_TECHNICIAN_CREATED' ELSE 'BOOKING_TECHNICIAN_UPDATED' END,
    created_id::text,jsonb_build_object('name',roster_name,'isActive',roster_active,'sortOrder',roster_sort,'gender',roster_gender,'allowedServiceIds',services);
  END IF;
$hook$||anchor);
END $patch$;
DO $patch$
DECLARE src text;
 anchor constant text:='return payload||jsonb_build_object(''version'',fingerprint);';
BEGIN
 src:=pg_get_functiondef('public.platform_admin_technician_availability(text,uuid,timestamptz,uuid,text,jsonb)'::regprocedure);
 IF length(src)-length(replace(src,anchor,''))<>length(anchor)
 THEN RAISE EXCEPTION 'ADMIN_TECHNICIAN_SETUP_READ_CONTRACT_CHANGED'; END IF;
 EXECUTE replace(src,anchor,'return payload||jsonb_build_object(''version'',fingerprint,''profileSetup'',platform_private.admin_technician_setup_state(t,p_technician_id));');
END $patch$;
NOTIFY pgrst,'reload schema';

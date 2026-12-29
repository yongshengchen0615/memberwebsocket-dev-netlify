-- The original technician controls retain their payload and save semantics.
-- No application records, LINE credentials or ordinary merchant grants are used.
CREATE FUNCTION public.platform_root_native_technician_availability(
 p_slug text,p_session_hash text,p_action text,p_technician uuid,p_input jsonb
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE a jsonb; t platform_private.tenants; present boolean; actor text; payload jsonb;
 fingerprint text; expected integer; v integer; settings jsonb;
 item jsonb; d date; first_day date; last_day date; days date[]:='{}';
 today date:=timezone('Asia/Taipei',clock_timestamp())::date;
BEGIN
 IF p_action IS NULL OR p_action NOT IN ('policy.get','policy.save','get','schedule.save','vacation.save','vacation.add','vacation.remove')
   OR jsonb_typeof(p_input) IS DISTINCT FROM 'object'
   OR (p_action IN ('policy.get','policy.save')) IS DISTINCT FROM (p_technician IS NULL)
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 a:=public.platform_root_merchant_workbench_session(p_slug,'admin',p_session_hash);
 SELECT * INTO STRICT t FROM platform_private.tenants tenant WHERE tenant.id=(a->>'tenantId')::uuid;
 IF p_action NOT IN ('policy.get','get') THEN
   a:=platform_private.lock_root_native_workbench_session_target(p_slug,'admin',p_session_hash,t.id,t.runtime_schema);
   SELECT * INTO STRICT t FROM platform_private.tenants tenant WHERE tenant.id=t.id;
 END IF;
 actor:=a->>'actor';
 IF t.features->'booking' IS DISTINCT FROM 'true'::jsonb OR t.features->'technician'='false'::jsonb
   OR t.runtime_schema IS DISTINCT FROM ('business_'||replace(t.id::text,'-',''))
 THEN RAISE EXCEPTION 'TECHNICIAN_UNAVAILABLE'; END IF;
 IF p_action IN ('policy.get','policy.save') THEN
   IF p_action='policy.save' THEN
     IF p_input-ARRAY['version','policy']<>'{}'::jsonb OR jsonb_typeof(p_input->'version') IS DISTINCT FROM 'number'
       OR coalesce(p_input->>'version','') !~ '^(0|[1-9][0-9]{0,8})$'
     THEN RAISE EXCEPTION 'TECHNICIAN_LEAVE_INVALID_POLICY'; END IF;
     expected:=(p_input->>'version')::int; settings:=p_input->'policy';
     PERFORM platform_private.technician_leave_validate_policy(settings);
     PERFORM platform_private.technician_leave_policy_lock(t.id);
     IF (a->>'sessionExpiresAt')::timestamptz<=clock_timestamp() THEN RAISE EXCEPTION 'WORKBENCH_SESSION_INVALID'; END IF;
     SELECT version INTO v FROM platform_private.technician_self_leave_policies WHERE tenant_id=t.id;
     IF coalesce(v,0)<>expected THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
     INSERT INTO platform_private.technician_self_leave_policies(tenant_id,version,policy)
       VALUES(t.id,expected+1,settings) ON CONFLICT(tenant_id) DO UPDATE SET version=excluded.version,policy=excluded.policy;
     INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
       VALUES(actor,t.id,'TECHNICIAN_SELF_LEAVE_POLICY_UPDATED',jsonb_build_object('version',expected+1,'enabled',settings->'enabled'));
   END IF;
   SELECT p.version,p.policy INTO v,settings FROM platform_private.technician_self_leave_policies p WHERE p.tenant_id=t.id;
   RETURN jsonb_build_object('version',coalesce(v,0),'canSave',true,'policy',coalesce(settings,platform_private.technician_leave_policy_default()));
 END IF;

 EXECUTE format('SELECT true FROM %I.booking_technicians k WHERE k.id=$1 AND k.removed_at IS NULL FOR SHARE',t.runtime_schema)
   INTO present USING p_technician;
 IF present IS DISTINCT FROM true THEN RAISE EXCEPTION 'TECHNICIAN_NOT_FOUND'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('technician:availability:'||t.id::text||':'||p_technician::text,0));
 IF (a->>'sessionExpiresAt')::timestamptz<=clock_timestamp() THEN RAISE EXCEPTION 'WORKBENCH_SESSION_INVALID'; END IF;
 payload:=platform_private.technician_availability_state(t,p_technician,false);
 fingerprint:=encode(sha256(convert_to(payload::text,'UTF8')),'hex');
 IF p_action<>'get' THEN
   IF p_input->>'expectedVersion' IS DISTINCT FROM fingerprint THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
   IF p_action='vacation.save' AND (p_input ? 'addDates' OR p_input ? 'removeDates') THEN
     PERFORM platform_private.technician_availability_edit_dates(t,p_technician,p_input,true);
   ELSIF p_action='vacation.save' THEN
     -- Preserve support for earlier native-calendar clients with a new-date
     -- vector. All writes still use the same leave and future-booking rules.
     IF jsonb_typeof(p_input->'dates') IS DISTINCT FROM 'array' OR jsonb_array_length(p_input->'dates') NOT BETWEEN 1 AND 62
     THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
     FOR item IN SELECT value FROM jsonb_array_elements(p_input->'dates') LOOP
       IF jsonb_typeof(item) IS DISTINCT FROM 'string' OR (item#>>'{}') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
       THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
       BEGIN d:=(item#>>'{}')::date;
       EXCEPTION WHEN datetime_field_overflow OR invalid_datetime_format THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END;
       IF d<today OR d>today+730 OR d=ANY(days) THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
       days:=array_append(days,d);
     END LOOP;
     FOR d IN SELECT day_value FROM unnest(days) day_value ORDER BY day_value LOOP
       IF first_day IS NULL THEN first_day:=d;last_day:=d;
       ELSIF d=last_day+1 THEN last_day:=d;
       ELSE
         PERFORM platform_private.technician_availability_write_by_authority(t,p_technician,'vacation.add',
           jsonb_build_object('startDate',to_char(first_day,'YYYY-MM-DD'),'endDate',to_char(last_day,'YYYY-MM-DD')),true);
         first_day:=d;last_day:=d;
       END IF;
     END LOOP;
     PERFORM platform_private.technician_availability_write_by_authority(t,p_technician,'vacation.add',
       jsonb_build_object('startDate',to_char(first_day,'YYYY-MM-DD'),'endDate',to_char(last_day,'YYYY-MM-DD')),true);
   ELSE
     PERFORM platform_private.technician_availability_write_by_authority(t,p_technician,p_action,p_input-'reason',true);
   END IF;
   INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
     VALUES(actor,t.id,'TECHNICIAN_AVAILABILITY_UPDATED',
       jsonb_build_object('technicianId',p_technician,'operation',p_action,'authority','platform-root'));
   payload:=platform_private.technician_availability_state(t,p_technician,false);
   fingerprint:=encode(sha256(convert_to(payload::text,'UTF8')),'hex');
 END IF;
 RETURN payload||jsonb_build_object('version',fingerprint);
END $fn$;
REVOKE ALL ON FUNCTION public.platform_root_native_technician_availability(text,text,text,uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_root_native_technician_availability(text,text,text,uuid,jsonb) TO service_role;
NOTIFY pgrst,'reload schema';

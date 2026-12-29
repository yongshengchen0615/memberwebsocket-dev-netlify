-- AC-007: When administrators reassign technicians or replace participants'
-- service items, enforce the same booking-type gender and capability policies
-- as the member, group-slot and V2 booking endpoints. Preserve previous audits.
DO $gender_admin_eligibility$
DECLARE
  v_schema text;
  v_name text;
  v_signature text;
  v_def text;
  v_anchor text;
  v_patch text;
  v_snapshot jsonb;
  v_functions jsonb;
  v_func jsonb;
BEGIN
  FOR v_schema IN
    SELECT 'public'::text
    UNION ALL
    SELECT runtime_schema FROM platform_private.tenants WHERE runtime_schema IS NOT NULL
  LOOP
    IF v_schema <> 'public' AND v_schema !~ '^business_[0-9a-f]{32}$' THEN
      RAISE EXCEPTION 'BOOKING_GENDER_INVALID_SCHEMA: %',v_schema;
    END IF;
    IF to_regprocedure(format('%I.validate_group_booking_eligibility(jsonb)',v_schema)) IS NULL THEN
      RAISE EXCEPTION 'BOOKING_GENDER_BASE_MIGRATION_REQUIRED: %',v_schema;
    END IF;

    -- Both admin operations have already verified actor permissions and locked
    -- their booking row. Compare the requested assignment with the stored
    -- participant gender and STORED item ids in the same transaction.
    EXECUTE format($fn$
      CREATE OR REPLACE FUNCTION %1$I.validate_stored_booking_eligibility(
        p_booking_id uuid, p_assignments jsonb DEFAULT NULL
      ) RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path=''
      AS $body$
      DECLARE
        v_person record;
        v_request jsonb;
        v_items jsonb;
        v_id text;
        v_found integer := 0;
      BEGIN
        IF p_assignments IS NOT NULL AND jsonb_typeof(p_assignments) <> 'array' THEN
          RAISE EXCEPTION 'INVALID_BOOKING_PARTICIPANTS';
        END IF;
        FOR v_person IN
          SELECT id,position,gender,technician_id
          FROM %1$I.booking_participants
          WHERE booking_id=p_booking_id
          ORDER BY position FOR SHARE
        LOOP
          SELECT coalesce(jsonb_agg(jsonb_build_object('serviceId',i.service_id)),
            '[]'::jsonb)
          INTO v_items FROM %1$I.booking_participant_items i
          WHERE i.participant_id=v_person.id;
          v_id:=v_person.technician_id::text;
          IF p_assignments IS NOT NULL THEN
            SELECT x.value INTO v_request FROM jsonb_array_elements(p_assignments) x(value)
            WHERE x.value->>'position'=v_person.position::text LIMIT 1;
            IF v_request IS NULL THEN
              RAISE EXCEPTION 'INVALID_BOOKING_PARTICIPANTS';
            END IF;
            v_id:=nullif(v_request->>'technicianId','');
          END IF;
          PERFORM %1$I.validate_group_booking_eligibility(jsonb_build_array(
            jsonb_build_object('gender',coalesce(v_person.gender,''),
              'technicianId',v_id,'items',v_items)));
          v_found:=v_found+1;
        END LOOP;
        IF v_found=0 THEN RAISE EXCEPTION 'INVALID_BOOKING_PARTICIPANTS'; END IF;
      END;
      $body$;
    $fn$,v_schema);
    EXECUTE format('revoke all on function %I.validate_stored_booking_eligibility(uuid,jsonb) from public,anon,authenticated',v_schema);
    EXECUTE format('grant execute on function %I.validate_stored_booking_eligibility(uuid,jsonb) to service_role',v_schema);

    FOREACH v_name IN ARRAY ARRAY[
      'admin_update_booking_participant_technicians_request',
      'admin_update_booking_participant_items_request'
    ]
    LOOP
      v_signature:=format('%I.%I(uuid,timestamp with time zone,text,jsonb)',v_schema,v_name);
      v_def:=pg_get_functiondef(v_signature::regprocedure);
      IF position('validate_stored_booking_eligibility(' IN v_def)=0 THEN
        IF v_name='admin_update_booking_participant_technicians_request' THEN
          v_anchor:=format('v_primary_technician_id := %I.validate_group_booking_technicians(p_participants);',v_schema);
          v_patch:=v_anchor||E'\n\n  '||
            format('PERFORM %I.validate_stored_booking_eligibility(b.id,p_participants);',v_schema);
        ELSE
          v_anchor:='  total_minutes := max_minutes + store_minutes;';
          v_patch:=format('  PERFORM %I.validate_stored_booking_eligibility(b.id,NULL);',v_schema)||
            E'\n\n'||v_anchor;
        END IF;
        IF (length(v_def)-length(replace(v_def,v_anchor,'')))<>length(v_anchor) THEN
          RAISE EXCEPTION 'BOOKING_GENDER_ADMIN_FUNCTION_DRIFT: %',v_signature;
        END IF;
        EXECUTE replace(v_def,v_anchor,v_patch);
      END IF;
    END LOOP;
  END LOOP;

  -- New merchant schemas inherit the patched admin operations and guard.
  SELECT snapshot INTO STRICT v_snapshot FROM platform_private.business_templates
    WHERE version='business-v1-20261019' FOR UPDATE;
  SELECT jsonb_agg(
    CASE WHEN f->>'name' IN (
      'admin_update_booking_participant_technicians_request',
      'admin_update_booking_participant_items_request')
    THEN jsonb_set(f,'{definition}',to_jsonb(pg_get_functiondef((
      SELECT p.oid FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname='public' AND p.proname=f->>'name' LIMIT 1))))
    ELSE f END ORDER BY ord)
    INTO v_functions FROM jsonb_array_elements(v_snapshot->'functions')
      WITH ORDINALITY funcs(f,ord);
  IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_functions) f
    WHERE f->>'name'='validate_stored_booking_eligibility') THEN
    v_functions:=v_functions||jsonb_build_array(jsonb_build_object(
      'name','validate_stored_booking_eligibility',
      'identityArgs','p_booking_id uuid, p_assignments jsonb',
      'definition',pg_get_functiondef(
        'public.validate_stored_booking_eligibility(uuid,jsonb)'::regprocedure
      )));
  END IF;
  v_snapshot:=jsonb_set(v_snapshot,'{functions}',v_functions);
  UPDATE platform_private.business_templates
    SET snapshot=v_snapshot WHERE version='business-v1-20261019';
END $gender_admin_eligibility$;
NOTIFY pgrst,'reload schema';

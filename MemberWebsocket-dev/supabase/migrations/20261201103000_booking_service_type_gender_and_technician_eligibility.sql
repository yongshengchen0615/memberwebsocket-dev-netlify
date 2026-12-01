-- AC-001..006: explicit gender restriction on BOOKING SERVICE TYPES, not inferred from names.
-- New fields are additive; existing services/types and booking history retain their meaning.
-- Includes public, existing business schemas and the new-business blueprint.
DO $gender_booking_schema$
DECLARE
  v_schema text;
  v_template jsonb;
  v_constraints jsonb;
  v_column jsonb;
  v_table jsonb;
  v_definition text;
  v_name text;
  v_signature text;
  v_anchor text;
  v_replacement text;
BEGIN
  FOR v_schema IN
    SELECT 'public'::text
    UNION ALL
    SELECT runtime_schema FROM platform_private.tenants WHERE runtime_schema IS NOT NULL
  LOOP
    IF v_schema <> 'public' AND v_schema !~ '^business_[0-9a-f]{32}$' THEN
      RAISE EXCEPTION 'BOOKING_GENDER_INVALID_SCHEMA: %',v_schema;
    END IF;
    FOREACH v_name IN ARRAY ARRAY['booking_service_types','booking_technicians','booking_participants']
    LOOP
      IF to_regclass(format('%I.%I',v_schema,v_name)) IS NULL THEN
        RAISE EXCEPTION 'BOOKING_GENDER_TABLE_MISSING: %.%',v_schema,v_name;
      END IF;
    END LOOP;
    EXECUTE format('alter table %I.booking_service_types add column if not exists female_requires_female_technician boolean not null default false',v_schema);
    EXECUTE format('alter table %I.booking_technicians add column if not exists gender text not null default ''unspecified''',v_schema);
    EXECUTE format('alter table %I.booking_technicians add column if not exists allowed_service_ids uuid[]',v_schema);
    EXECUTE format('alter table %I.booking_participants add column if not exists gender text',v_schema);

    IF NOT EXISTS (SELECT 1 FROM pg_constraint
      WHERE conrelid=to_regclass(format('%I.booking_technicians',v_schema))
        AND conname='booking_technicians_gender_values') THEN
      EXECUTE format('alter table %I.booking_technicians add constraint booking_technicians_gender_values check (gender in (''male'',''female'',''unspecified''))',v_schema);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint
      WHERE conrelid=to_regclass(format('%I.booking_participants',v_schema))
        AND conname='booking_participants_gender_values') THEN
      EXECUTE format('alter table %I.booking_participants add constraint booking_participants_gender_values check (gender is null or gender in (''male'',''female''))',v_schema);
    END IF;

    -- Atomic save: reuse the proven name/reward/rename RPC then set the type policy
    -- inside the same database transaction. Invocation remains service-role-only.
    EXECUTE format($fn$
      CREATE OR REPLACE FUNCTION %1$I.save_booking_service_type_with_gender(
        p_type_id uuid,p_name text,p_reward_minutes_per_point integer,
        p_reward_point_card_id uuid,p_actor text,p_female_requires_female_technician boolean)
      RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=''
      AS $body$
      DECLARE v_saved jsonb; v_id uuid;
      BEGIN
        IF p_female_requires_female_technician IS NULL THEN
          RAISE EXCEPTION 'INVALID_SERVICE_TYPE_GENDER_RULE';
        END IF;
        v_saved := %1$I.save_booking_service_type(
          p_type_id,p_name,p_reward_minutes_per_point,p_reward_point_card_id,p_actor);
        v_id := (v_saved->>'id')::uuid;
        UPDATE %1$I.booking_service_types SET
          female_requires_female_technician=p_female_requires_female_technician
        WHERE id=v_id;
        IF NOT FOUND THEN RAISE EXCEPTION 'BOOKING_SERVICE_TYPE_NOT_FOUND'; END IF;
        RETURN jsonb_set(v_saved,'{femaleRequiresFemaleTechnician}',
          to_jsonb(p_female_requires_female_technician),true);
      END;
      $body$;
    $fn$,v_schema);
    EXECUTE format('revoke all on function %I.save_booking_service_type_with_gender(uuid,text,integer,uuid,text,boolean) from public,anon,authenticated',v_schema);
    EXECUTE format('grant execute on function %I.save_booking_service_type_with_gender(uuid,text,integer,uuid,text,boolean) to service_role',v_schema);

    -- Independent database guard prevents bypass via direct RPC or stale clients.
    -- Technician rows are share-locked while eligibility is checked.
    EXECUTE format($fn$
      CREATE OR REPLACE FUNCTION %1$I.validate_group_booking_eligibility(p_participants jsonb)
      RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path=''
      AS $body$
      DECLARE
        v_participant jsonb;
        v_item jsonb;
        v_gender text;
        v_tech_id uuid;
        v_tech %1$I.booking_technicians%%rowtype;
        v_service %1$I.booking_services%%rowtype;
        v_female_rule boolean;
      BEGIN
        IF jsonb_typeof(p_participants) <> 'array' THEN
          RAISE EXCEPTION 'INVALID_BOOKING_PARTICIPANTS';
        END IF;
        FOR v_participant IN SELECT value FROM jsonb_array_elements(p_participants)
        LOOP
          v_gender := coalesce(v_participant->>'gender','');
          IF v_gender NOT IN ('','male','female') THEN
            RAISE EXCEPTION 'INVALID_PARTICIPANT_GENDER';
          END IF;
          v_tech_id := nullif(v_participant->>'technicianId','')::uuid;
          IF v_tech_id IS NOT NULL THEN
            SELECT * INTO v_tech FROM %1$I.booking_technicians
              WHERE id=v_tech_id AND is_active=true FOR SHARE;
            IF NOT FOUND THEN RAISE EXCEPTION 'BOOKING_TECHNICIAN_DISABLED'; END IF;
          END IF;
          FOR v_item IN SELECT value FROM jsonb_array_elements(v_participant->'items')
          LOOP
            SELECT * INTO v_service FROM %1$I.booking_services
              WHERE id=(v_item->>'serviceId')::uuid FOR SHARE;
            IF NOT FOUND THEN RAISE EXCEPTION 'BOOKING_SERVICE_NOT_FOUND'; END IF;
            IF v_tech_id IS NOT NULL AND v_tech.allowed_service_ids IS NOT NULL AND
              NOT (v_service.id = ANY(v_tech.allowed_service_ids)) THEN
              RAISE EXCEPTION 'BOOKING_TECHNICIAN_SERVICE_NOT_ALLOWED';
            END IF;
            SELECT coalesce(t.female_requires_female_technician,false)
            INTO v_female_rule FROM %1$I.booking_service_types t
              WHERE lower(btrim(t.name))=lower(btrim(v_service.service_type))
              LIMIT 1 FOR SHARE;
            IF coalesce(v_female_rule,false) THEN
              IF v_gender='' THEN RAISE EXCEPTION 'BOOKING_PARTICIPANT_GENDER_REQUIRED'; END IF;
              IF v_gender='female' AND (v_tech_id IS NULL OR v_tech.gender<>'female') THEN
                RAISE EXCEPTION 'BOOKING_FEMALE_TECHNICIAN_REQUIRED';
              END IF;
            END IF;
          END LOOP;
        END LOOP;
      END;
      $body$;
    $fn$,v_schema);
    EXECUTE format('revoke all on function %I.validate_group_booking_eligibility(jsonb) from public,anon,authenticated',v_schema);
    EXECUTE format('grant execute on function %I.validate_group_booking_eligibility(jsonb) to service_role',v_schema);

    -- Use the existing V2 entrypoints: both self and friend booking wrappers invoke them.
    FOREACH v_name IN ARRAY ARRAY['create_group_booking_request_v2','update_group_booking_request_v2']
    LOOP
      SELECT format('%I.%I(%s)',v_schema,v_name,
        CASE WHEN v_name='create_group_booking_request_v2'
          THEN 'text,uuid,date,time without time zone,jsonb,text,text,text,text,text'
          ELSE 'uuid,timestamp with time zone,text,text,uuid,date,time without time zone,jsonb,text,text,text,text,text'
        END) INTO v_signature;
      v_definition:=pg_get_functiondef(v_signature::regprocedure);
      IF position('validate_group_booking_eligibility' IN v_definition)=0 THEN
        v_anchor:=format('PERFORM %I.booking_price_context_time();',v_schema);
        IF (length(v_definition)-length(replace(v_definition,v_anchor,'')))<>length(v_anchor) THEN
          RAISE EXCEPTION 'BOOKING_GENDER_V2_CONTRACT_CHANGED: %',v_signature;
        END IF;
        v_definition:=replace(v_definition,v_anchor,v_anchor||E'\n  '||
          format('PERFORM %I.validate_group_booking_eligibility(p_participants);',v_schema));
      END IF;
      IF position('gender = nullif(v_participant' IN v_definition)=0 THEN
        v_anchor:='set technician_id = v_technician_id,';
        IF (length(v_definition)-length(replace(v_definition,v_anchor,'')))<>length(v_anchor) THEN
          RAISE EXCEPTION 'BOOKING_GENDER_V2_PARTICIPANT_CONTRACT_CHANGED: %',v_signature;
        END IF;
        v_definition:=replace(v_definition,v_anchor,
          v_anchor||E'\n        gender = nullif(v_participant->>''gender'',''''),');
      END IF;
      EXECUTE v_definition;
    END LOOP;
  END LOOP;

  -- Future merchants inherit columns/constraints/functions from the versioned
  -- template; do not leave the new-schema behavior behind existing merchants.
  SELECT snapshot INTO STRICT v_template FROM platform_private.business_templates
    WHERE version='business-v1-20261019' FOR UPDATE;
  SELECT jsonb_agg(
    CASE WHEN t->>'name'='booking_service_types'
      AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(t->'columns') c
        WHERE c->>'name'='female_requires_female_technician')
      THEN jsonb_set(t,'{columns}',t->'columns'||jsonb_build_array(jsonb_build_object(
        'name','female_requires_female_technician','type','boolean','default','false',
        'notNull',true,'identity','','generated','')))
    WHEN t->>'name'='booking_technicians'
      AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(t->'columns') c
        WHERE c->>'name'='gender')
      THEN jsonb_set(t,'{columns}',t->'columns'||jsonb_build_array(
        jsonb_build_object('name','gender','type','text','default','''unspecified''::text',
          'notNull',true,'identity','','generated',''),
        jsonb_build_object('name','allowed_service_ids','type','uuid[]','default',null,
          'notNull',false,'identity','','generated','')))
    WHEN t->>'name'='booking_participants'
      AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(t->'columns') c WHERE c->>'name'='gender')
      THEN jsonb_set(t,'{columns}',t->'columns'||jsonb_build_array(jsonb_build_object(
        'name','gender','type','text','default',null,
        'notNull',false,'identity','','generated','')))
    ELSE t END ORDER BY ord)
  INTO v_template FROM jsonb_array_elements(v_template->'tables')
    WITH ORDINALITY item(t,ord);
  -- above is a rebuilt tables array, keep all other blueprint sections
  UPDATE platform_private.business_templates
    SET snapshot=jsonb_set(snapshot,'{tables}',v_template)
    WHERE version='business-v1-20261019';

  SELECT snapshot INTO STRICT v_template FROM platform_private.business_templates
    WHERE version='business-v1-20261019' FOR UPDATE;
  v_constraints:=coalesce(v_template->'constraints','[]'::jsonb);
  FOREACH v_name IN ARRAY ARRAY['booking_technicians_gender_values','booking_participants_gender_values']
  LOOP
    IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_constraints) c WHERE c->>'name'=v_name) THEN
      SELECT jsonb_build_object('table',r.relname,'name',c.conname,
        'type','c','definition',pg_get_constraintdef(c.oid))
      INTO v_column FROM pg_constraint c JOIN pg_class r ON r.oid=c.conrelid
      JOIN pg_namespace n ON n.oid=r.relnamespace
      WHERE n.nspname='public' AND c.conname=v_name;
      v_constraints:=v_constraints||jsonb_build_array(v_column);
    END IF;
  END LOOP;
  v_template:=jsonb_set(v_template,'{constraints}',v_constraints);
  SELECT jsonb_agg(
    CASE WHEN f->>'name' IN ('create_group_booking_request_v2',
      'update_group_booking_request_v2','save_booking_service_type_with_gender',
      'validate_group_booking_eligibility')
    THEN jsonb_set(f,'{definition}',to_jsonb(pg_get_functiondef((
      SELECT p.oid FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname='public' AND p.proname=f->>'name'
      LIMIT 1))))
    ELSE f END ORDER BY ord)
  INTO v_column FROM jsonb_array_elements(v_template->'functions')
    WITH ORDINALITY funcs(f,ord);
  FOR v_name IN SELECT unnest(ARRAY['save_booking_service_type_with_gender',
    'validate_group_booking_eligibility'])
  LOOP
    IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_column) f WHERE f->>'name'=v_name) THEN
      v_column:=v_column||jsonb_build_array(jsonb_build_object(
        'name',v_name,
        'identityArgs',CASE WHEN v_name='validate_group_booking_eligibility'
          THEN 'p_participants jsonb'
          ELSE 'p_type_id uuid, p_name text, p_reward_minutes_per_point integer, p_reward_point_card_id uuid, p_actor text, p_female_requires_female_technician boolean'
          END,
        'definition',pg_get_functiondef((
          SELECT p.oid FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
          WHERE n.nspname='public' AND p.proname=v_name LIMIT 1
        ))));
    END IF;
  END LOOP;
  v_template:=jsonb_set(v_template,'{functions}',v_column);
  UPDATE platform_private.business_templates SET snapshot=v_template
    WHERE version='business-v1-20261019';
END $gender_booking_schema$;
NOTIFY pgrst,'reload schema';

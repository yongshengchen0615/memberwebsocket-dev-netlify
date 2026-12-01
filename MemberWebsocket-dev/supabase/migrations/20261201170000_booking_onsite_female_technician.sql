-- AC-ONSITE-FEMALE: keep female-service restrictions for a specifically
-- assigned technician, while permitting an unassigned onsite female booking.
-- The participant gender and service-type rule remain stored and are checked
-- again during administrative reassignment via validate_stored_booking_eligibility.
-- BOOKING_FEMALE_TECHNICIAN_REQUIRED still applies to assigned male technicians.
DO $onsite_female$
DECLARE
  v_schema text;
  v_def text;
  v_sig text;
  v_before text := 'v_tech_id IS NULL OR v_tech.gender';
  v_after text := 'v_tech_id IS NOT NULL AND v_tech.gender';
  v_template jsonb;
  v_functions jsonb;
BEGIN
  FOR v_schema IN
    SELECT 'public'::text
    UNION ALL
    SELECT runtime_schema FROM platform_private.tenants
      WHERE runtime_schema IS NOT NULL
  LOOP
    IF v_schema <> 'public' AND v_schema !~ '^business_[0-9a-f]{32}$' THEN
      RAISE EXCEPTION 'BOOKING_ONSITE_FEMALE_INVALID_SCHEMA: %',v_schema;
    END IF;
    v_sig := format('%I.validate_group_booking_eligibility(jsonb)',v_schema);
    IF to_regprocedure(v_sig) IS NULL THEN
      RAISE EXCEPTION 'BOOKING_ONSITE_FEMALE_BASE_REQUIRED: %',v_sig;
    END IF;
    v_def := pg_get_functiondef(v_sig::regprocedure);
    IF position(v_before IN v_def) > 0 THEN
      IF (length(v_def)-length(replace(v_def,v_before,'')))<>length(v_before) THEN
        RAISE EXCEPTION 'BOOKING_ONSITE_FEMALE_GUARD_DRIFT: %',v_sig;
      END IF;
      EXECUTE replace(v_def,v_before,v_after);
    ELSIF position(v_after IN v_def)=0 THEN
      RAISE EXCEPTION 'BOOKING_ONSITE_FEMALE_GUARD_MISSING: %',v_sig;
    END IF;
    -- Restrict the RPC to the original trusted caller, including new tenants.
    EXECUTE format(
      'REVOKE ALL ON FUNCTION %I.validate_group_booking_eligibility(jsonb) FROM public,anon,authenticated',
      v_schema);
    EXECUTE format(
      'GRANT EXECUTE ON FUNCTION %I.validate_group_booking_eligibility(jsonb) TO service_role',
      v_schema);
  END LOOP;

  -- Keep the next newly provisioned business identical to existing tenants.
  SELECT snapshot INTO STRICT v_template
  FROM platform_private.business_templates
  WHERE version='business-v1-20261019' FOR UPDATE;
  IF NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(coalesce(v_template->'functions','[]'::jsonb)) item
    WHERE item->>'name'='validate_group_booking_eligibility'
  ) THEN
    RAISE EXCEPTION 'BOOKING_ONSITE_FEMALE_TEMPLATE_GUARD_MISSING';
  END IF;
  SELECT jsonb_agg(
    CASE WHEN f->>'name'='validate_group_booking_eligibility'
      THEN jsonb_set(f,'{definition}',
        to_jsonb(pg_get_functiondef('public.validate_group_booking_eligibility(jsonb)'::regprocedure)))
      ELSE f END ORDER BY ord
  ) INTO v_functions
  FROM jsonb_array_elements(v_template->'functions') WITH ORDINALITY funcs(f,ord);
  UPDATE platform_private.business_templates
  SET snapshot=jsonb_set(v_template,'{functions}',v_functions)
  WHERE version='business-v1-20261019';
END $onsite_female$;

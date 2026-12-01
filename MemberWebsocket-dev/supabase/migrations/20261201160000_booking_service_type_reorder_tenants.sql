-- The admin API uses a verified tenant-scoped PostgREST client.
-- Installing this RPC in public alone makes every tenant write fail with PGRST202.
-- Bring existing tenant schemas AND the future tenant blueprint into alignment,
-- without copying or changing any merchant booking data.
DO $booking_type_sort_tenants$
DECLARE
  v_schema text;
  v_public_function text;
  v_snapshot jsonb;
  v_functions jsonb;
  v_identity_args text;
BEGIN
  SELECT pg_get_functiondef(p.oid), pg_get_function_identity_arguments(p.oid)
    INTO STRICT v_public_function, v_identity_args
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.proname = 'reorder_booking_service_types'
    AND p.prokind = 'f'
    AND p.oid = to_regprocedure('public.reorder_booking_service_types(uuid[],timestamptz[])');

  IF position('public.booking_service_types' IN v_public_function) = 0
     OR position('BOOKING_SERVICE_TYPE_ORDER_CONFLICT' IN v_public_function) = 0
  THEN
    RAISE EXCEPTION 'BOOKING_TYPE_SORT_SOURCE_CONTRACT_CHANGED';
  END IF;

  SELECT snapshot INTO STRICT v_snapshot
  FROM platform_private.business_templates
  WHERE version = 'business-v1-20261019'
  FOR UPDATE;
  IF jsonb_typeof(v_snapshot->'functions') IS DISTINCT FROM 'array'
     OR EXISTS (
       SELECT 1 FROM jsonb_array_elements(v_snapshot->'functions') f
       WHERE f->>'name' = 'reorder_booking_service_types'
     )
  THEN
    RAISE EXCEPTION 'BOOKING_TYPE_SORT_TEMPLATE_DRIFT';
  END IF;

  FOR v_schema IN
    SELECT runtime_schema
    FROM platform_private.tenants
    WHERE runtime_schema IS NOT NULL
    ORDER BY runtime_schema
  LOOP
    IF v_schema !~ '^business_[0-9a-f]{32}$'
       OR to_regclass(format('%I.booking_service_types', v_schema)) IS NULL
    THEN
      RAISE EXCEPTION 'BOOKING_TYPE_SORT_TENANT_SCHEMA_INVALID: %', v_schema;
    END IF;
    IF to_regprocedure(format('%I.reorder_booking_service_types(uuid[],timestamptz[])', v_schema)) IS NOT NULL THEN
      RAISE EXCEPTION 'BOOKING_TYPE_SORT_TENANT_RPC_DRIFT: %', v_schema;
    END IF;

    -- business_sql is the same namespace substitution used by tenant provisioning.
    -- It replaces public table references AND the function's search_path.
    EXECUTE platform_private.business_sql(v_public_function, v_schema);
    EXECUTE format(
      'REVOKE ALL ON FUNCTION %I.reorder_booking_service_types(uuid[],timestamptz[]) FROM PUBLIC, anon, authenticated',
      v_schema
    );
    EXECUTE format(
      'GRANT EXECUTE ON FUNCTION %I.reorder_booking_service_types(uuid[],timestamptz[]) TO service_role',
      v_schema
    );
  END LOOP;

  -- Future merchants must get the same isolated, versioned atomic RPC.
  v_functions := v_snapshot->'functions' || jsonb_build_array(
    jsonb_build_object(
      'name', 'reorder_booking_service_types',
      'identityArgs', v_identity_args,
      'definition', v_public_function
    )
  );
  UPDATE platform_private.business_templates
  SET snapshot = jsonb_set(v_snapshot, '{functions}', v_functions)
  WHERE version = 'business-v1-20261019';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'BOOKING_TYPE_SORT_TEMPLATE_NOT_UPDATED';
  END IF;
END;
$booking_type_sort_tenants$;
NOTIFY pgrst, 'reload schema';

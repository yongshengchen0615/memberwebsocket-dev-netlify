-- AC-OPS-001..004: authorized operational PHONE reservations are not member
-- online bookings. Keep the booking trigger in place for all public/member
-- requests. Only the already-authorized SECURITY DEFINER admin/frontdesk
-- writers can open a request-ID-bound, transaction-local INSERT scope.
-- Live clock, hours, overlap, replay locks, audits, and notices remain active.
-- Forward-only and idempotent. Fail closed on unexpected function drift.
DO $phone_window$
DECLARE
  v_schema text;
  v_signature text;
  v_definition text;
  v_needle text;
  v_previous text;
  v_template jsonb;
  v_count int;
BEGIN
  FOR v_schema IN
    SELECT nspname FROM pg_namespace
    WHERE nspname = 'public' OR nspname ~ '^business_[0-9a-f]{32}$'
    ORDER BY nspname
  LOOP
    IF to_regclass(format('%I.bookings',v_schema)) IS NULL THEN CONTINUE; END IF;
    v_signature := format('%I.enforce_booking_advance_window()',v_schema);
    v_definition := pg_get_functiondef(v_signature::regprocedure);
    IF position('app.authorized_phone_booking_request_id' IN v_definition) = 0 THEN
      v_needle := '        SELECT * INTO v_settings FROM ';
      IF length(v_definition)-length(replace(v_definition,v_needle,'')) <> length(v_needle)
      THEN RAISE EXCEPTION 'PHONE_BOOKING_WINDOW_CONTRACT_CHANGED: %',v_signature; END IF;
      v_definition := replace(v_definition,v_needle,$new$
        -- The privileged helper sets this transaction-local, exact request-ID
        -- scope only after its own admin/frontdesk authorization and slot checks.
        -- A PHONE- prefix alone never relaxes member-facing booking rules.
        IF new.member_id IS NULL
           AND coalesce(new.request_id,'') LIKE 'PHONE-%'
           AND new.service_id = '00000000-0000-4000-8000-000000000010'::uuid
           AND new.contact_source = 'custom'
           AND current_setting('app.authorized_phone_booking_request_id', true) = new.request_id
        THEN RETURN new; END IF;
        SELECT * INTO v_settings FROM $new$);
      EXECUTE v_definition;
    END IF;
  END LOOP;

  FOREACH v_signature IN ARRAY ARRAY[
    'platform_private.admin_create_duration_booking(text,text,text,date,time without time zone,integer,text,timestamptz)',
    'platform_private.frontdesk_create_duration_booking(text,text,text,date,time without time zone,integer,text)'
  ]
  LOOP
    v_definition := pg_get_functiondef(v_signature::regprocedure);
    IF position('app.authorized_phone_booking_request_id' IN v_definition) = 0 THEN
      v_needle := ' v_policy jsonb;v_clock integer;';
      IF length(v_definition)-length(replace(v_definition,v_needle,'')) <> length(v_needle)
      THEN RAISE EXCEPTION 'PHONE_BOOKING_WINDOW_CONTRACT_CHANGED: %',v_signature; END IF;
      v_definition := replace(v_definition,v_needle,
        ' v_policy jsonb;v_clock integer;v_window_scope text;');

      v_needle := ' execute format($insert$';
      IF length(v_definition)-length(replace(v_definition,v_needle,'')) <> length(v_needle)
      THEN RAISE EXCEPTION 'PHONE_BOOKING_WINDOW_CONTRACT_CHANGED: %',v_signature; END IF;
      v_definition := replace(v_definition,v_needle,$new$
 -- The public RPC already verified the actor and request; the helper verifies
 -- current admin/staff permission and PHONE format before opening this scope.
 v_window_scope := current_setting('app.authorized_phone_booking_request_id',true);
 perform set_config('app.authorized_phone_booking_request_id', p_request_id, true);
 execute format($insert$$new$);

      v_needle := '  into v_booking using p_request_id,v_store_id,p_booking_date,p_start_time,p_duration,v_note;';
      IF length(v_definition)-length(replace(v_definition,v_needle,'')) <> length(v_needle)
      THEN RAISE EXCEPTION 'PHONE_BOOKING_WINDOW_CONTRACT_CHANGED: %',v_signature; END IF;
      v_definition := replace(v_definition,v_needle,$new$
  into v_booking using p_request_id,v_store_id,p_booking_date,p_start_time,p_duration,v_note;
 perform set_config('app.authorized_phone_booking_request_id',coalesce(v_window_scope,''),true);$new$);
      EXECUTE v_definition;
    END IF;
  END LOOP;

  -- A merchant created after this deployment must inherit the same trigger;
  -- do not leave the immutable business-v1 blueprint on the old policy.
  SELECT snapshot INTO STRICT v_template
  FROM platform_private.business_templates
  WHERE version='business-v1-20261019' FOR UPDATE;
  SELECT count(*) INTO v_count FROM jsonb_array_elements(v_template->'functions') f
  WHERE f->>'name'='enforce_booking_advance_window';
  IF v_count<>1 THEN RAISE EXCEPTION 'PHONE_BOOKING_WINDOW_CONTRACT_CHANGED: blueprint'; END IF;
  v_template:=jsonb_set(v_template,'{functions}',(
    SELECT jsonb_agg(
      CASE WHEN f->>'name'='enforce_booking_advance_window'
      THEN jsonb_set(f,'{definition}',
           to_jsonb(pg_get_functiondef('public.enforce_booking_advance_window()'::regprocedure)))
      ELSE f END ORDER BY ord)
    FROM jsonb_array_elements(v_template->'functions') WITH ORDINALITY AS entries(f,ord)
  ));
  UPDATE platform_private.business_templates
  SET snapshot=v_template WHERE version='business-v1-20261019';
END $phone_window$;
NOTIFY pgrst,'reload schema';

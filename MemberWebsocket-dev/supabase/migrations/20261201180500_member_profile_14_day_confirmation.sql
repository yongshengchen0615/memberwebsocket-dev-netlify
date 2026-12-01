-- Member self-service confirmation lock: one atomic update for surname, salutation,
-- birthday and telephone; all four share a 14 x 24-hour cooldown.
-- Existing registrations use joined_at; first-time signup needs no extra write.
-- Apply the same column / RPC to existing merchant schemas and their blueprint.
ALTER TABLE public.members
  ADD COLUMN IF NOT EXISTS profile_confirmed_at timestamptz;

CREATE OR REPLACE FUNCTION public.member_save_confirmed_profile(
  p_actor text,
  p_expected_updated_at timestamptz,
  p_fields jsonb,
  p_reason text,
  p_phone_verified boolean DEFAULT false
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $body$
DECLARE
  m public.members%ROWTYPE;
  v_now timestamptz := clock_timestamp();
  v_birthday date;
  v_phone text;
  v_surname text;
  v_salutation text;
  v_reason text := btrim(coalesce(p_reason, ''));
  v_phone_changed boolean;
  v_changed text[];
BEGIN
  SELECT * INTO m FROM public.members
    WHERE line_user_id = p_actor
      AND status = 'active' AND membership_status = 'active'
    FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'MEMBERSHIP_REQUIRED'; END IF;

  IF p_fields IS NULL OR jsonb_typeof(p_fields) <> 'object'
     OR p_fields = '{}'::jsonb
     OR EXISTS (
       SELECT 1 FROM jsonb_object_keys(p_fields) AS k(field)
       WHERE field NOT IN ('surname','salutation','birthday','phone')
     )
  THEN RAISE EXCEPTION 'INVALID_PROFILE_FIELDS'; END IF;

  IF p_fields ? 'birthday' AND
     (jsonb_typeof(p_fields->'birthday') IS DISTINCT FROM 'string'
       OR coalesce(p_fields->>'birthday','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$')
  THEN RAISE EXCEPTION 'INVALID_PROFILE_FIELDS'; END IF;

  v_birthday := CASE WHEN p_fields ? 'birthday'
     THEN (p_fields->>'birthday')::date ELSE m.birthday END;
  v_phone := CASE WHEN p_fields ? 'phone'
     THEN p_fields->>'phone' ELSE m.phone END;
  v_surname := CASE WHEN p_fields ? 'surname'
     THEN btrim(p_fields->>'surname') ELSE m.surname END;
  v_salutation := CASE WHEN p_fields ? 'salutation'
     THEN p_fields->>'salutation' ELSE m.salutation END;

  IF v_birthday IS NULL OR v_birthday < DATE '1900-01-01'
     OR v_birthday > (v_now AT TIME ZONE 'Asia/Taipei')::date
     OR coalesce(length(v_surname), 0) NOT BETWEEN 1 AND 40
     OR v_salutation NOT IN ('mr', 'ms')
     OR v_phone IS NULL OR v_phone !~ '^\+[1-9][0-9]{7,14}$'
     OR v_phone ~ '([0-9])\1{6,}'
     OR (v_phone LIKE '+886%' AND v_phone !~ '^\+886(9[0-9]{8}|[2-8][0-9]{7,8})$')
  THEN RAISE EXCEPTION 'INVALID_PROFILE_FIELDS'; END IF;

  v_phone_changed := v_phone IS DISTINCT FROM m.phone;
  v_changed := array_remove(ARRAY[
    CASE WHEN v_surname IS DISTINCT FROM m.surname THEN 'surname' END,
    CASE WHEN v_salutation IS DISTINCT FROM m.salutation THEN 'salutation' END,
    CASE WHEN v_birthday IS DISTINCT FROM m.birthday THEN 'birthday' END,
    CASE WHEN v_phone_changed THEN 'phone' END
  ], NULL::text);

  -- No-op requests never restart the clock and need no explanation.
  IF cardinality(v_changed) = 0 THEN RETURN to_jsonb(m); END IF;
  IF p_expected_updated_at IS NULL OR m.updated_at <> p_expected_updated_at
  THEN RAISE EXCEPTION 'PROFILE_CONFLICT'; END IF;

  IF v_now < coalesce(m.profile_confirmed_at, m.joined_at, m.created_at) + INTERVAL '14 days'
  THEN RAISE EXCEPTION 'MEMBER_PROFILE_COOLDOWN'; END IF;

  IF length(v_reason) NOT BETWEEN 5 AND 500
  THEN RAISE EXCEPTION 'PROFILE_REASON_REQUIRED'; END IF;

  IF p_phone_verified IS TRUE AND NOT v_phone_changed
  THEN RAISE EXCEPTION 'INVALID_PHONE_VERIFICATION_CONTEXT'; END IF;

  UPDATE public.members
     SET birthday = v_birthday,
         phone = v_phone,
         surname = v_surname,
         salutation = v_salutation,
         phone_verified_e164 = CASE WHEN v_phone_changed AND p_phone_verified IS TRUE
             THEN v_phone ELSE phone_verified_e164 END,
         phone_verified_at = CASE WHEN v_phone_changed AND p_phone_verified IS TRUE
             THEN v_now ELSE phone_verified_at END,
         profile_confirmed_at = v_now,
         updated_at = v_now
   WHERE id = m.id
   RETURNING * INTO m;

  INSERT INTO public.audit_logs (
    audit_id, actor_line_user_id, actor_role, action,
    target_type, target_id, result, detail
  ) VALUES (
    public.new_public_id('AUD'), p_actor, 'member',
    'MEMBER_PROFILE_UPDATED', 'member', m.id::text, 'success',
    jsonb_build_object('profileFields', to_jsonb(v_changed),
      'reason', v_reason, 'confirmationCooldownDays', 14)
  );
  IF v_phone_changed AND p_phone_verified IS TRUE THEN
    INSERT INTO public.audit_logs (
      audit_id, actor_line_user_id, actor_role, action,
      target_type, target_id, result, detail
    ) VALUES (
      public.new_public_id('AUD'), p_actor, 'member',
      'MEMBER_PHONE_VERIFIED', 'member', m.id::text, 'success',
      jsonb_build_object('initialEnrollment', false)
    );
  END IF;
  RETURN to_jsonb(m);
END;
$body$;

REVOKE ALL ON FUNCTION public.member_save_confirmed_profile(text,timestamptz,jsonb,text,boolean)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.member_save_confirmed_profile(text,timestamptz,jsonb,text,boolean)
  TO service_role;

DO $member_profile_tenants$
DECLARE
  v_schema text;
  v_function_definition text;
  v_identity_args text;
  v_snapshot jsonb;
  v_tables jsonb;
  v_functions jsonb;
BEGIN
  SELECT pg_get_functiondef(p.oid), pg_get_function_identity_arguments(p.oid)
    INTO STRICT v_function_definition, v_identity_args
  FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
  WHERE n.nspname='public' AND p.proname='member_save_confirmed_profile';
  IF position('MEMBER_PROFILE_COOLDOWN' IN v_function_definition)=0
     OR position('public.members' IN v_function_definition)=0
  THEN RAISE EXCEPTION 'MEMBER_PROFILE_FUNCTION_CONTRACT_CHANGED'; END IF;

  SELECT snapshot INTO STRICT v_snapshot
  FROM platform_private.business_templates
  WHERE version='business-v1-20261019' FOR UPDATE;
  IF jsonb_typeof(v_snapshot->'functions') IS DISTINCT FROM 'array'
     OR jsonb_typeof(v_snapshot->'tables') IS DISTINCT FROM 'array'
  THEN RAISE EXCEPTION 'MEMBER_PROFILE_TEMPLATE_DRIFT'; END IF;

  -- Reapplying to a development DB that received a SQL trial must be safe;
  -- a changed existing definition, however, is a real contract drift.
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(v_snapshot->'functions') f
       WHERE f->>'name'='member_save_confirmed_profile'
         AND f->>'definition' IS DISTINCT FROM v_function_definition)
  THEN RAISE EXCEPTION 'MEMBER_PROFILE_TEMPLATE_FUNCTION_DRIFT'; END IF;

  IF (SELECT count(*) FROM jsonb_array_elements(v_snapshot->'tables') t
      WHERE t->>'name'='members')<>1
  THEN RAISE EXCEPTION 'MEMBER_PROFILE_TEMPLATE_MEMBERS_MISSING'; END IF;

  FOR v_schema IN SELECT runtime_schema FROM platform_private.tenants ORDER BY runtime_schema LOOP
    IF v_schema !~ '^business_[0-9a-f]{32}$'
       OR to_regclass(format('%I.members',v_schema)) IS NULL
    THEN RAISE EXCEPTION 'MEMBER_PROFILE_TENANT_SCHEMA_INVALID: %',v_schema; END IF;
    EXECUTE format('ALTER TABLE %I.members ADD COLUMN IF NOT EXISTS profile_confirmed_at timestamptz',v_schema);
    EXECUTE platform_private.business_sql(v_function_definition, v_schema);
    EXECUTE format('REVOKE ALL ON FUNCTION %I.member_save_confirmed_profile(text,timestamptz,jsonb,text,boolean) FROM PUBLIC, anon, authenticated',v_schema);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %I.member_save_confirmed_profile(text,timestamptz,jsonb,text,boolean) TO service_role',v_schema);
  END LOOP;

  SELECT jsonb_agg(
    CASE WHEN t->>'name'='members'
      AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(t->'columns') c
        WHERE c->>'name'='profile_confirmed_at')
    THEN jsonb_set(t,'{columns}',t->'columns'||jsonb_build_array(jsonb_build_object(
      'name','profile_confirmed_at','type','timestamp with time zone',
      'default',NULL,'notNull',false,'identity','','generated',''
    )))
    ELSE t END ORDER BY ordinal
  ) INTO v_tables
  FROM jsonb_array_elements(v_snapshot->'tables') WITH ORDINALITY a(t,ordinal);

  v_functions := CASE WHEN EXISTS(
    SELECT 1 FROM jsonb_array_elements(v_snapshot->'functions') f
    WHERE f->>'name'='member_save_confirmed_profile'
  ) THEN v_snapshot->'functions'
  ELSE v_snapshot->'functions'||jsonb_build_array(jsonb_build_object(
    'name','member_save_confirmed_profile',
    'identityArgs',v_identity_args,
    'definition',v_function_definition
  )) END;

  UPDATE platform_private.business_templates
  SET snapshot=jsonb_set(jsonb_set(v_snapshot,'{tables}',v_tables),'{functions}',v_functions)
  WHERE version='business-v1-20261019';
  IF NOT FOUND THEN RAISE EXCEPTION 'MEMBER_PROFILE_TEMPLATE_NOT_UPDATED'; END IF;
END;
$member_profile_tenants$;

NOTIFY pgrst, 'reload schema';

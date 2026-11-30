-- AC-007: The contact-details and group write RPCs validate the minimum
-- BEFORE the bookings trigger runs. Patch their original validation in place
-- to honor effective member-tier notice, preserving all other booking behavior.
-- Only BOOK- member-online request IDs receive the tier override.
DO $fix_booking_notice$
DECLARE
  scope_name text; name text; func_def text;
  signature_oid oid; needle text := 'coalesce(v_settings.min_advance_days,0)';
  replacement text; hits integer; updated_count integer := 0;
  funcs text[] := array[
    'create_booking_bundle_request',
    'update_booking_bundle_request',
    'create_group_booking_request',
    'update_group_booking_request'
  ];
BEGIN
  FOR scope_name IN
    SELECT nspname FROM pg_namespace WHERE nspname='public' OR nspname LIKE 'business_%' ORDER BY 1
  LOOP
    IF to_regclass(format('%I.membership_tier_settings',scope_name)) IS NULL
       OR to_regclass(format('%I.booking_settings',scope_name)) IS NULL THEN
      CONTINUE;
    END IF;
    FOREACH name IN ARRAY funcs LOOP
      SELECT p.oid,pg_get_functiondef(p.oid) INTO signature_oid,func_def
      FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname=scope_name AND p.proname=name;
      IF NOT FOUND OR signature_oid IS NULL THEN
        RAISE EXCEPTION 'TIER_NOTICE_BOOKING_FUNCTION_MISSING: %.%',scope_name,name;
      END IF;
      -- Reruns after the test DB was pre-upgraded are safe, but never hide
      -- an unexpected divergent function signature or validation body.
      IF position('minOnlineBookingDays' IN func_def)>0 THEN
        IF position('member_booking_tier_privileges' IN func_def)=0 THEN
          RAISE EXCEPTION 'TIER_NOTICE_BOOKING_PATCH_MISMATCH: %.%',scope_name,name;
        END IF;
        CONTINUE;
      END IF;
      hits := (length(func_def)-length(replace(func_def,needle,'')))/length(needle);
      IF hits <> 1 OR position('BOOKING_TOO_EARLY' IN func_def)=0
         OR position('p_request_id' IN func_def)=0
         OR position('p_member_id' IN func_def)=0 THEN
        RAISE EXCEPTION 'TIER_NOTICE_BOOKING_PATCH_MISMATCH: %.%',scope_name,name;
      END IF;
      replacement:=format(
        'coalesce(CASE WHEN p_request_id LIKE ''BOOK-%%'' THEN (%I.member_booking_tier_privileges(p_member_id)->>''minOnlineBookingDays'')::integer END,v_settings.min_advance_days,0)',
        scope_name);
      func_def:=replace(func_def,needle,replacement);
      EXECUTE func_def;
      updated_count:=updated_count+1;
    END LOOP;
  END LOOP;
  IF updated_count<4 AND NOT EXISTS(
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='public' AND p.proname='create_group_booking_request'
      AND position('minOnlineBookingDays' IN pg_get_functiondef(p.oid))>0
  ) THEN RAISE EXCEPTION 'TIER_NOTICE_BOOKING_PATCH_INCOMPLETE'; END IF;
END $fix_booking_notice$;

-- Provision future merchants with the same patched RPC definitions.
DO $blueprint_booking_notice$
DECLARE snapshot_value jsonb; current_functions jsonb;
  funcs text[]:=array[
    'create_booking_bundle_request','update_booking_bundle_request',
    'create_group_booking_request','update_group_booking_request'
  ];
BEGIN
  SELECT jsonb_agg(jsonb_build_object(
    'name',p.proname,'definition',pg_get_functiondef(p.oid),
    'identityArgs',pg_get_function_identity_arguments(p.oid)
  )) INTO current_functions
  FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
  WHERE n.nspname='public' AND p.proname=ANY(funcs);
  IF jsonb_array_length(coalesce(current_functions,'[]'::jsonb))<>4 THEN
    RAISE EXCEPTION 'TIER_NOTICE_BOOKING_TEMPLATE_MISSING';
  END IF;
  SELECT snapshot INTO STRICT snapshot_value
    FROM platform_private.business_templates
    WHERE version='business-v1-20261019' FOR UPDATE;
  snapshot_value:=jsonb_set(snapshot_value,'{functions}',
    coalesce((
      SELECT jsonb_agg(f ORDER BY ord)
      FROM jsonb_array_elements(snapshot_value->'functions')
      WITH ORDINALITY AS entries(f,ord)
      WHERE f->>'name'<>ALL(funcs)
    ),'[]'::jsonb)||current_functions);
  UPDATE platform_private.business_templates SET snapshot=snapshot_value
  WHERE version='business-v1-20261019';
END $blueprint_booking_notice$;
NOTIFY pgrst,'reload schema';

-- Keep the existing nullable DATE and all month-based ticket / booking readers.
-- Year 0004 is a reserved leap-year encoding outside the accepted legacy range.
-- Only MM-DD can create this encoding through the JSON RPCs. No row is rewritten.
-- Patch each installed function in place so tenant-specific logic, security
-- attributes, grants and the existing consent, OTP and audit transactions survive.
DO $migration$
DECLARE
  tenant text;
  fn text;
  original text;
  revised text;
  anchor text;
  patch text;
  signature regprocedure;
  blueprint jsonb;
  idx integer;
BEGIN
  SELECT snapshot->'functions' INTO STRICT blueprint FROM platform_private.business_templates
    WHERE version='business-v1-20261019' FOR UPDATE;
  FOR tenant IN
    SELECT 'public' UNION ALL SELECT runtime_schema FROM platform_private.tenants
    UNION ALL SELECT '@template'
  LOOP
    IF tenant IS NULL OR (tenant NOT IN ('public','@template') AND tenant !~ '^business_[0-9a-f]{32}$')
    THEN RAISE EXCEPTION 'MEMBER_BIRTHDAY_SCHEMA_INVALID'; END IF;
    FOREACH fn IN ARRAY ARRAY['accept_membership_terms','accept_membership_terms_api',
                               'member_save_confirmed_profile','backfill_fixed_tickets_for_member']
    LOOP
      IF tenant='@template' THEN
        SELECT (ord-1)::integer, f->>'definition' INTO STRICT idx,original
          FROM jsonb_array_elements(blueprint) WITH ORDINALITY a(f,ord) WHERE f->>'name'=fn;
      ELSE
        SELECT p.oid::regprocedure, pg_get_functiondef(p.oid) INTO STRICT signature,original
          FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
          WHERE n.nspname=tenant AND p.proname=fn;
      END IF;
      IF original IS NULL THEN RAISE EXCEPTION 'MEMBER_BIRTHDAY_MISSING % %',tenant,fn; END IF;
      IF strpos(original,'/* optional birthday #467 */')>0 THEN CONTINUE; END IF;

      CASE fn
      WHEN 'accept_membership_terms' THEN
        anchor := $old$p_birthday is null or p_birthday > current_date or p_birthday < date '1900-01-01'$old$;
        patch := $new$/* optional birthday #467 */
        p_phone is null or p_salutation is null
        or (p_birthday is not null and extract(year from p_birthday) <> 4
            and (p_birthday > current_date or p_birthday < date '1900-01-01'))$new$;
      WHEN 'accept_membership_terms_api' THEN
        anchor := $old$v_birthday := (p_payload->>'birthday')::date;$old$;
        patch := $new$/* optional birthday #467 */
      if p_payload->>'birthday' ~ '^[0-9]{2}-[0-9]{2}$' then
        v_birthday := ('0004-' || (p_payload->>'birthday'))::date;
      elsif p_payload->>'birthday' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
            and p_payload->>'birthday' >= '1900-01-01' then
        v_birthday := (p_payload->>'birthday')::date;
      else raise exception 'INVALID_PROFILE';
      end if;$new$;
      WHEN 'member_save_confirmed_profile' THEN
        anchor := $old$IF p_fields ? 'birthday' AND
     (jsonb_typeof(p_fields->'birthday') IS DISTINCT FROM 'string'
       OR coalesce(p_fields->>'birthday','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$')
  THEN RAISE EXCEPTION 'INVALID_PROFILE_FIELDS'; END IF;

  v_birthday := CASE WHEN p_fields ? 'birthday'
     THEN (p_fields->>'birthday')::date ELSE m.birthday END;$old$;
        patch := $new$/* optional birthday #467 */
  v_birthday := m.birthday;
  IF p_fields ? 'birthday' THEN
    BEGIN
      IF p_fields->>'birthday' = '' THEN
        v_birthday := NULL;
      ELSIF p_fields->>'birthday' ~ '^[0-9]{2}-[0-9]{2}$' THEN
        -- Re-submitting the visible month and day must never erase a legacy
        -- year, move the cooldown clock or trigger another issuance.
        IF to_char(m.birthday,'MM-DD') IS DISTINCT FROM (p_fields->>'birthday') THEN
          v_birthday := ('0004-' || (p_fields->>'birthday'))::date;
        END IF;
      ELSIF p_fields->>'birthday' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
            AND p_fields->>'birthday' >= '1900-01-01' THEN
        v_birthday := (p_fields->>'birthday')::date;
      ELSE RAISE EXCEPTION 'INVALID_PROFILE_FIELDS';
      END IF;
    EXCEPTION WHEN datetime_field_overflow OR invalid_datetime_format THEN
      RAISE EXCEPTION 'INVALID_PROFILE_FIELDS';
    END;
  END IF;$new$;
        IF strpos(original, $old$v_birthday IS NULL OR v_birthday < DATE '1900-01-01'$old$)=0
        THEN RAISE EXCEPTION 'MEMBER_BIRTHDAY_PROFILE_DRIFT %',tenant; END IF;
        original := replace(original, $old$v_birthday IS NULL OR v_birthday < DATE '1900-01-01'$old$,
          $new$v_salutation IS NULL OR (v_birthday IS NOT NULL AND extract(year from v_birthday) <> 4 AND v_birthday < DATE '1900-01-01')$new$);
      WHEN 'backfill_fixed_tickets_for_member' THEN
        -- Ordinary fixed tickets still apply when joining without a birthday.
        -- issue_fixed_tickets itself checks the birthday and annual grant key.
        -- Clearing a birthday alone must not trigger a backfill.
        anchor := 'and new.birthday is not null';
        patch := $new$/* optional birthday #467 */
     and (new.birthday is not null or (tg_op='UPDATE' and old.membership_status is distinct from new.membership_status))$new$;
      END CASE;
      revised := replace(original,anchor,patch);
      IF revised=original OR strpos(revised,'/* optional birthday #467 */')=0
      THEN RAISE EXCEPTION 'MEMBER_BIRTHDAY_CONTRACT_DRIFT % %',tenant,fn; END IF;
      IF tenant='@template' THEN
        blueprint := jsonb_set(blueprint,ARRAY[idx::text,'definition'],to_jsonb(revised));
      ELSE
        EXECUTE revised;
        IF fn<>'backfill_fixed_tickets_for_member' THEN
          EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated',signature);
          EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role',signature);
        END IF;
      END IF;
    END LOOP;
  END LOOP;
  UPDATE platform_private.business_templates SET snapshot=jsonb_set(snapshot,'{functions}',blueprint)
    WHERE version='business-v1-20261019';
END;
$migration$;
NOTIFY pgrst, 'reload schema';

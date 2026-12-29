-- Visibility is a merchant/tier display preference only; booking and settlement rules remain unchanged.
-- Stale admin clients that omit showMonthlyPrivileges preserve the existing flag.
DO $monthly$
DECLARE scope_name text;
BEGIN
  FOR scope_name IN
    SELECT nspname FROM pg_namespace WHERE nspname='public' OR nspname LIKE 'business_%' ORDER BY 1
  LOOP
    IF to_regclass(format('%I.membership_tier_settings',scope_name)) IS NULL THEN CONTINUE; END IF;
    EXECUTE format('ALTER TABLE %I.membership_tier_settings ADD COLUMN IF NOT EXISTS show_monthly_privileges boolean NOT NULL DEFAULT true',scope_name);
    EXECUTE format($fn$
      CREATE OR REPLACE FUNCTION %1$I.save_tier_settings_with_privileges(
        p_actor_line_user_id text, p_settings jsonb
      ) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
      AS $body$
      DECLARE item jsonb;
        ticket_limit integer; booking_days integer;
        bonus_percent integer; bonus_points integer;
      BEGIN
        IF jsonb_typeof(p_settings) <> 'array' OR jsonb_array_length(p_settings) <> 4 THEN
          RAISE EXCEPTION 'INVALID_TIER_SETTINGS';
        END IF;
        FOR item IN SELECT value FROM jsonb_array_elements(p_settings) LOOP
          IF coalesce(item->>'usableTicketsPerBooking','0') !~ '^(0|[1-9][0-9]{0,2})$'
             OR coalesce(item->>'maxOnlineBookingDays','0') !~ '^(0|[1-9][0-9]{0,2})$'
             OR coalesce(item->>'activityBonusPercent','0') !~ '^(0|[1-9][0-9]{0,2})$'
             OR coalesce(item->>'activityBonusPoints','0') !~ '^(0|[1-9][0-9]{0,2})$' THEN
            RAISE EXCEPTION 'INVALID_TIER_PRIVILEGES';
          END IF;
          IF item ? 'showMonthlyPrivileges'
             AND jsonb_typeof(item->'showMonthlyPrivileges') IS DISTINCT FROM 'boolean' THEN
            RAISE EXCEPTION 'INVALID_TIER_PRIVILEGES';
          END IF;
          ticket_limit := coalesce((item->>'usableTicketsPerBooking')::integer,0);
          booking_days := coalesce((item->>'maxOnlineBookingDays')::integer,0);
          bonus_percent := coalesce((item->>'activityBonusPercent')::integer,0);
          bonus_points := coalesce((item->>'activityBonusPoints')::integer,0);
          IF ticket_limit > 50 OR booking_days > 365 OR bonus_percent > 100 OR bonus_points > 50 THEN
            RAISE EXCEPTION 'INVALID_TIER_PRIVILEGES';
          END IF;
        END LOOP;
        -- Keep the current transaction's four-tier validation, optimistic CAS and audit.
        PERFORM %1$I.save_tier_settings(p_actor_line_user_id,p_settings);
        FOR item IN SELECT value FROM jsonb_array_elements(p_settings) LOOP
          UPDATE %1$I.membership_tier_settings
          SET usable_tickets_per_booking = nullif((item->>'usableTicketsPerBooking')::integer,0),
              max_online_booking_days = nullif((item->>'maxOnlineBookingDays')::integer,0),
              activity_bonus_percent = coalesce((item->>'activityBonusPercent')::integer,0),
              activity_bonus_points = coalesce((item->>'activityBonusPoints')::integer,0),
              show_monthly_privileges = CASE WHEN item ? 'showMonthlyPrivileges'
                THEN (item->>'showMonthlyPrivileges')::boolean ELSE show_monthly_privileges END
          WHERE tier_key = item->>'tierKey';
        END LOOP;
      END $body$;
    $fn$,scope_name);
    EXECUTE format('REVOKE ALL ON FUNCTION %I.save_tier_settings_with_privileges(text,jsonb) FROM PUBLIC, anon, authenticated',scope_name);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %I.save_tier_settings_with_privileges(text,jsonb) TO service_role',scope_name);
  END LOOP;
END $monthly$;

-- New merchants are provisioned from a stored snapshot, not from existing public tables.
DO $blueprint$
DECLARE snapshot_value jsonb; column_spec jsonb; function_spec jsonb;
BEGIN
  SELECT jsonb_build_object(
    'name',a.attname,'type',format_type(a.atttypid,a.atttypmod),
    'default',pg_get_expr(d.adbin,d.adrelid),'notNull',a.attnotnull,'identity','','generated','')
  INTO STRICT column_spec
  FROM pg_attribute a JOIN pg_class r ON r.oid=a.attrelid
  JOIN pg_namespace n ON n.oid=r.relnamespace
  LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
  WHERE n.nspname='public' AND r.relname='membership_tier_settings'
    AND a.attname='show_monthly_privileges' AND NOT a.attisdropped;
  SELECT jsonb_build_object(
    'name',p.proname,'definition',pg_get_functiondef(p.oid),
    'identityArgs',pg_get_function_identity_arguments(p.oid))
  INTO STRICT function_spec
  FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
  WHERE n.nspname='public' AND p.proname='save_tier_settings_with_privileges';
  SELECT snapshot INTO STRICT snapshot_value
  FROM platform_private.business_templates WHERE version='business-v1-20261019' FOR UPDATE;
  snapshot_value:=jsonb_set(snapshot_value,'{tables}',(
    SELECT jsonb_agg(
      CASE WHEN t->>'name'='membership_tier_settings'
        THEN jsonb_set(t,'{columns}',CASE WHEN EXISTS(
          SELECT 1 FROM jsonb_array_elements(t->'columns') c WHERE c->>'name'='show_monthly_privileges'
        ) THEN t->'columns' ELSE t->'columns'||jsonb_build_array(column_spec) END)
        ELSE t END ORDER BY ord)
    FROM jsonb_array_elements(snapshot_value->'tables') WITH ORDINALITY AS entries(t,ord)
  ));
  snapshot_value:=jsonb_set(snapshot_value,'{functions}',(
    SELECT jsonb_agg(CASE WHEN f->>'name'='save_tier_settings_with_privileges' THEN function_spec ELSE f END ORDER BY ord)
    FROM jsonb_array_elements(snapshot_value->'functions') WITH ORDINALITY AS entries(f,ord)
  ));
  UPDATE platform_private.business_templates SET snapshot=snapshot_value
  WHERE version='business-v1-20261019';
END $blueprint$;
NOTIFY pgrst,'reload schema';

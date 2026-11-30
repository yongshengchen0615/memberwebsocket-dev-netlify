-- AC-001..AC-006: Nullable per-tier online booking minimum.
-- NULL inherits merchant min; integer 0 explicitly permits same-day member booking.
-- Admin / phone / accessible snapshot and all existing booking rows retain previous rules.
DO $tier_min$
DECLARE scope_name text;
BEGIN
  FOR scope_name IN SELECT nspname FROM pg_namespace WHERE nspname='public' OR nspname LIKE 'business_%' ORDER BY 1 LOOP
    IF to_regclass(format('%I.membership_tier_settings',scope_name)) IS NULL
       OR to_regclass(format('%I.booking_settings',scope_name)) IS NULL THEN CONTINUE; END IF;
    EXECUTE format('ALTER TABLE %I.membership_tier_settings ADD COLUMN IF NOT EXISTS min_online_booking_days integer CONSTRAINT membership_tier_settings_min_online_booking_days_check CHECK (min_online_booking_days BETWEEN 0 AND 365)',scope_name);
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
          IF item ? 'minOnlineBookingDays' AND item->'minOnlineBookingDays' <> 'null'::jsonb THEN
            IF jsonb_typeof(item->'minOnlineBookingDays') <> 'number'
               OR coalesce(item->>'minOnlineBookingDays','') !~ '^(0|[1-9][0-9]{0,2}) coalesce(item->>'usableTicketsPerBooking','0') !~ '^(0|[1-9][0-9]{0,2})$'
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
              min_online_booking_days = CASE WHEN item ? 'minOnlineBookingDays' THEN (item->>'minOnlineBookingDays')::integer ELSE min_online_booking_days END,
              activity_bonus_percent = coalesce((item->>'activityBonusPercent')::integer,0),
              activity_bonus_points = coalesce((item->>'activityBonusPoints')::integer,0),
              show_monthly_privileges = CASE WHEN item ? 'showMonthlyPrivileges'
                THEN (item->>'showMonthlyPrivileges')::boolean ELSE show_monthly_privileges END
          WHERE tier_key = item->>'tierKey';
        END LOOP;
      END $body$;
    $fn$,scope_name); THEN
              RAISE EXCEPTION 'INVALID_TIER_PRIVILEGES';
            END IF;
            IF (item->>'minOnlineBookingDays')::integer > 365 THEN RAISE EXCEPTION 'INVALID_TIER_PRIVILEGES'; END IF;
          END IF;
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
    EXECUTE format($fn$
      CREATE OR REPLACE FUNCTION %1$I.member_booking_tier_privileges(p_member_id uuid)
      RETURNS jsonb LANGUAGE sql STABLE SET search_path TO ''
      AS $body$
        SELECT coalesce((
          SELECT jsonb_build_object(
            'tierKey',t.tier_key,
            'usableTicketsPerBooking',coalesce(t.usable_tickets_per_booking,0),
            'maxOnlineBookingDays',coalesce(t.max_online_booking_days,0),
            'minOnlineBookingDays',t.min_online_booking_days)
          FROM %1$I.membership_tier_settings t
          WHERE t.required_service_minutes <=
            (SELECT coalesce(sum(e.minutes),0) FROM %1$I.service_time_entries e
             WHERE e.member_id=p_member_id)
          ORDER BY t.required_service_minutes DESC LIMIT 1
        ),'{}'::jsonb)
      $body$;
    $fn$,scope_name);
    EXECUTE format($fn$
      CREATE OR REPLACE FUNCTION %1$I.enforce_booking_advance_window()
      RETURNS trigger LANGUAGE plpgsql SET search_path TO ''
      AS $body$
      DECLARE v_settings %1$I.booking_settings%%rowtype;
        v_today date; v_tier_days integer; v_tier_min_days integer; v_min_days integer; v_max_days integer;
      BEGIN
        IF new.receipt_submission_id IS NOT NULL AND EXISTS (
          SELECT 1 FROM %1$I.booking_receipts r
          WHERE r.receipt_id=new.receipt_submission_id AND r.member_id=new.member_id
            AND r.submission_mode='accessible' AND r.status IN ('awaiting_review','bound')
        ) THEN RETURN new; END IF;
        IF tg_op='UPDATE' AND new.booking_date IS NOT DISTINCT FROM old.booking_date THEN
          RETURN new;
        END IF;
        SELECT * INTO v_settings FROM %1$I.booking_settings WHERE id=1;
        IF NOT FOUND THEN RAISE EXCEPTION 'BOOKING_SETTINGS_MISSING'; END IF;
        v_today:=%1$I.booking_business_date(
          clock_timestamp() AT TIME ZONE 'Asia/Taipei',
          v_settings.work_start_time,v_settings.work_end_time);
        IF new.member_id IS NOT NULL AND coalesce(new.request_id,'') LIKE 'BOOK-%%' THEN
          SELECT t.max_online_booking_days,t.min_online_booking_days INTO v_tier_days,v_tier_min_days
          FROM %1$I.membership_tier_settings t
          WHERE t.required_service_minutes <= (
            SELECT coalesce(sum(e.minutes),0) FROM %1$I.service_time_entries e
            WHERE e.member_id=new.member_id)
          ORDER BY t.required_service_minutes DESC LIMIT 1;
        END IF;
        v_min_days:=coalesce(v_tier_min_days,v_settings.min_advance_days,0);
        IF new.booking_date < v_today+v_min_days THEN RAISE EXCEPTION 'BOOKING_TOO_EARLY'; END IF;
        v_max_days:=coalesce(v_tier_days,v_settings.max_advance_days,0);
        IF v_max_days>0 AND new.booking_date>v_today+v_max_days THEN
          RAISE EXCEPTION 'BOOKING_TOO_FAR';
        END IF;
        RETURN new;
      END
      $body$;
    $fn$,scope_name);
    EXECUTE format('REVOKE ALL ON FUNCTION %I.save_tier_settings_with_privileges(text,jsonb), %I.member_booking_tier_privileges(uuid), %I.enforce_booking_advance_window() FROM PUBLIC, anon, authenticated',scope_name,scope_name,scope_name);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %I.save_tier_settings_with_privileges(text,jsonb), %I.member_booking_tier_privileges(uuid), %I.enforce_booking_advance_window() TO service_role',scope_name,scope_name,scope_name);
  END LOOP;
END $tier_min$;

-- New merchant provisioning uses a stored snapshot; keep it consistent with public.
DO $blueprint$
DECLARE snapshot_value jsonb; column_spec jsonb; constraint_spec jsonb; fn_specs jsonb;
BEGIN
  SELECT jsonb_build_object('name',a.attname,'type',format_type(a.atttypid,a.atttypmod),
    'default',pg_get_expr(d.adbin,d.adrelid),'notNull',a.attnotnull,'identity','','generated','') INTO STRICT column_spec
  FROM pg_attribute a JOIN pg_class r ON r.oid=a.attrelid
  JOIN pg_namespace n ON n.oid=r.relnamespace
  LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
  WHERE n.nspname='public' AND r.relname='membership_tier_settings' AND a.attname='min_online_booking_days' AND NOT a.attisdropped;
  SELECT jsonb_build_object('table',r.relname,'name',c.conname,'type',c.contype,'definition',pg_get_constraintdef(c.oid)) INTO STRICT constraint_spec
  FROM pg_constraint c JOIN pg_class r ON r.oid=c.conrelid JOIN pg_namespace n ON n.oid=r.relnamespace
  WHERE n.nspname='public' AND r.relname='membership_tier_settings' AND c.conname='membership_tier_settings_min_online_booking_days_check';
  SELECT jsonb_agg(jsonb_build_object('name',p.proname,'definition',pg_get_functiondef(p.oid),
    'identityArgs',pg_get_function_identity_arguments(p.oid))) INTO fn_specs
  FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
  WHERE n.nspname='public' AND p.proname IN ('save_tier_settings_with_privileges','member_booking_tier_privileges','enforce_booking_advance_window');
  IF jsonb_array_length(coalesce(fn_specs,'[]'::jsonb))<>3 THEN RAISE EXCEPTION 'TIER_MIN_BLUEPRINT_FUNCTIONS_MISSING'; END IF;
  SELECT snapshot INTO STRICT snapshot_value FROM platform_private.business_templates WHERE version='business-v1-20261019' FOR UPDATE;
  snapshot_value:=jsonb_set(snapshot_value,'{tables}',(
    SELECT jsonb_agg(CASE WHEN t->>'name'='membership_tier_settings' THEN
      jsonb_set(t,'{columns}',CASE WHEN EXISTS(SELECT 1 FROM jsonb_array_elements(t->'columns') c WHERE c->>'name'='min_online_booking_days')
        THEN t->'columns' ELSE t->'columns'||jsonb_build_array(column_spec) END)
      ELSE t END ORDER BY ord) FROM jsonb_array_elements(snapshot_value->'tables') WITH ORDINALITY AS entries(t,ord)));
  snapshot_value:=jsonb_set(snapshot_value,'{constraints}',coalesce((
    SELECT jsonb_agg(c ORDER BY ord) FROM jsonb_array_elements(snapshot_value->'constraints') WITH ORDINALITY AS entries(c,ord)
      WHERE c->>'name'<>'membership_tier_settings_min_online_booking_days_check'),'[]'::jsonb)||jsonb_build_array(constraint_spec));
  snapshot_value:=jsonb_set(snapshot_value,'{functions}',coalesce((
    SELECT jsonb_agg(f ORDER BY ord) FROM jsonb_array_elements(snapshot_value->'functions') WITH ORDINALITY AS entries(f,ord)
      WHERE f->>'name' NOT IN ('save_tier_settings_with_privileges','member_booking_tier_privileges','enforce_booking_advance_window')),'[]'::jsonb)||fn_specs);
  UPDATE platform_private.business_templates SET snapshot=snapshot_value WHERE version='business-v1-20261019';
END $blueprint$;
NOTIFY pgrst,'reload schema';

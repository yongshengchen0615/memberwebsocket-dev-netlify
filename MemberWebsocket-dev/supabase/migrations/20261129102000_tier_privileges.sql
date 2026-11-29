-- AC-001..AC-008: merchant-scoped tier privileges. All defaults are disabled/inherited.
-- Existing tickets, service-time entries and booking rows are not rewritten.
-- Apply to the legacy public schema and each existing provisioned merchant schema.
DO $migration$
DECLARE
  scope_name text;
BEGIN
  FOR scope_name IN
    SELECT nspname FROM pg_namespace
    WHERE nspname = 'public' OR nspname LIKE 'business_%'
    ORDER BY 1
  LOOP
    IF to_regclass(format('%I.membership_tier_settings', scope_name)) IS NULL
       OR to_regclass(format('%I.booking_completion_settlements', scope_name)) IS NULL
       OR to_regclass(format('%I.booking_settings', scope_name)) IS NULL THEN
      CONTINUE;
    END IF;
    EXECUTE format($ddl$
      ALTER TABLE %1$I.membership_tier_settings
        ADD COLUMN IF NOT EXISTS usable_tickets_per_booking integer
          CHECK (usable_tickets_per_booking BETWEEN 1 AND 50),
        ADD COLUMN IF NOT EXISTS max_online_booking_days integer
          CHECK (max_online_booking_days BETWEEN 1 AND 365),
        ADD COLUMN IF NOT EXISTS activity_bonus_percent integer NOT NULL DEFAULT 0
          CHECK (activity_bonus_percent BETWEEN 0 AND 100),
        ADD COLUMN IF NOT EXISTS activity_bonus_points integer NOT NULL DEFAULT 0
          CHECK (activity_bonus_points BETWEEN 0 AND 50)
    $ddl$, scope_name);
    EXECUTE format('ALTER TABLE %I.booking_completion_settlements ADD COLUMN IF NOT EXISTS tier_bonus_details jsonb NOT NULL DEFAULT ''{}''::jsonb', scope_name);

    -- Preserve the existing four-tier validation, CAS update and audit.
    -- The old save RPC and unrelated columns remain backward compatible.
    EXECUTE format($fn$
      CREATE OR REPLACE FUNCTION %1$I.save_tier_settings_with_privileges(
        p_actor_line_user_id text, p_settings jsonb
      ) RETURNS void
      LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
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
          ticket_limit := coalesce((item->>'usableTicketsPerBooking')::integer,0);
          booking_days := coalesce((item->>'maxOnlineBookingDays')::integer,0);
          bonus_percent := coalesce((item->>'activityBonusPercent')::integer,0);
          bonus_points := coalesce((item->>'activityBonusPoints')::integer,0);
          IF ticket_limit > 50 OR booking_days > 365 OR bonus_percent > 100 OR bonus_points > 50 THEN
            RAISE EXCEPTION 'INVALID_TIER_PRIVILEGES';
          END IF;
        END LOOP;
        PERFORM %1$I.save_tier_settings(p_actor_line_user_id,p_settings);
        FOR item IN SELECT value FROM jsonb_array_elements(p_settings) LOOP
          UPDATE %1$I.membership_tier_settings
          SET usable_tickets_per_booking = nullif((item->>'usableTicketsPerBooking')::integer,0),
              max_online_booking_days = nullif((item->>'maxOnlineBookingDays')::integer,0),
              activity_bonus_percent = coalesce((item->>'activityBonusPercent')::integer,0),
              activity_bonus_points = coalesce((item->>'activityBonusPoints')::integer,0)
          WHERE tier_key = item->>'tierKey';
        END LOOP;
      END
      $body$;
    $fn$, scope_name);
    EXECUTE format('REVOKE ALL ON FUNCTION %I.save_tier_settings_with_privileges(text,jsonb) FROM PUBLIC, anon, authenticated', scope_name);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %I.save_tier_settings_with_privileges(text,jsonb) TO service_role', scope_name);

    -- Read only the effective tier for this member from the persisted service-time ledger.
    -- Never trust the tier key or the booking ceiling supplied by the browser.
    EXECUTE format($fn$
      CREATE OR REPLACE FUNCTION %1$I.member_booking_tier_privileges(p_member_id uuid)
      RETURNS jsonb LANGUAGE sql STABLE SET search_path TO ''
      AS $body$
        SELECT coalesce((
          SELECT jsonb_build_object(
            'tierKey',t.tier_key,
            'usableTicketsPerBooking',coalesce(t.usable_tickets_per_booking,0),
            'maxOnlineBookingDays',coalesce(t.max_online_booking_days,0))
          FROM %1$I.membership_tier_settings t
          WHERE t.required_service_minutes <=
            (SELECT coalesce(sum(e.minutes),0) FROM %1$I.service_time_entries e
             WHERE e.member_id=p_member_id)
          ORDER BY t.required_service_minutes DESC LIMIT 1
        ),'{}'::jsonb)
      $body$;
    $fn$,scope_name);
    EXECUTE format('REVOKE ALL ON FUNCTION %I.member_booking_tier_privileges(uuid) FROM PUBLIC, anon, authenticated',scope_name);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %I.member_booking_tier_privileges(uuid) TO service_role',scope_name);

    -- Defense in depth: database BEFORE trigger must agree with server-calculated dates.
    -- Non-member PHONE bookings keep their merchant-wide policy.
    EXECUTE format($fn$
      CREATE OR REPLACE FUNCTION %1$I.enforce_booking_advance_window()
      RETURNS trigger LANGUAGE plpgsql SET search_path TO ''
      AS $body$
      DECLARE v_settings %1$I.booking_settings%%rowtype;
        v_today date; v_tier_days integer; v_max_days integer;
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
        IF new.booking_date < v_today+coalesce(v_settings.min_advance_days,0) THEN
          RAISE EXCEPTION 'BOOKING_TOO_EARLY';
        END IF;
        IF new.member_id IS NOT NULL AND coalesce(new.request_id,'') LIKE 'BOOK-%%' THEN
          SELECT t.max_online_booking_days INTO v_tier_days
          FROM %1$I.membership_tier_settings t
          WHERE t.required_service_minutes <= (
            SELECT coalesce(sum(e.minutes),0) FROM %1$I.service_time_entries e
            WHERE e.member_id=new.member_id)
          ORDER BY t.required_service_minutes DESC LIMIT 1;
        END IF;
        v_max_days:=coalesce(v_tier_days,v_settings.max_advance_days,0);
        IF v_max_days>0 AND new.booking_date>v_today+v_max_days THEN
          RAISE EXCEPTION 'BOOKING_TOO_FAR';
        END IF;
        RETURN new;
      END
      $body$;
    $fn$,scope_name);

    -- Only the canonical settlement path can grant a tier activity bonus.
    -- Never extend occupied time, award twice or stack overlapping activities.
    EXECUTE format($fn$
      CREATE OR REPLACE FUNCTION %1$I.award_booking_tier_activity_bonus()
      RETURNS trigger LANGUAGE plpgsql SET search_path TO ''
      AS $body$
      DECLARE
        v_date date; v_booking_party integer; v_prior_minutes integer;
        v_tier record; v_activities jsonb; v_bonus_minutes integer:=0;
        v_points integer:=0; v_count integer;
        v_card record;
      BEGIN
        IF new.service_minutes <= 0 THEN RETURN new; END IF;
        SELECT b.booking_date,coalesce(b.party_size,1)
        INTO v_date,v_booking_party FROM %1$I.bookings b WHERE b.id=new.booking_id;
        SELECT greatest(0,coalesce(sum(e.minutes),0)::integer-new.service_minutes)
          INTO v_prior_minutes FROM %1$I.service_time_entries e
          WHERE e.member_id=new.member_id;
        SELECT * INTO v_tier FROM %1$I.membership_tier_settings t
          WHERE t.required_service_minutes<=v_prior_minutes
          ORDER BY t.required_service_minutes DESC LIMIT 1;
        IF NOT FOUND OR (v_tier.activity_bonus_percent=0 AND v_tier.activity_bonus_points=0) THEN
          RETURN new;
        END IF;
        SELECT jsonb_agg(jsonb_build_object('id',c.calendar_item_id,'title',c.title)
                         ORDER BY c.starts_on,c.calendar_item_id)
        INTO v_activities
        FROM %1$I.calendar_items c
        WHERE c.item_type='event' AND c.status='active'
          AND c.source_event_ticket_id IS NULL
          AND coalesce(c.link_url,'') NOT LIKE '%%source=event-ticket-calendar%%'
          AND coalesce(c.audience_type,'all')='all'
          AND c.starts_on<=v_date AND coalesce(c.ends_on,c.starts_on)>=v_date
          AND (coalesce(cardinality(c.allowed_tier_keys),0)=0
               OR coalesce(
                 array_position(array['general','silver','gold','platinum'],v_tier.tier_key)
                  >= (SELECT min(array_position(array['general','silver','gold','platinum'],tier_key))
                      FROM unnest(c.allowed_tier_keys) tier_key
                      WHERE tier_key=any(array['general','silver','gold','platinum'])),
                 false))
          AND %1$I.booking_meets_activity_usage(
            new.booking_id,new.member_id,
            c.required_service_ids,c.required_service_match_mode,c.required_service_groups,
            c.min_booking_amount_mode,c.min_booking_amount,c.min_booking_service_ids,
            c.min_booking_party_size,c.max_booking_party_size);
        IF v_activities IS NULL THEN RETURN new; END IF;

        v_bonus_minutes:=round(new.service_minutes::numeric*v_tier.activity_bonus_percent/100)::integer;
        IF v_bonus_minutes>0 THEN
          INSERT INTO %1$I.service_time_entries(entry_id,member_id,minutes,note,created_by,request_id)
          VALUES(%1$I.new_public_id('SE'),new.member_id,v_bonus_minutes,
            '會員活動階級服務時數加成 '||v_tier.activity_bonus_percent::text||'%%',
            new.completed_by,'booking-tier-activity:'||new.booking_id::text)
          ON CONFLICT (request_id,member_id)
            WHERE request_id IS NOT NULL AND request_id<>'' DO NOTHING;
          GET DIAGNOSTICS v_count=ROW_COUNT;
          IF v_count<>1 THEN RAISE EXCEPTION 'BOOKING_TIER_BONUS_CONFLICT'; END IF;
        END IF;
        IF v_tier.activity_bonus_points>0 THEN
          FOR v_card IN
            SELECT DISTINCT r.point_card_id,pc.title
            FROM %1$I.booking_participants bp
            JOIN %1$I.booking_participant_items bpi ON bpi.participant_id=bp.id
            LEFT JOIN %1$I.booking_items bi ON bi.booking_id=bp.booking_id AND bi.service_id=bpi.service_id
            LEFT JOIN %1$I.booking_services bs ON bs.id=bpi.service_id
            JOIN %1$I.booking_service_types bst ON lower(btrim(bst.name))=
              lower(btrim(coalesce(nullif(bi.service_type,''),bs.service_type,'')))
            JOIN %1$I.booking_service_type_rewards r ON r.service_type_id=bst.id
            JOIN %1$I.point_cards pc ON pc.id=r.point_card_id
            WHERE bp.booking_id=new.booking_id
              AND bp.technician_id=(SELECT primary_technician_id FROM %1$I.booking_settings WHERE id=1)
              AND bpi.service_id<>'00000000-0000-4000-8000-000000000010'::uuid
              AND coalesce(bi.counts_toward_membership,bs.counts_toward_membership,true)
              AND pc.status='active'
              AND (pc.expiry_mode='unlimited' OR pc.expires_on>=v_date)
            ORDER BY r.point_card_id,pc.title
          LOOP
            INSERT INTO %1$I.point_entries(
              entry_id,member_id,point_card_id,amount,note,created_by,
              request_id,entry_type,reference_type,reference_id
            ) VALUES(
              %1$I.new_public_id('PE'),new.member_id,v_card.point_card_id,
              v_tier.activity_bonus_points,'會員活動階級加贈點數',
              new.completed_by,'booking-tier-activity:'||new.booking_id::text,
              'grant','tier_activity_bonus',new.booking_id::text
            ) ON CONFLICT (request_id,member_id,point_card_id)
              WHERE request_id IS NOT NULL AND request_id<>'' DO NOTHING;
            GET DIAGNOSTICS v_count=ROW_COUNT;
            IF v_count<>1 THEN RAISE EXCEPTION 'BOOKING_TIER_BONUS_CONFLICT'; END IF;
            INSERT INTO %1$I.point_balances(member_id,point_card_id,stamps,updated_at)
            VALUES(new.member_id,v_card.point_card_id,v_tier.activity_bonus_points,now())
            ON CONFLICT(member_id,point_card_id) DO UPDATE SET
              stamps=%1$I.point_balances.stamps+excluded.stamps,updated_at=now();
            PERFORM %1$I.issue_eligible_point_tickets(new.member_id,v_card.point_card_id);
            v_points:=v_points+v_tier.activity_bonus_points;
          END LOOP;
        END IF;
        UPDATE %1$I.booking_completion_settlements
        SET tier_bonus_details=jsonb_build_object(
          'tierKey',v_tier.tier_key,
          'bonusPercent',v_tier.activity_bonus_percent,
          'bonusMinutes',v_bonus_minutes,
          'bonusPoints',v_points,
          'activities',v_activities)
        WHERE booking_id=new.booking_id;
        RETURN new;
      END
      $body$;
    $fn$,scope_name);
    EXECUTE format('DROP TRIGGER IF EXISTS booking_tier_activity_bonus_after_settlement ON %I.booking_completion_settlements',scope_name);
    EXECUTE format('CREATE TRIGGER booking_tier_activity_bonus_after_settlement AFTER INSERT ON %I.booking_completion_settlements FOR EACH ROW EXECUTE FUNCTION %I.award_booking_tier_activity_bonus()',scope_name,scope_name);

    -- AC-009: a saved tier horizon may not be shorter than merchant lead time,
    -- even when an admin changes booking settings after the tier was configured.
    -- Serialize both kinds of writes per merchant to avoid write-skew races.
    EXECUTE format($fn$
      CREATE OR REPLACE FUNCTION %1$I.guard_tier_booking_window()
      RETURNS trigger LANGUAGE plpgsql SET search_path TO ''
      AS $body$
      DECLARE minimum_days integer;
      BEGIN
        PERFORM pg_catalog.pg_advisory_xact_lock(1729434,pg_catalog.hashtext(TG_TABLE_SCHEMA));
        IF TG_TABLE_NAME='membership_tier_settings' THEN
          SELECT coalesce(min_advance_days,0) INTO minimum_days
          FROM %1$I.booking_settings WHERE id=1;
          IF new.max_online_booking_days IS NOT NULL
             AND new.max_online_booking_days < coalesce(minimum_days,0) THEN
            RAISE EXCEPTION 'INVALID_ADVANCE_WINDOW';
          END IF;
        ELSIF TG_TABLE_NAME='booking_settings' THEN
          IF EXISTS(
            SELECT 1 FROM %1$I.membership_tier_settings
            WHERE max_online_booking_days IS NOT NULL
              AND max_online_booking_days < coalesce(new.min_advance_days,0)
          ) THEN
            RAISE EXCEPTION 'INVALID_ADVANCE_WINDOW';
          END IF;
        END IF;
        RETURN new;
      END
      $body$;
    $fn$,scope_name);
    EXECUTE format('DROP TRIGGER IF EXISTS tier_window_tier_guard ON %I.membership_tier_settings',scope_name);
    EXECUTE format('CREATE TRIGGER tier_window_tier_guard BEFORE INSERT OR UPDATE OF max_online_booking_days ON %I.membership_tier_settings FOR EACH ROW EXECUTE FUNCTION %I.guard_tier_booking_window()',scope_name,scope_name);
    EXECUTE format('DROP TRIGGER IF EXISTS tier_window_booking_guard ON %I.booking_settings',scope_name);
    EXECUTE format('CREATE TRIGGER tier_window_booking_guard BEFORE UPDATE OF min_advance_days ON %I.booking_settings FOR EACH ROW EXECUTE FUNCTION %I.guard_tier_booking_window()',scope_name,scope_name);

    -- AC-010: all member ticket-selection entry points, including the existing
    -- point-card/event-ticket "bind to booking" actions, reach this DB guard.
    -- Include redeemed/applied selections. Lock the booking to serialize writers.
    EXECUTE format($fn$
      CREATE OR REPLACE FUNCTION %1$I.enforce_tier_ticket_selection_limit()
      RETURNS trigger LANGUAGE plpgsql SET search_path TO ''
      AS $body$
      DECLARE tier_limit integer; active_count integer;
      BEGIN
        IF new.benefit_kind NOT IN ('points','event')
           OR new.status NOT IN ('pending','redeemed','applied') THEN
          RETURN new;
        END IF;
        -- An existing entitlement may be redeemed after the merchant lowers a
        -- tier cap. Never invalidate a previously committed booking benefit.
        IF TG_OP='UPDATE'
           AND old.status IN ('pending','redeemed','applied')
           AND old.booking_id IS NOT DISTINCT FROM new.booking_id
           AND old.member_id IS NOT DISTINCT FROM new.member_id
           AND old.benefit_kind IS NOT DISTINCT FROM new.benefit_kind
           AND old.benefit_ref IS NOT DISTINCT FROM new.benefit_ref THEN
          RETURN new;
        END IF;
        PERFORM 1 FROM %1$I.bookings b
        WHERE b.id=new.booking_id AND b.member_id=new.member_id FOR UPDATE;
        IF NOT FOUND THEN RAISE EXCEPTION 'BOOKING_NOT_OWNED'; END IF;
        SELECT t.usable_tickets_per_booking INTO tier_limit
        FROM %1$I.membership_tier_settings t
        WHERE t.required_service_minutes<=(
          SELECT coalesce(sum(e.minutes),0) FROM %1$I.service_time_entries e
          WHERE e.member_id=new.member_id
        )
        ORDER BY t.required_service_minutes DESC LIMIT 1;
        IF coalesce(tier_limit,0)=0 THEN RETURN new; END IF;
        SELECT count(*) INTO active_count
        FROM %1$I.booking_benefit_selections s
        WHERE s.booking_id=new.booking_id
          AND s.benefit_kind IN ('points','event')
          AND s.status IN ('pending','redeemed','applied')
          AND s.id<>new.id;
        IF active_count>=tier_limit THEN
          RAISE EXCEPTION 'TIER_TICKET_SELECTION_LIMIT_EXCEEDED';
        END IF;
        RETURN new;
      END
      $body$;
    $fn$,scope_name);
    EXECUTE format('DROP TRIGGER IF EXISTS tier_ticket_selection_limit_guard ON %I.booking_benefit_selections',scope_name);
    EXECUTE format('CREATE TRIGGER tier_ticket_selection_limit_guard BEFORE INSERT OR UPDATE OF booking_id,member_id,benefit_kind,benefit_ref,status ON %I.booking_benefit_selections FOR EACH ROW EXECUTE FUNCTION %I.enforce_tier_ticket_selection_limit()',scope_name,scope_name);
    EXECUTE format('REVOKE ALL ON FUNCTION %I.guard_tier_booking_window(),%I.enforce_tier_ticket_selection_limit() FROM PUBLIC, anon, authenticated',scope_name,scope_name);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %I.guard_tier_booking_window(),%I.enforce_tier_ticket_selection_limit() TO service_role',scope_name,scope_name);

    -- Some previously provisioned merchants have service/ticket selection RPCs
    -- that reference their own tenant-local tier_allows, but the original public
    -- helper was not provisioned. Install the same pure immutable calculation,
    -- without reading another merchant's data or altering old ticket rules.
    EXECUTE format($fn$
      CREATE OR REPLACE FUNCTION %1$I.tier_allows(p_current text,p_allowed text[])
      RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path TO ''
      AS $body$
        SELECT coalesce(
          array_position(array['general','silver','gold','platinum'],p_current)
            >= (
              SELECT min(array_position(array['general','silver','gold','platinum'],t))
              FROM unnest(p_allowed) t
              WHERE t=any(array['general','silver','gold','platinum'])
            ),
          false
        )
      $body$;
    $fn$,scope_name);
    EXECUTE format('REVOKE ALL ON FUNCTION %I.tier_allows(text,text[]) FROM PUBLIC, anon, authenticated',scope_name);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %I.tier_allows(text,text[]) TO service_role',scope_name);

  END LOOP;
END
$migration$;

-- A provisioned merchant clones the versioned blueprint, not the existing public tables.
-- Update that blueprint in the same migration so new merchants receive the same contract.
DO $tier_blueprint$
DECLARE
  snapshot_value jsonb;
  table_rows jsonb;
  function_rows jsonb;
  trigger_rows jsonb;
  new_columns jsonb;
  new_constraints jsonb;
  new_functions jsonb;
  new_trigger jsonb;
  new_triggers jsonb;
  required_trigger_names text[] := ARRAY['booking_tier_activity_bonus_after_settlement','tier_ticket_selection_limit_guard','tier_window_tier_guard','tier_window_booking_guard'];
  function_names text[] := ARRAY[
    'save_tier_settings_with_privileges',
    'member_booking_tier_privileges',
    'enforce_booking_advance_window',
    'award_booking_tier_activity_bonus',
    'guard_tier_booking_window',
    'enforce_tier_ticket_selection_limit',
    'tier_allows'
  ];
BEGIN
  SELECT snapshot INTO STRICT snapshot_value
  FROM platform_private.business_templates
  WHERE version='business-v1-20261019'
  FOR UPDATE;

  SELECT jsonb_agg(
    CASE WHEN t->>'name' IN ('membership_tier_settings','booking_completion_settlements')
    THEN jsonb_set(t,'{columns}',t->'columns'||coalesce((
      SELECT jsonb_agg(new_col ORDER BY col_order)
      FROM (
        SELECT jsonb_build_object(
          'name',a.attname,'type',format_type(a.atttypid,a.atttypmod),
          'default',pg_get_expr(d.adbin,d.adrelid),
          'notNull',a.attnotnull,'identity','','generated',''
        ) AS new_col,a.attnum AS col_order
        FROM pg_attribute a
        JOIN pg_class r ON r.oid=a.attrelid
        JOIN pg_namespace n ON n.oid=r.relnamespace
        LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
        WHERE n.nspname='public' AND r.relname=t->>'name'
          AND (
            t->>'name'='membership_tier_settings' AND a.attname=ANY(ARRAY[
              'usable_tickets_per_booking','max_online_booking_days','activity_bonus_percent','activity_bonus_points'
            ])
            OR t->>'name'='booking_completion_settlements' AND a.attname='tier_bonus_details'
          )
          AND NOT EXISTS (
            SELECT 1 FROM jsonb_array_elements(t->'columns') prior
            WHERE prior->>'name'=a.attname
          )
      ) additions
    ),'[]'::jsonb))
    ELSE t END ORDER BY ord
  ) INTO table_rows
  FROM jsonb_array_elements(snapshot_value->'tables') WITH ORDINALITY AS entries(t,ord);
  snapshot_value:=jsonb_set(snapshot_value,'{tables}',table_rows);

  -- Inline column CHECK constraints are separate pg_constraint records.
  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'table',r.relname,'name',c.conname,'type',c.contype,
    'definition',pg_get_constraintdef(c.oid)
  ) ORDER BY c.conname),'[]'::jsonb)
  INTO new_constraints
  FROM pg_constraint c JOIN pg_class r ON r.oid=c.conrelid
  JOIN pg_namespace n ON n.oid=r.relnamespace
  WHERE n.nspname='public' AND r.relname='membership_tier_settings'
    AND c.contype='c' AND (
      c.conname LIKE '%usable_tickets_per_booking_check'
      OR c.conname LIKE '%max_online_booking_days_check'
      OR c.conname LIKE '%activity_bonus_percent_check'
      OR c.conname LIKE '%activity_bonus_points_check'
    );
  IF jsonb_array_length(new_constraints)<>4 THEN
    RAISE EXCEPTION 'TIER_PRIVILEGE_TEMPLATE_CHECKS_MISSING';
  END IF;
  snapshot_value:=jsonb_set(snapshot_value,'{constraints}',coalesce((
    SELECT jsonb_agg(c ORDER BY ord)
    FROM jsonb_array_elements(snapshot_value->'constraints') WITH ORDINALITY AS entries(c,ord)
    WHERE NOT EXISTS(
      SELECT 1 FROM jsonb_array_elements(new_constraints) x WHERE x->>'name'=c->>'name'
    )
  ),'[]'::jsonb)||new_constraints);

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'name',p.proname,'definition',pg_get_functiondef(p.oid),
    'identityArgs',pg_get_function_identity_arguments(p.oid)
  ) ORDER BY array_position(function_names,p.proname)),'[]'::jsonb)
  INTO new_functions
  FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
  WHERE n.nspname='public' AND p.prokind='f' AND p.proname=ANY(function_names);
  IF jsonb_array_length(new_functions)<>7 THEN
    RAISE EXCEPTION 'TIER_PRIVILEGE_TEMPLATE_FUNCTIONS_MISSING';
  END IF;
  snapshot_value:=jsonb_set(snapshot_value,'{functions}',coalesce((
    SELECT jsonb_agg(f ORDER BY ord)
    FROM jsonb_array_elements(snapshot_value->'functions') WITH ORDINALITY AS entries(f,ord)
    WHERE f->>'name'<>ALL(function_names)
  ),'[]'::jsonb)||new_functions);

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'table',r.relname,'name',t.tgname,'definition',pg_get_triggerdef(t.oid)
  ) ORDER BY array_position(required_trigger_names,t.tgname)),'[]'::jsonb)
  INTO new_triggers
  FROM pg_trigger t JOIN pg_class r ON r.oid=t.tgrelid
  JOIN pg_namespace n ON n.oid=r.relnamespace
  WHERE n.nspname='public' AND t.tgname=ANY(required_trigger_names);
  IF jsonb_array_length(new_triggers)<>4 THEN
    RAISE EXCEPTION 'TIER_PRIVILEGE_TEMPLATE_TRIGGERS_MISSING';
  END IF;
  snapshot_value:=jsonb_set(snapshot_value,'{triggers}',coalesce((
    SELECT jsonb_agg(t ORDER BY ord)
    FROM jsonb_array_elements(snapshot_value->'triggers') WITH ORDINALITY AS entries(t,ord)
    WHERE t->>'name'<>ALL(required_trigger_names)
  ),'[]'::jsonb)||new_triggers);

  UPDATE platform_private.business_templates
  SET snapshot=snapshot_value WHERE version='business-v1-20261019';
END
$tier_blueprint$;
NOTIFY pgrst, 'reload schema';

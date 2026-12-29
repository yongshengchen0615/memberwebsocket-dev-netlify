-- Merchant-level tier switch: keep stored privileges, but do not apply them when disabled.
CREATE OR REPLACE FUNCTION platform_private.install_tenant_tier_privilege_toggle(p_schema text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $outer$
BEGIN
 IF p_schema IS NULL OR p_schema !~ '^business_[a-f0-9]{32}$'
   OR NOT EXISTS(SELECT 1 FROM platform_private.tenants WHERE runtime_schema=p_schema)
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_BUSINESS_SCHEMA'; END IF;

 EXECUTE format($ddl$
  CREATE OR REPLACE FUNCTION %1$I.member_tiers_enabled()
  RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $fn$
    SELECT coalesce((SELECT (entitlements->>'membershipTierEnabled')::boolean
     FROM platform_private.tenants WHERE runtime_schema=%2$L),true)
  $fn$;
 $ddl$,p_schema,p_schema);
 EXECUTE format('REVOKE ALL ON FUNCTION %I.member_tiers_enabled() FROM PUBLIC,anon,authenticated',p_schema);
 EXECUTE format('GRANT EXECUTE ON FUNCTION %I.member_tiers_enabled() TO service_role',p_schema);

 -- SQL procedures processing booking bundles already call this RPC.
 EXECUTE format($ddl$
  CREATE OR REPLACE FUNCTION %1$I.member_booking_tier_privileges(p_member_id uuid)
  RETURNS jsonb LANGUAGE sql STABLE SET search_path='' AS $fn$
    SELECT CASE WHEN NOT %1$I.member_tiers_enabled() THEN '{}'::jsonb
    ELSE coalesce((SELECT jsonb_build_object(
       'tierKey',t.tier_key,
       'usableTicketsPerBooking',coalesce(t.usable_tickets_per_booking,0),
       'maxOnlineBookingDays',coalesce(t.max_online_booking_days,0),
       'minOnlineBookingDays',t.min_online_booking_days)
      FROM %1$I.membership_tier_settings t
      WHERE t.required_service_minutes<=(SELECT coalesce(sum(e.minutes),0)
        FROM %1$I.service_time_entries e WHERE e.member_id=p_member_id)
      ORDER BY t.required_service_minutes DESC LIMIT 1),'{}'::jsonb) END
  $fn$;
 $ddl$,p_schema);
 EXECUTE format('REVOKE ALL ON FUNCTION %I.member_booking_tier_privileges(uuid) FROM PUBLIC,anon,authenticated',p_schema);
 EXECUTE format('GRANT EXECUTE ON FUNCTION %I.member_booking_tier_privileges(uuid) TO service_role',p_schema);

 -- The database enforces merchant date limits even when it ignores old tier windows.
 EXECUTE format($ddl$
  CREATE OR REPLACE FUNCTION %1$I.enforce_booking_advance_window()
  RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $fn$
  DECLARE v_settings %1$I.booking_settings%%rowtype;
    v_today date; v_tier_days integer; v_tier_min_days integer; v_min_days integer; v_max_days integer;
  BEGIN
    IF new.receipt_submission_id IS NOT NULL AND EXISTS(
      SELECT 1 FROM %1$I.booking_receipts r WHERE r.receipt_id=new.receipt_submission_id
       AND r.member_id=new.member_id AND r.submission_mode='accessible'
       AND r.status IN('awaiting_review','bound')
    ) THEN RETURN new; END IF;
    IF tg_op='UPDATE' AND new.booking_date IS NOT DISTINCT FROM old.booking_date
    THEN RETURN new; END IF;
    SELECT * INTO v_settings FROM %1$I.booking_settings WHERE id=1;
    IF NOT FOUND THEN RAISE EXCEPTION 'BOOKING_SETTINGS_MISSING'; END IF;
    v_today:=%1$I.booking_business_date(
      clock_timestamp() AT TIME ZONE 'Asia/Taipei',
      v_settings.work_start_time,v_settings.work_end_time);
    IF %1$I.member_tiers_enabled() AND new.member_id IS NOT NULL
       AND coalesce(new.request_id,'') LIKE 'BOOK-%%' THEN
      SELECT t.max_online_booking_days,t.min_online_booking_days
        INTO v_tier_days,v_tier_min_days
      FROM %1$I.membership_tier_settings t
      WHERE t.required_service_minutes<=(SELECT coalesce(sum(e.minutes),0)
        FROM %1$I.service_time_entries e WHERE e.member_id=new.member_id)
      ORDER BY t.required_service_minutes DESC LIMIT 1;
    END IF;
    v_min_days:=coalesce(v_tier_min_days,v_settings.min_advance_days,0);
    IF new.booking_date < v_today+v_min_days THEN RAISE EXCEPTION 'BOOKING_TOO_EARLY'; END IF;
    v_max_days:=coalesce(v_tier_days,v_settings.max_advance_days,0);
    IF v_max_days>0 AND new.booking_date>v_today+v_max_days
    THEN RAISE EXCEPTION 'BOOKING_TOO_FAR'; END IF;
    RETURN new;
  END $fn$;
 $ddl$,p_schema);

 -- Existing trigger functions preserve the old reward/idempotency logic exactly.
 -- A merchant with tiers off never executes their tier-only bonus/selection guards.
 IF to_regclass(format('%I.booking_completion_settlements',p_schema)) IS NOT NULL
  AND to_regprocedure(format('%I.award_booking_tier_activity_bonus()',p_schema)) IS NOT NULL THEN
  EXECUTE format('DROP TRIGGER IF EXISTS booking_tier_activity_bonus_after_settlement ON %I.booking_completion_settlements',p_schema);
  EXECUTE format($ddl$
    CREATE TRIGGER booking_tier_activity_bonus_after_settlement
    AFTER INSERT ON %1$I.booking_completion_settlements
    FOR EACH ROW WHEN (%1$I.member_tiers_enabled())
    EXECUTE FUNCTION %1$I.award_booking_tier_activity_bonus()
  $ddl$,p_schema);
 END IF;
 IF to_regclass(format('%I.booking_benefit_selections',p_schema)) IS NOT NULL
  AND to_regprocedure(format('%I.enforce_tier_ticket_selection_limit()',p_schema)) IS NOT NULL THEN
  EXECUTE format('DROP TRIGGER IF EXISTS tier_ticket_selection_limit_guard ON %I.booking_benefit_selections',p_schema);
  EXECUTE format($ddl$
    CREATE TRIGGER tier_ticket_selection_limit_guard
    BEFORE INSERT OR UPDATE OF booking_id,member_id,benefit_kind,benefit_ref,status
    ON %1$I.booking_benefit_selections FOR EACH ROW
    WHEN (%1$I.member_tiers_enabled())
    EXECUTE FUNCTION %1$I.enforce_tier_ticket_selection_limit()
  $ddl$,p_schema);
 END IF;
END $outer$;
REVOKE ALL ON FUNCTION platform_private.install_tenant_tier_privilege_toggle(text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION platform_private.install_tenant_tier_privilege_toggle(text) TO service_role;

DO $install$
DECLARE tenant record;
BEGIN
 FOR tenant IN SELECT runtime_schema FROM platform_private.tenants
  WHERE runtime_schema ~ '^business_[a-f0-9]{32}$'
 LOOP PERFORM platform_private.install_tenant_tier_privilege_toggle(tenant.runtime_schema); END LOOP;
END $install$;

-- Future merchants obtain the same override after the existing blueprint installers.
CREATE OR REPLACE FUNCTION public.platform_provision_business(p_tenant_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $fn$
DECLARE s text;
BEGIN
 PERFORM public.platform_provision_business_before_type_rename(p_tenant_id);
 SELECT runtime_schema INTO STRICT s FROM platform_private.tenants WHERE id=p_tenant_id;
 PERFORM platform_private.install_booking_type_rename_compat(s);
 PERFORM platform_private.install_booking_price_quote_precedence(s);
 PERFORM platform_private.install_tenant_entitlements(s);
 PERFORM platform_private.install_tenant_tier_toggle(s);
 PERFORM platform_private.install_tenant_tier_privilege_toggle(s);
END $fn$;

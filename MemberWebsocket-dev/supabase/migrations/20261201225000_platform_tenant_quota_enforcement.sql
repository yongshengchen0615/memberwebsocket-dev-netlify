-- Enforce merchant entitlements in the same PostgreSQL transactions that create
-- the merchant's records. Concurrent inserts serialize on a per-table tenant lock.
-- Historical data survives reductions and feature revocation.
CREATE OR REPLACE FUNCTION platform_private.tier_entitled(p_schema text,p_tier text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT coalesce((SELECT t.entitlements->'membershipTiers' ? p_tier
                    FROM platform_private.tenants t
                    WHERE t.runtime_schema=p_schema),false)
$$;
REVOKE ALL ON FUNCTION platform_private.tier_entitled(text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION platform_private.tier_entitled(text,text) TO service_role;

CREATE OR REPLACE FUNCTION platform_private.guard_tenant_entitlements()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
 limits jsonb; cap integer; active_now boolean; was_active boolean;
 occupied bigint; month_begin date; date_end date;
BEGIN
 -- No client-provided tenant id or entitlement is trusted.
 SELECT t.entitlements INTO limits FROM platform_private.tenants t
  WHERE t.runtime_schema=TG_TABLE_SCHEMA FOR SHARE;
 IF NOT FOUND OR NOT coalesce(platform_private.valid_entitlements(limits),false) THEN
  RAISE EXCEPTION 'PLATFORM_ENTITLEMENTS_UNAVAILABLE';
 END IF;

 IF TG_TABLE_NAME='ticket_templates' OR TG_TABLE_NAME='point_tickets' THEN
  IF NEW.ticket_type='lottery' AND (limits->>'pointLotteryEnabled')::boolean=false THEN
   IF TG_OP='INSERT' THEN
    RAISE EXCEPTION 'PLATFORM_LOTTERY_DISABLED';
   ELSIF TG_TABLE_NAME='ticket_templates' THEN
    -- Reject changing any draft to a new lottery template or activating an
    -- existing lottery template, but permit harmless edits to historic drafts.
    IF NEW.ticket_type IS DISTINCT FROM OLD.ticket_type OR
      (NEW.status='active' AND OLD.status IS DISTINCT FROM 'active')
    THEN RAISE EXCEPTION 'PLATFORM_LOTTERY_DISABLED'; END IF;
   END IF;
  END IF;
  RETURN NEW;
 END IF;

 IF TG_TABLE_NAME='point_cards' THEN
  active_now:=NEW.status='active';
  was_active:=CASE WHEN TG_OP='INSERT' THEN false ELSE OLD.status='active' END;
  cap:=(limits->>'pointCardLimit')::integer;
 ELSIF TG_TABLE_NAME='event_tickets' THEN
  active_now:=NEW.status='active' AND NEW.deleted_at IS NULL;
  was_active:=CASE WHEN TG_OP='INSERT' THEN false
        ELSE OLD.status='active' AND OLD.deleted_at IS NULL END;
  cap:=(limits->>'eventTicketLimit')::integer;
 ELSIF TG_TABLE_NAME='booking_technicians' THEN
  active_now:=NEW.is_active IS TRUE;
  was_active:=CASE WHEN TG_OP='INSERT' THEN false ELSE OLD.is_active IS TRUE END;
  cap:=(limits->>'technicianLimit')::integer;
 ELSIF TG_TABLE_NAME='calendar_items' THEN
  active_now:=NEW.status='active' AND NEW.item_type='event'
    AND NEW.source_event_ticket_id IS NULL;
  was_active:=CASE WHEN TG_OP='INSERT' THEN false ELSE OLD.status='active'
    AND OLD.item_type='event' AND OLD.source_event_ticket_id IS NULL END;
  cap:=(limits->>'monthlyActivityLimit')::integer;
 ELSE
  RAISE EXCEPTION 'PLATFORM_ENTITLEMENTS_TABLE_UNSUPPORTED';
 END IF;
 IF NOT active_now OR cap IS NULL THEN RETURN NEW; END IF;

 IF TG_TABLE_NAME<>'calendar_items' AND was_active THEN RETURN NEW; END IF;
 IF TG_TABLE_NAME='calendar_items' AND TG_OP='UPDATE' THEN
  -- Dynamic trigger records do not expose starts_on on other tables.
  IF was_active AND NEW.starts_on IS NOT DISTINCT FROM OLD.starts_on
     AND NEW.ends_on IS NOT DISTINCT FROM OLD.ends_on THEN RETURN NEW; END IF;
 END IF;

 -- Same tenant and same table: a concurrent writer must re-count after commit.
 PERFORM pg_advisory_xact_lock(hashtextextended(
   'platform:entitlements:'||TG_TABLE_SCHEMA||':'||TG_TABLE_NAME,0));

 IF TG_TABLE_NAME='point_cards' THEN
  EXECUTE format('SELECT count(*) FROM %I.point_cards WHERE status=''active'' AND id IS DISTINCT FROM $1',TG_TABLE_SCHEMA)
   INTO occupied USING NEW.id;
 ELSIF TG_TABLE_NAME='event_tickets' THEN
  EXECUTE format('SELECT count(*) FROM %I.event_tickets WHERE status=''active'' AND deleted_at IS NULL AND id IS DISTINCT FROM $1',TG_TABLE_SCHEMA)
   INTO occupied USING NEW.id;
 ELSIF TG_TABLE_NAME='booking_technicians' THEN
  EXECUTE format('SELECT count(*) FROM %I.booking_technicians WHERE is_active=true AND id IS DISTINCT FROM $1',TG_TABLE_SCHEMA)
   INTO occupied USING NEW.id;
 ELSE
  date_end:=coalesce(NEW.ends_on,NEW.starts_on);
  IF NEW.starts_on IS NULL OR date_end<NEW.starts_on THEN
   RAISE EXCEPTION 'PLATFORM_INVALID_ACTIVITY_DATES';
  END IF;
  -- Each calendar month touched by the activity consumes one slot, including
  -- cross-month activities. Fixed-ticket calendar rows are not counted.
  FOR month_begin IN
   SELECT generate_series(date_trunc('month',NEW.starts_on)::date,
                          date_trunc('month',date_end)::date,
                          interval '1 month')::date
  LOOP
   EXECUTE format('SELECT count(*) FROM %I.calendar_items WHERE status=''active'' AND item_type=''event'' AND source_event_ticket_id IS NULL AND starts_on <= ($1 + interval ''1 month - 1 day'')::date AND coalesce(ends_on,starts_on)>=$1 AND id IS DISTINCT FROM $2',TG_TABLE_SCHEMA)
      INTO occupied USING month_begin,NEW.id;
   IF occupied>=cap THEN RAISE EXCEPTION 'PLATFORM_QUOTA_EXCEEDED'; END IF;
  END LOOP;
  RETURN NEW;
 END IF;
 IF occupied>=cap THEN RAISE EXCEPTION 'PLATFORM_QUOTA_EXCEEDED'; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION platform_private.guard_tenant_entitlements() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION platform_private.guard_tenant_entitlements() TO service_role;

CREATE OR REPLACE FUNCTION platform_private.install_tenant_entitlements(p_schema text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE item text;
BEGIN
 IF p_schema IS NULL OR p_schema !~ '^business_[a-f0-9]{32}$'
   OR NOT EXISTS(SELECT 1 FROM platform_private.tenants WHERE runtime_schema=p_schema)
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_BUSINESS_SCHEMA'; END IF;
 FOREACH item IN ARRAY ARRAY['point_cards','event_tickets','calendar_items',
                            'booking_technicians','ticket_templates','point_tickets']
 LOOP
  IF to_regclass(format('%I.%I',p_schema,item)) IS NULL THEN
   RAISE EXCEPTION 'PLATFORM_MISSING_QUOTA_TABLE';
  END IF;
  EXECUTE format('DROP TRIGGER IF EXISTS merchant_entitlements_guard ON %I.%I',p_schema,item);
  EXECUTE format('CREATE TRIGGER merchant_entitlements_guard BEFORE INSERT OR UPDATE ON %I.%I FOR EACH ROW EXECUTE FUNCTION platform_private.guard_tenant_entitlements()',p_schema,item);
 END LOOP;

 -- Keep all historical tier settings. Only allowed tiers participate in the
 -- canonical membership tier calculation, including automated benefit issuers.
 EXECUTE format($DDL$
  CREATE OR REPLACE FUNCTION %1$I.current_tier_key(p_member_id uuid)
  RETURNS text LANGUAGE sql STABLE SET search_path TO '' AS $FN$
   WITH total AS (
    SELECT coalesce(sum(minutes),0)::integer AS minutes
    FROM %1$I.service_time_entries WHERE member_id=p_member_id
   )
   SELECT s.tier_key FROM %1$I.membership_tier_settings s,total
    WHERE s.required_service_minutes<=total.minutes
      AND platform_private.tier_entitled(%2$L,s.tier_key)
    ORDER BY s.required_service_minutes DESC LIMIT 1
  $FN$
 $DDL$,p_schema,p_schema);
END $$;
REVOKE ALL ON FUNCTION platform_private.install_tenant_entitlements(text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION platform_private.install_tenant_entitlements(text) TO service_role;

DO $$
DECLARE item record;
BEGIN
 FOR item IN SELECT runtime_schema FROM platform_private.tenants
   WHERE runtime_schema ~ '^business_[a-f0-9]{32}$'
 LOOP
  PERFORM platform_private.install_tenant_entitlements(item.runtime_schema);
 END LOOP;
END $$;

-- Called for every newly provisioned tenant after its complete schema exists.
CREATE OR REPLACE FUNCTION public.platform_provision_business(p_tenant_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $FN$
DECLARE s text;
BEGIN
 PERFORM public.platform_provision_business_before_type_rename(p_tenant_id);
 SELECT runtime_schema INTO STRICT s FROM platform_private.tenants WHERE id=p_tenant_id;
 PERFORM platform_private.install_booking_type_rename_compat(s);
 PERFORM platform_private.install_booking_price_quote_precedence(s);
 PERFORM platform_private.install_tenant_entitlements(s);
END $FN$;


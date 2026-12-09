-- Add independent tier ceilings. Existing aggregated settings, bookings and tickets
-- are not rewritten. A null ceiling inherits the merchant-wide category rule.

CREATE FUNCTION platform_private.install_tier_category_limit_settings(p_schema text)
RETURNS void LANGUAGE plpgsql SET search_path='' AS $install$
DECLARE v_source text; v_anchor text; v_replacement text;
BEGIN
 IF p_schema IS NULL OR (p_schema <> 'public' AND
    (p_schema !~ '^business_[a-f0-9]{32}$'
     OR NOT EXISTS (SELECT 1 FROM platform_private.tenants WHERE runtime_schema=p_schema)))
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_BUSINESS_SCHEMA'; END IF;
 EXECUTE format($ddl$
  ALTER TABLE %1$I.membership_tier_settings
    ADD COLUMN IF NOT EXISTS point_tickets_per_use integer CHECK (point_tickets_per_use BETWEEN 1 AND 50),
    ADD COLUMN IF NOT EXISTS event_tickets_per_day integer CHECK (event_tickets_per_day BETWEEN 1 AND 50)
 $ddl$,p_schema);
    EXECUTE format($fn$
      CREATE OR REPLACE FUNCTION %1$I.save_tier_settings_with_privileges(
        p_actor_line_user_id text, p_settings jsonb
      ) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
      AS $body$
      DECLARE item jsonb;
        ticket_limit integer; booking_days integer; field text;
        bonus_percent integer; bonus_points integer;
      BEGIN
        IF jsonb_typeof(p_settings) <> 'array' OR jsonb_array_length(p_settings) <> 4 THEN
          RAISE EXCEPTION 'INVALID_TIER_SETTINGS';
        END IF;
        FOR item IN SELECT value FROM jsonb_array_elements(p_settings) LOOP
          FOREACH field IN ARRAY ARRAY['pointTicketsPerUse','eventTicketsPerDay'] LOOP
            IF item ? field AND item->field <> 'null'::jsonb THEN
              IF jsonb_typeof(item->field) IS DISTINCT FROM 'number'
                 OR coalesce(item->>field,'') !~ '^(0|[1-9][0-9]?)$' THEN
                RAISE EXCEPTION 'INVALID_TIER_PRIVILEGES';
              END IF;
              IF (item->>field)::int > 50 THEN RAISE EXCEPTION 'INVALID_TIER_PRIVILEGES'; END IF;
            END IF;
          END LOOP;
          IF item ? 'minOnlineBookingDays' AND item->'minOnlineBookingDays' <> 'null'::jsonb THEN
            IF jsonb_typeof(item->'minOnlineBookingDays') <> 'number'
               OR coalesce(item->>'minOnlineBookingDays','') !~ '^(0|[1-9][0-9]{0,2})$' THEN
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
          SET point_tickets_per_use = CASE WHEN item ? 'pointTicketsPerUse'
                THEN nullif((item->>'pointTicketsPerUse')::integer,0) ELSE point_tickets_per_use END,
              event_tickets_per_day = CASE WHEN item ? 'eventTicketsPerDay'
                THEN nullif((item->>'eventTicketsPerDay')::integer,0) ELSE event_tickets_per_day END,
              max_online_booking_days = nullif((item->>'maxOnlineBookingDays')::integer,0),
              min_online_booking_days = CASE WHEN item ? 'minOnlineBookingDays' THEN (item->>'minOnlineBookingDays')::integer ELSE min_online_booking_days END,
              activity_bonus_percent = coalesce((item->>'activityBonusPercent')::integer,0),
              activity_bonus_points = coalesce((item->>'activityBonusPoints')::integer,0),
              show_monthly_privileges = CASE WHEN item ? 'showMonthlyPrivileges'
                THEN (item->>'showMonthlyPrivileges')::boolean ELSE show_monthly_privileges END
          WHERE tier_key = item->>'tierKey';
        END LOOP;
      END $body$;
    $fn$,p_schema);
 -- Derive the tier from the same trusted booking privileges RPC. A disabled
 -- tier feature returns {}, which deliberately leaves only merchant caps.
 EXECUTE format($ddl$
   CREATE OR REPLACE FUNCTION %1$I.member_ticket_category_caps(p_member_id uuid)
   RETURNS jsonb LANGUAGE sql STABLE SET search_path='' AS $caps$
     SELECT jsonb_build_object(
       'pointTicketsPerUse',coalesce(least(nullif(coalesce(
         (SELECT max_tickets_per_redemption FROM %1$I.point_card_settings WHERE id=1),1),0),
         t.point_tickets_per_use),0),
       'eventTicketsPerDay',coalesce(least(nullif(coalesce(
         (SELECT max_tickets_per_day FROM %1$I.event_ticket_settings WHERE id=1),1),0),
         t.event_tickets_per_day),0))
     FROM (SELECT %1$I.member_booking_tier_privileges(p_member_id)->>'tierKey' AS tier_key) effective
     LEFT JOIN %1$I.membership_tier_settings t USING(tier_key)
   $caps$
 $ddl$,p_schema);

 -- A claim reserved on this booking date and already used that day is one
 -- ticket, never two. Only active bookings with pending selections reserve
 -- an unspent claim. Use timestamp bounds so used_at remains indexable.
 EXECUTE format($ddl$
   CREATE OR REPLACE FUNCTION %1$I.booking_event_ticket_daily_usage(
     p_member_id uuid,p_booking_date date,p_exclude_booking_id uuid DEFAULT NULL
   ) RETURNS integer LANGUAGE sql STABLE SET search_path='' AS $usage$
     SELECT count(*)::integer
     FROM (
       SELECT c.claim_id
       FROM %1$I.event_ticket_claims c
       WHERE c.member_id=p_member_id AND c.status='used'
         AND c.used_at >= (p_booking_date::timestamp AT TIME ZONE 'Asia/Taipei')
         AND c.used_at < ((p_booking_date+1)::timestamp AT TIME ZONE 'Asia/Taipei')
       UNION
       SELECT s.benefit_ref
       FROM %1$I.booking_benefit_selections s
       JOIN %1$I.bookings b ON b.id=s.booking_id AND b.member_id=s.member_id
       WHERE s.member_id=p_member_id AND s.benefit_kind='event' AND s.status='pending'
         AND b.booking_date=p_booking_date AND b.status IN ('pending','confirmed')
         AND b.completed_at IS NULL
         AND b.id IS DISTINCT FROM p_exclude_booking_id
     ) claims
   $usage$
 $ddl$,p_schema);
 EXECUTE format('REVOKE ALL ON FUNCTION %1$I.member_ticket_category_caps(uuid),%1$I.booking_event_ticket_daily_usage(uuid,date,uuid) FROM PUBLIC,anon,authenticated',p_schema);
 EXECUTE format('GRANT EXECUTE ON FUNCTION %1$I.member_ticket_category_caps(uuid),%1$I.booking_event_ticket_daily_usage(uuid,date,uuid) TO service_role',p_schema);

 EXECUTE format($ddl$
   CREATE OR REPLACE FUNCTION %1$I.enforce_tier_ticket_selection_limit()
   RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $guard$
   DECLARE v_limit integer; v_count integer;
   BEGIN
     IF NEW.benefit_kind<>'points' OR NEW.status NOT IN ('pending','redeemed','applied')
        THEN RETURN NEW; END IF;
     IF TG_OP='UPDATE' AND OLD.status IN ('pending','redeemed','applied')
        AND OLD.booking_id IS NOT DISTINCT FROM NEW.booking_id
        AND OLD.member_id IS NOT DISTINCT FROM NEW.member_id
        AND OLD.benefit_kind IS NOT DISTINCT FROM NEW.benefit_kind
        AND OLD.benefit_ref IS NOT DISTINCT FROM NEW.benefit_ref THEN RETURN NEW; END IF;
     PERFORM 1 FROM %1$I.bookings b WHERE b.id=NEW.booking_id AND b.member_id=NEW.member_id FOR UPDATE;
     IF NOT FOUND THEN RAISE EXCEPTION 'BOOKING_NOT_OWNED'; END IF;
     v_limit:=(%1$I.member_ticket_category_caps(NEW.member_id)->>'pointTicketsPerUse')::integer;
     IF v_limit>0 THEN
       SELECT count(*) INTO v_count FROM %1$I.booking_benefit_selections s
       WHERE s.booking_id=NEW.booking_id AND s.member_id=NEW.member_id AND s.benefit_kind='points'
         AND s.status IN ('pending','redeemed','applied') AND s.id IS DISTINCT FROM NEW.id;
       IF v_count>=v_limit THEN RAISE EXCEPTION 'POINT_TICKET_SELECTION_LIMIT_EXCEEDED'; END IF;
     END IF;
     RETURN NEW;
   END $guard$
 $ddl$,p_schema);
 EXECUTE format('DROP TRIGGER IF EXISTS tier_ticket_selection_limit_guard ON %I.booking_benefit_selections',p_schema);
 EXECUTE format($ddl$
   CREATE TRIGGER tier_ticket_selection_limit_guard
     BEFORE INSERT OR UPDATE OF booking_id,member_id,benefit_kind,benefit_ref,status
     ON %1$I.booking_benefit_selections FOR EACH ROW
     EXECUTE FUNCTION %1$I.enforce_tier_ticket_selection_limit()
 $ddl$,p_schema);
 EXECUTE format('REVOKE ALL ON FUNCTION %I.enforce_tier_ticket_selection_limit() FROM PUBLIC,anon,authenticated',p_schema);
 EXECUTE format('GRANT EXECUTE ON FUNCTION %I.enforce_tier_ticket_selection_limit() TO service_role',p_schema);

 -- Record provenance only when an actual pending reservation is redeemed.
 -- A direct redemption inserts a redeemed row (or revives a cancelled one);
 -- neither may look like a prior reservation to the deferred claim guard.
 EXECUTE format('ALTER TABLE %I.booking_benefit_selections
   ADD COLUMN IF NOT EXISTS settled_event_reservation_date date,
   ADD COLUMN IF NOT EXISTS settled_event_reservation_xid xid8',p_schema);
 EXECUTE format($ddl$
   CREATE OR REPLACE FUNCTION %1$I.record_event_ticket_reservation_settlement()
   RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $record$
   BEGIN
     NEW.settled_event_reservation_date:=NULL;
     NEW.settled_event_reservation_xid:=NULL;
     IF TG_OP='UPDATE' AND NEW.benefit_kind='event' AND NEW.status IN ('redeemed','applied')
       AND (OLD.benefit_kind,OLD.booking_id,OLD.member_id,OLD.benefit_ref)
         IS NOT DISTINCT FROM (NEW.benefit_kind,NEW.booking_id,NEW.member_id,NEW.benefit_ref) THEN
       IF OLD.status='pending' THEN
         SELECT b.booking_date INTO NEW.settled_event_reservation_date FROM %1$I.bookings b
           WHERE b.id=NEW.booking_id AND b.member_id=NEW.member_id AND b.status IN ('pending','confirmed','completed');
         IF FOUND THEN NEW.settled_event_reservation_xid:=pg_current_xact_id(); END IF;
       ELSIF OLD.status IN ('redeemed','applied') THEN
         NEW.settled_event_reservation_date:=OLD.settled_event_reservation_date;
         NEW.settled_event_reservation_xid:=OLD.settled_event_reservation_xid;
       END IF;
     END IF;
     RETURN NEW;
   END $record$
 $ddl$,p_schema);
 EXECUTE format('REVOKE ALL ON FUNCTION %I.record_event_ticket_reservation_settlement() FROM PUBLIC,anon,authenticated',p_schema);
 EXECUTE format('GRANT EXECUTE ON FUNCTION %I.record_event_ticket_reservation_settlement() TO service_role',p_schema);
 EXECUTE format('DROP TRIGGER IF EXISTS event_ticket_reservation_settlement ON %I.booking_benefit_selections',p_schema);
 EXECUTE format($ddl$
   CREATE TRIGGER event_ticket_reservation_settlement BEFORE INSERT OR UPDATE ON %1$I.booking_benefit_selections
     FOR EACH ROW EXECUTE FUNCTION %1$I.record_event_ticket_reservation_settlement()
 $ddl$,p_schema);

 -- Day allowance is checked at transaction end. Reserve and redeem paths
 -- use different row-lock orders. A dedicated per-merchant/member advisory
 -- lock is acquired only after the normal booking and ticket writes, and no
 -- additional row locks are acquired from this deferred check. The same key
 -- covers rescheduling and actual redemption even when the dates differ.
 EXECUTE format($ddl$
   CREATE OR REPLACE FUNCTION %1$I.enforce_event_ticket_daily_allowance()
   RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $daily$
   DECLARE v_member uuid; v_date date; v_limit integer; v_claim text;
   BEGIN
     IF TG_TABLE_NAME='booking_benefit_selections' THEN
       SELECT s.member_id,b.booking_date INTO v_member,v_date
       FROM %1$I.booking_benefit_selections s JOIN %1$I.bookings b
         ON b.id=s.booking_id AND b.member_id=s.member_id
       WHERE s.id=NEW.id AND s.benefit_kind='event'
         AND ((s.status='pending' AND b.status IN ('pending','confirmed') AND b.completed_at IS NULL)
           OR (s.status IN ('redeemed','applied') AND s.settled_event_reservation_date=b.booking_date
             AND s.settled_event_reservation_xid=pg_current_xact_id()));
     ELSIF TG_TABLE_NAME='bookings' THEN
       SELECT b.member_id,b.booking_date INTO v_member,v_date FROM %1$I.bookings b
       WHERE b.id=NEW.id AND b.booking_date IS DISTINCT FROM OLD.booking_date
         AND b.status IN ('pending','confirmed') AND b.completed_at IS NULL
         AND EXISTS(SELECT 1 FROM %1$I.booking_benefit_selections s WHERE s.booking_id=b.id
           AND s.member_id=b.member_id AND s.benefit_kind='event' AND s.status='pending');
     ELSE
       SELECT c.member_id,(c.used_at AT TIME ZONE 'Asia/Taipei')::date,c.claim_id INTO v_member,v_date,v_claim
       FROM %1$I.event_ticket_claims c WHERE c.id=NEW.id AND c.status='used';
       -- Settling a claim already reserved on this date does not consume a
       -- second place. A lowered quota does not invalidate accepted bookings.
       IF EXISTS(SELECT 1 FROM %1$I.booking_benefit_selections s JOIN %1$I.bookings b
          ON b.id=s.booking_id AND b.member_id=s.member_id
          WHERE s.member_id=v_member AND s.benefit_kind='event' AND s.benefit_ref=v_claim
            AND b.booking_date=v_date
            AND ((s.status='pending' AND b.status IN ('confirmed','pending') AND b.completed_at IS NULL)
              OR (s.status IN ('redeemed','applied') AND s.settled_event_reservation_date=v_date
                AND s.settled_event_reservation_xid=pg_current_xact_id()
                AND b.status IN ('confirmed','pending','completed')))) THEN RETURN NULL; END IF;
     END IF;
     IF v_member IS NULL OR v_date IS NULL THEN RETURN NULL; END IF;
     PERFORM pg_advisory_xact_lock(hashtextextended('ticket-daily-quota:'||%2$L||':'||v_member::text,0));
     v_limit:=(%1$I.member_ticket_category_caps(v_member)->>'eventTicketsPerDay')::integer;
     IF v_limit>0 AND %1$I.booking_event_ticket_daily_usage(v_member,v_date,NULL)>v_limit
       THEN RAISE EXCEPTION 'EVENT_TICKET_DAILY_LIMIT_REACHED'; END IF;
     RETURN NULL;
   END $daily$
 $ddl$,p_schema,p_schema);
 EXECUTE format('REVOKE ALL ON FUNCTION %I.enforce_event_ticket_daily_allowance() FROM PUBLIC,anon,authenticated',p_schema);
 EXECUTE format('GRANT EXECUTE ON FUNCTION %I.enforce_event_ticket_daily_allowance() TO service_role',p_schema);
 EXECUTE format('DROP TRIGGER IF EXISTS event_daily_selection_quota ON %I.booking_benefit_selections',p_schema);
 EXECUTE format('DROP TRIGGER IF EXISTS event_daily_reschedule_quota ON %I.bookings',p_schema);
 EXECUTE format('DROP TRIGGER IF EXISTS event_daily_redemption_quota ON %I.event_ticket_claims',p_schema);
 EXECUTE format($ddl$
   CREATE CONSTRAINT TRIGGER event_daily_selection_quota
     AFTER INSERT OR UPDATE OF booking_id,benefit_kind,benefit_ref,status ON %1$I.booking_benefit_selections
     DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.benefit_kind='event' AND NEW.status='pending')
     EXECUTE FUNCTION %1$I.enforce_event_ticket_daily_allowance()
 $ddl$,p_schema);
 EXECUTE format($ddl$
   CREATE CONSTRAINT TRIGGER event_daily_reschedule_quota
     AFTER UPDATE OF booking_date ON %1$I.bookings
     DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (OLD.booking_date IS DISTINCT FROM NEW.booking_date)
     EXECUTE FUNCTION %1$I.enforce_event_ticket_daily_allowance()
 $ddl$,p_schema);
 EXECUTE format($ddl$
   CREATE CONSTRAINT TRIGGER event_daily_redemption_quota
     AFTER UPDATE OF status,used_at ON %1$I.event_ticket_claims
     DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.status='used'
       AND (OLD.status IS DISTINCT FROM NEW.status OR OLD.used_at IS DISTINCT FROM NEW.used_at))
     EXECUTE FUNCTION %1$I.enforce_event_ticket_daily_allowance()
 $ddl$,p_schema);


 -- Preserve the authoritative point redemption handler's ownership, budget,
 -- and already-applied return. Check the category cap after the idempotent
 -- replay return but before the transaction locks or consumes fresh tickets.
 SELECT pg_get_functiondef(to_regprocedure(format('%I.redeem_point_tickets(text,text[],text)',p_schema))) INTO v_source;
 v_anchor:=format('  perform 1 from %I.point_tickets pt',p_schema);
 IF v_source IS NULL THEN RAISE EXCEPTION 'TYPED_POINT_REDEMPTION_MISSING'; END IF;
 IF to_regprocedure(format('%I.redeem_point_tickets_internal(text,text[],text,boolean)',p_schema)) IS NULL THEN
   IF strpos(v_source,v_anchor)=0
      OR strpos(substr(v_source,strpos(v_source,v_anchor)+length(v_anchor)),v_anchor)>0
      OR strpos(v_source,'alreadyApplied')=0 OR strpos(v_source,'alreadyApplied')>strpos(v_source,v_anchor)
   THEN RAISE EXCEPTION 'TYPED_POINT_REDEMPTION_ANCHOR_MISMATCH'; END IF;
   v_replacement:=format($patch$
  if not p_reserved_settlement then
    v_global_max_tickets := (%1$I.member_ticket_category_caps(v_member.id)->>'pointTicketsPerUse')::integer;
    if v_global_max_tickets > 0 and cardinality(p_ticket_ids) > v_global_max_tickets then raise exception 'TICKET_BATCH_LIMIT_EXCEEDED'; end if;
  end if;
$patch$,p_schema)||v_anchor;
   v_source:=replace(v_source,v_anchor,v_replacement);
   v_anchor:=format('FUNCTION %I.redeem_point_tickets(p_line_user_id text, p_ticket_ids text[], p_request_id text)',p_schema);
   IF strpos(v_source,v_anchor)=0 THEN RAISE EXCEPTION 'TYPED_POINT_REDEMPTION_SIGNATURE_MISMATCH'; END IF;
   EXECUTE replace(v_source,v_anchor,format('FUNCTION %I.redeem_point_tickets_internal(p_line_user_id text, p_ticket_ids text[], p_request_id text, p_reserved_settlement boolean)',p_schema));
 END IF;
 EXECUTE format('REVOKE ALL ON FUNCTION %I.redeem_point_tickets_internal(text,text[],text,boolean) FROM PUBLIC,anon,authenticated,service_role',p_schema);
 EXECUTE format($ddl$
   CREATE OR REPLACE FUNCTION %1$I.redeem_point_tickets(p_line_user_id text,p_ticket_ids text[],p_request_id text)
   RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path='' AS $redeem$
     SELECT %1$I.redeem_point_tickets_internal(p_line_user_id,p_ticket_ids,p_request_id,false)
   $redeem$
 $ddl$,p_schema);

 -- Only the already-authorized settlement routine can consume the set of
 -- locked, pending reservations under the original merchant rules.
 SELECT pg_get_functiondef(to_regprocedure(format('%I.complete_booking_with_benefits_request(uuid,timestamptz,text,text)',p_schema))) INTO v_source;
 IF v_source IS NULL THEN RAISE EXCEPTION 'TYPED_POINT_SETTLEMENT_MISSING'; END IF;
 IF strpos(v_source,'redeem_point_tickets_internal(')=0 THEN
   v_anchor:=format('v_point_result := %I.redeem_point_tickets(',p_schema);
   IF strpos(v_source,v_anchor)=0 OR strpos(substr(v_source,strpos(v_source,v_anchor)+length(v_anchor)),v_anchor)>0
     THEN RAISE EXCEPTION 'TYPED_POINT_SETTLEMENT_ANCHOR_MISMATCH'; END IF;
   v_source:=replace(v_source,v_anchor,format('v_point_result := %I.redeem_point_tickets_internal(',p_schema));
   v_anchor:='''BOOKING_POINT_'' || replace(p_booking_id::text, ''-'', '''')';
   IF strpos(v_source,v_anchor)=0 OR strpos(substr(v_source,strpos(v_source,v_anchor)+length(v_anchor)),v_anchor)>0
     THEN RAISE EXCEPTION 'TYPED_POINT_SETTLEMENT_REQUEST_ANCHOR_MISMATCH'; END IF;
   EXECUTE replace(v_source,v_anchor,v_anchor||', true');
 END IF;

 -- Reuse the real snapshot selection validation, substituting its two
 -- merchant caps with effective category caps. Eligibility and GPS remain
 -- in the unchanged writer; final event usage is guarded separately.
 SELECT pg_get_functiondef(to_regprocedure(format('%I.validate_snapshot_ticket_selection(uuid,uuid,jsonb,text)',p_schema))) INTO v_source;
 IF v_source IS NULL THEN RAISE EXCEPTION 'TYPED_SNAPSHOT_REDEMPTION_MISSING'; END IF;
 IF strpos(v_source,'member_ticket_category_caps(p_member)')=0 THEN
   v_anchor:=format('select coalesce((select max_tickets_per_redemption from %I.point_card_settings where id=1),1) into v_max_points;',p_schema);
   IF strpos(v_source,v_anchor)=0 OR strpos(substr(v_source,strpos(v_source,v_anchor)+length(v_anchor)),v_anchor)>0
      THEN RAISE EXCEPTION 'TYPED_SNAPSHOT_POINTS_ANCHOR_MISMATCH'; END IF;
   v_source:=replace(v_source,v_anchor,format('v_max_points := (%I.member_ticket_category_caps(p_member)->>''pointTicketsPerUse'')::integer;',p_schema));
   v_anchor:=format('select coalesce((select max_tickets_per_day from %I.event_ticket_settings where id=1),1) into v_max_events;',p_schema);
   IF strpos(v_source,v_anchor)=0 OR strpos(substr(v_source,strpos(v_source,v_anchor)+length(v_anchor)),v_anchor)>0
      THEN RAISE EXCEPTION 'TYPED_SNAPSHOT_EVENTS_ANCHOR_MISMATCH'; END IF;
   EXECUTE replace(v_source,v_anchor,format('v_max_events := (%I.member_ticket_category_caps(p_member)->>''eventTicketsPerDay'')::integer;',p_schema));
 END IF;

 -- The published daily ticket overview keeps its actual-used count but
 -- reports the same effective cap and reservation-aware remaining count.
 SELECT pg_get_functiondef(to_regprocedure(format('%I.count_today_usable_event_tickets(text)',p_schema))) INTO v_source;
 IF v_source IS NULL THEN RAISE EXCEPTION 'TYPED_EVENT_AVAILABILITY_MISSING'; END IF;
 IF strpos(v_source,'member_ticket_category_caps(v_member.id)')=0 THEN
   v_anchor:='v_max_tickets := coalesce(v_max_tickets,1);';
   IF strpos(v_source,v_anchor)=0 OR strpos(substr(v_source,strpos(v_source,v_anchor)+length(v_anchor)),v_anchor)>0
      THEN RAISE EXCEPTION 'TYPED_EVENT_AVAILABILITY_CAP_ANCHOR_MISMATCH'; END IF;
   v_source:=replace(v_source,v_anchor,format('v_max_tickets := (%I.member_ticket_category_caps(v_member.id)->>''eventTicketsPerDay'')::integer;',p_schema));
   v_anchor:='greatest(v_max_tickets - v_used_today_count, 0)';
   IF strpos(v_source,v_anchor)=0 OR strpos(substr(v_source,strpos(v_source,v_anchor)+length(v_anchor)),v_anchor)>0
      THEN RAISE EXCEPTION 'TYPED_EVENT_AVAILABILITY_DAILY_ANCHOR_MISMATCH'; END IF;
   EXECUTE replace(v_source,v_anchor,format('greatest(v_max_tickets - %I.booking_event_ticket_daily_usage(v_member.id,v_today,NULL), 0)',p_schema));
 END IF;

 EXECUTE format('REVOKE ALL ON FUNCTION %I.save_tier_settings_with_privileges(text,jsonb) FROM PUBLIC,anon,authenticated',p_schema);
 EXECUTE format('GRANT EXECUTE ON FUNCTION %I.save_tier_settings_with_privileges(text,jsonb) TO service_role',p_schema);
END $install$;
REVOKE ALL ON FUNCTION platform_private.install_tier_category_limit_settings(text) FROM PUBLIC,anon,authenticated,service_role;

DO $apply$
DECLARE scope text;
BEGIN
 PERFORM platform_private.install_tier_category_limit_settings('public');
 FOR scope IN SELECT runtime_schema FROM platform_private.tenants
   WHERE runtime_schema~'^business_[a-f0-9]{32}$' ORDER BY runtime_schema
 LOOP
  IF to_regclass(format('%I.membership_tier_settings',scope)) IS NOT NULL THEN
   PERFORM platform_private.install_tier_category_limit_settings(scope);
  END IF;
 END LOOP;
END $apply$;

-- Install after the existing provisioning chain so later tenant entitlements and
-- authority wiring are unchanged. No new service-role entry point is needed.
ALTER FUNCTION public.platform_provision_business(uuid) RENAME TO platform_provision_business_before_tier_category_limits;
REVOKE ALL ON FUNCTION public.platform_provision_business_before_tier_category_limits(uuid) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.platform_provision_business(p_tenant_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $provision$
DECLARE scope text;
BEGIN
 PERFORM public.platform_provision_business_before_tier_category_limits(p_tenant_id);
 SELECT runtime_schema INTO STRICT scope FROM platform_private.tenants WHERE id=p_tenant_id;
 PERFORM platform_private.install_tier_category_limit_settings(scope);
END $provision$;
REVOKE ALL ON FUNCTION public.platform_provision_business(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_provision_business(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.platform_root_merchant_membership_tiers(
 p_actor text,p_slug text,p_issued_at timestamptz,p_settings jsonb DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE t platform_private.tenants; item jsonb; result jsonb; actual timestamptz;
 tier text; v_expected timestamptz;
BEGIN
 t:=platform_private.require_root_merchant_settings_target(p_actor,p_slug,p_issued_at);
 IF t.features->'membership' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;
 IF t.entitlements->'membershipTierEnabled'='false'::jsonb THEN RAISE EXCEPTION 'MEMBERSHIP_TIER_DISABLED'; END IF;
 IF p_settings IS NOT NULL THEN
  IF jsonb_typeof(p_settings) IS DISTINCT FROM 'array' OR jsonb_array_length(p_settings)<>4
  THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
  -- Native writers and root edits share this table; no lost update across surfaces.
  EXECUTE format('lock table %I.membership_tier_settings in share row exclusive mode',t.runtime_schema);
  FOR item IN SELECT value FROM jsonb_array_elements(p_settings) LOOP
   tier:=item->>'tierKey';
   IF jsonb_typeof(item) IS DISTINCT FROM 'object'
    OR item-ARRAY['tierKey','styleKey','requiredServiceMinutes','expectedUpdatedAt','usableTicketsPerBooking','pointTicketsPerUse','eventTicketsPerDay',
       'minOnlineBookingDays','maxOnlineBookingDays','activityBonusPercent','activityBonusPoints','showMonthlyPrivileges']<>'{}'::jsonb
    OR tier IS NULL OR tier NOT IN ('general','silver','gold','platinum')
    OR jsonb_typeof(item->'styleKey') IS DISTINCT FROM 'string'
    OR item->>'styleKey' NOT IN ('forest','midnight','ocean','sunset','lavender','rose','gold','platinum','mint','cherry')
    OR jsonb_typeof(item->'requiredServiceMinutes') IS DISTINCT FROM 'number'
    OR (item->>'requiredServiceMinutes')!~'^(0|[1-9][0-9]{0,7})$'
    OR jsonb_typeof(item->'expectedUpdatedAt') IS DISTINCT FROM 'string'
   THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
   v_expected:=(item->>'expectedUpdatedAt')::timestamptz;
   EXECUTE format('select updated_at from %I.membership_tier_settings where tier_key=$1',t.runtime_schema)
    INTO actual USING tier;
   IF actual IS NULL OR actual IS DISTINCT FROM v_expected THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
  END LOOP;
  -- Only this fixed, previously installed settings function is callable.
  EXECUTE format('select %I.save_tier_settings_with_privileges($1,$2)',t.runtime_schema) USING p_actor,p_settings;
  INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
   VALUES(p_actor,t.id,'ROOT_MERCHANT_MEMBERSHIP_TIERS_UPDATED',jsonb_build_object('count',4));
 END IF;
 EXECUTE format($sql$
  SELECT coalesce(jsonb_agg(jsonb_build_object('tierKey',tier_key,'tierLabel',tier_label,'styleKey',style_key,
     'requiredServiceMinutes',required_service_minutes,'expectedUpdatedAt',updated_at,
     'pointTicketsPerUse',point_tickets_per_use,'eventTicketsPerDay',event_tickets_per_day,'minOnlineBookingDays',min_online_booking_days,
     'maxOnlineBookingDays',max_online_booking_days,'activityBonusPercent',activity_bonus_percent,
     'activityBonusPoints',activity_bonus_points,'showMonthlyPrivileges',show_monthly_privileges)
    ORDER BY array_position(ARRAY['general','silver','gold','platinum'],tier_key)),'[]')
  FROM %I.membership_tier_settings WHERE tier_key IN ('general','silver','gold','platinum')
 $sql$,t.runtime_schema) INTO result;
 RETURN jsonb_build_object('business',t.slug,'tiers',result);
END $fn$;
REVOKE ALL ON FUNCTION public.platform_root_merchant_membership_tiers(text,text,timestamptz,jsonb)
 FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_root_merchant_membership_tiers(text,text,timestamptz,jsonb)
 TO service_role;
CREATE OR REPLACE FUNCTION platform_private.root_closed_member_tiers(t platform_private.tenants,a jsonb,p_input jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SET search_path='' AS $tier$
DECLARE d platform_private.root_membership_tier_drafts; current_rows jsonb; visible_rows jsonb;
 saved jsonb:='[]'; item jsonb; active jsonb; input_rows jsonb; key text; expected timestamptz; v timestamptz;
 i int; threshold int; previous int:=-1; lim int; field text; conflict boolean;
BEGIN
 IF t.features->'membership'='true'::jsonb THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
 IF t.entitlements->'membershipTierEnabled'='false'::jsonb THEN
  IF p_input IS NOT NULL THEN RAISE EXCEPTION 'MEMBERSHIP_TIER_DISABLED'; END IF;
  RETURN '{}'::jsonb;
 END IF;
 IF p_input IS NOT NULL THEN
  IF p_input->'draftOnly' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;
  IF (a->>'sessionExpiresAt')::timestamptz<=clock_timestamp() THEN RAISE EXCEPTION 'WORKBENCH_SESSION_INVALID'; END IF;
  EXECUTE format('LOCK TABLE %I.membership_tier_settings IN SHARE ROW EXCLUSIVE MODE',t.runtime_schema);
 END IF;
 SELECT * INTO d FROM platform_private.root_membership_tier_drafts WHERE tenant_id=t.id;
 EXECUTE format($read$
  SELECT jsonb_agg(jsonb_build_object('tierKey',tier_key,'label',tier_label,'styleKey',style_key,'updatedAt',updated_at,
   'requiredServiceMinutes',required_service_minutes,'pointTicketsPerUse',point_tickets_per_use,'eventTicketsPerDay',event_tickets_per_day,
   'minOnlineBookingDays',min_online_booking_days,'maxOnlineBookingDays',max_online_booking_days,
   'activityBonusPercent',activity_bonus_percent,'activityBonusPoints',activity_bonus_points,
   'showMonthlyPrivileges',show_monthly_privileges) ORDER BY array_position(ARRAY['general','silver','gold','platinum'],tier_key))
   FROM %I.membership_tier_settings WHERE tier_key IN ('general','silver','gold','platinum')
 $read$,t.runtime_schema) INTO current_rows;
 IF jsonb_array_length(coalesce(current_rows,'[]'))<>4 THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
 conflict:=d.version IS NOT NULL AND EXISTS(
  SELECT 1 FROM jsonb_array_elements(current_rows) WITH ORDINALITY r(row,n)
  WHERE (row->>'updatedAt')::timestamptz IS DISTINCT FROM (d.settings->((n-1)::int)->>'expectedUpdatedAt')::timestamptz);
 visible_rows:=current_rows;
 IF d.version IS NOT NULL AND NOT conflict THEN
  visible_rows:='[]';
  FOR i IN 0..3 LOOP
   visible_rows:=visible_rows||jsonb_build_array((current_rows->i)||((d.settings->i)-ARRAY['expectedUpdatedAt','usableTicketsPerBooking'])||jsonb_build_object('updatedAt',d.version));
  END LOOP;
 END IF;
 IF p_input IS NOT NULL THEN
  input_rows:=p_input->'tierSettings';
  IF jsonb_typeof(input_rows) IS DISTINCT FROM 'array' OR jsonb_array_length(input_rows)<>4
   THEN RAISE EXCEPTION 'INVALID_TIER_SETTINGS'; END IF;
  FOR i IN 0..3 LOOP
   item:=input_rows->i;
   active:=current_rows->i;
   key:=active->>'tierKey';
   IF jsonb_typeof(item) IS DISTINCT FROM 'object'
    OR item-ARRAY['tierKey','styleKey','requiredServiceMinutes','expectedUpdatedAt','usableTicketsPerBooking','pointTicketsPerUse','eventTicketsPerDay',
      'minOnlineBookingDays','maxOnlineBookingDays','activityBonusPercent','activityBonusPoints','showMonthlyPrivileges']<>'{}'::jsonb
    OR item->>'tierKey' IS DISTINCT FROM key OR coalesce(item->>'styleKey','') NOT IN
      ('forest','midnight','ocean','sunset','lavender','rose','gold','platinum','mint','cherry')
    OR jsonb_typeof(item->'requiredServiceMinutes') IS DISTINCT FROM 'number'
    OR item->>'requiredServiceMinutes'!~'^(0|[1-9][0-9]{0,7})$'
    OR jsonb_typeof(item->'expectedUpdatedAt') IS DISTINCT FROM 'string'
    OR (item ? 'showMonthlyPrivileges' AND jsonb_typeof(item->'showMonthlyPrivileges') IS DISTINCT FROM 'boolean')
   THEN RAISE EXCEPTION 'INVALID_TIER_SETTINGS'; END IF;
   BEGIN expected:=(item->>'expectedUpdatedAt')::timestamptz;
   EXCEPTION WHEN invalid_datetime_format OR datetime_field_overflow THEN RAISE EXCEPTION 'INVALID_TIER_SETTINGS'; END;
   IF expected IS DISTINCT FROM (visible_rows->i->>'updatedAt')::timestamptz THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
   threshold:=(item->>'requiredServiceMinutes')::int;
   IF (i=0 AND threshold<>0) OR threshold<=previous OR threshold>10000000 THEN RAISE EXCEPTION 'INVALID_TIER_SETTINGS'; END IF;
   previous:=threshold;
   FOREACH field IN ARRAY ARRAY['usableTicketsPerBooking','pointTicketsPerUse','eventTicketsPerDay','minOnlineBookingDays','maxOnlineBookingDays','activityBonusPercent','activityBonusPoints'] LOOP
    IF item->>field IS NULL THEN CONTINUE; END IF;
    lim:=CASE field WHEN 'minOnlineBookingDays' THEN 365 WHEN 'maxOnlineBookingDays' THEN 365 WHEN 'activityBonusPercent' THEN 100 ELSE 50 END;
    IF jsonb_typeof(item->field) IS DISTINCT FROM 'number' OR item->>field!~'^(0|[1-9][0-9]{0,2})$'
     THEN RAISE EXCEPTION 'INVALID_TIER_PRIVILEGES'; END IF;
    IF (item->>field)::int>lim THEN RAISE EXCEPTION 'INVALID_TIER_PRIVILEGES'; END IF;
   END LOOP;
   saved:=saved||jsonb_build_array(
    jsonb_build_object('maxOnlineBookingDays',NULL,'activityBonusPercent',0,
      'activityBonusPoints',0,'minOnlineBookingDays',active->'minOnlineBookingDays','showMonthlyPrivileges',active->'showMonthlyPrivileges')
    ||(item-'usableTicketsPerBooking')||jsonb_build_object('expectedUpdatedAt',active->'updatedAt',
      'activityBonusPercent',coalesce((item->>'activityBonusPercent')::int,0),
      'activityBonusPoints',coalesce((item->>'activityBonusPoints')::int,0),
      'pointTicketsPerUse',CASE WHEN item ? 'pointTicketsPerUse' THEN nullif((item->>'pointTicketsPerUse')::int,0)
        ELSE nullif((visible_rows->i->>'pointTicketsPerUse')::int,0) END,
      'eventTicketsPerDay',CASE WHEN item ? 'eventTicketsPerDay' THEN nullif((item->>'eventTicketsPerDay')::int,0)
        ELSE nullif((visible_rows->i->>'eventTicketsPerDay')::int,0) END,
      'maxOnlineBookingDays',nullif((item->>'maxOnlineBookingDays')::int,0)));
  END LOOP;
  v:=greatest(clock_timestamp(),d.version+interval '1 microsecond',
    (SELECT max((row->>'updatedAt')::timestamptz)+interval '1 microsecond' FROM jsonb_array_elements(current_rows) row));
  INSERT INTO platform_private.root_membership_tier_drafts(tenant_id,actor,issued_at,version,settings)
   VALUES(t.id,a->>'actor',(a->>'issuedAt')::timestamptz,v,saved)
   ON CONFLICT(tenant_id) DO UPDATE SET actor=excluded.actor,issued_at=excluded.issued_at,version=excluded.version,settings=excluded.settings;
  INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
   VALUES(a->>'actor',t.id,'ROOT_MEMBERSHIP_TIERS_STAGED',jsonb_build_object('count',4,'rebased',conflict));
  RETURN platform_private.root_closed_member_tiers(t,a);
 END IF;
 RETURN jsonb_build_object('tierSettings',visible_rows,'tierSettingsPending',true,'tierSettingsConflict',conflict);
END $tier$;
REVOKE ALL ON FUNCTION platform_private.root_closed_member_tiers(platform_private.tenants,jsonb,jsonb) FROM PUBLIC,anon,authenticated,service_role;

NOTIFY pgrst,'reload schema';

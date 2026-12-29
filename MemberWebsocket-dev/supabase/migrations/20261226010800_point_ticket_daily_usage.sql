-- #447. Reuse the effective pointTicketsPerUse value as a shared daily
-- allowance, including direct use and existing pending bookings. Keep the
-- original single-batch checks, ticket eligibility and point-balance locks.
CREATE FUNCTION platform_private.install_point_ticket_daily_usage(p_schema text)
RETURNS void LANGUAGE plpgsql SET search_path='' AS $install$
DECLARE src text; anchor text;
BEGIN
 IF p_schema IS NULL OR (p_schema<>'public' AND NOT EXISTS(
  SELECT 1 FROM platform_private.tenants t WHERE t.runtime_schema=p_schema
   AND p_schema=('business_'||replace(t.id::text,'-',''))))
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_BUSINESS_SCHEMA'; END IF;

 -- The original provisioner must still run on retries, including all its
 -- tenant checks. Only skip our atomic installation when it is already intact.
 IF to_regprocedure(format('%I.booking_point_ticket_daily_usage(uuid,date,uuid)',p_schema)) IS NOT NULL THEN
  IF EXISTS (
    SELECT FROM (VALUES ('booking_benefit_selections','point_ticket_reservation_settlement'),
      ('booking_benefit_selections','point_daily_selection_quota'),('bookings','point_daily_reschedule_quota'),
      ('point_tickets','point_daily_redemption_quota')) expected(rel,trg)
    WHERE NOT EXISTS (SELECT FROM pg_trigger t WHERE t.tgname=expected.trg
      AND t.tgrelid=to_regclass(format('%I.%I',p_schema,expected.rel)) AND t.tgenabled IN ('O','A'))
  ) OR strpos(pg_get_functiondef(format('%I.validate_snapshot_ticket_selection(uuid,uuid,jsonb,text)',p_schema)::regprocedure),
     'booking_point_ticket_daily_usage(p_member,v_today,p_booking)')=0
  THEN RAISE EXCEPTION 'POINT_DAILY_INCOMPLETE_INSTALLATION'; END IF;
  RETURN;
 END IF;

 EXECUTE format($ddl$
  CREATE OR REPLACE FUNCTION %1$I.booking_point_ticket_daily_usage(
   p_member_id uuid,p_booking_date date,p_exclude_booking_id uuid DEFAULT NULL
  ) RETURNS integer LANGUAGE sql STABLE SET search_path='' AS $usage$
   SELECT count(*)::integer FROM (
    SELECT pt.ticket_id FROM %1$I.point_tickets pt
     WHERE pt.member_id=p_member_id AND pt.status='used'
       AND pt.used_at >= (p_booking_date::timestamp AT TIME ZONE 'Asia/Taipei')
       AND pt.used_at < ((p_booking_date+1)::timestamp AT TIME ZONE 'Asia/Taipei')
    UNION
    SELECT s.benefit_ref FROM %1$I.booking_benefit_selections s
     JOIN %1$I.bookings b ON b.id=s.booking_id AND b.member_id=s.member_id
     WHERE s.member_id=p_member_id AND s.benefit_kind='points' AND s.status='pending'
       AND b.booking_date=p_booking_date AND b.status IN ('pending','confirmed')
       AND b.completed_at IS NULL AND b.id IS DISTINCT FROM p_exclude_booking_id
   ) tickets
  $usage$;

  -- As for event tickets, keep proof that THIS transaction changed a real
  -- reservation to settled. A new redeemed selection is never that proof.
  ALTER TABLE %1$I.booking_benefit_selections
    ADD COLUMN IF NOT EXISTS settled_point_reservation_date date,
    ADD COLUMN IF NOT EXISTS settled_point_reservation_xid xid8;
  CREATE OR REPLACE FUNCTION %1$I.record_point_ticket_reservation_settlement()
  RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $record$
  BEGIN
   NEW.settled_point_reservation_date:=NULL;
   NEW.settled_point_reservation_xid:=NULL;
   IF TG_OP='UPDATE' AND NEW.benefit_kind='points' AND NEW.status IN ('redeemed','applied')
     AND (OLD.benefit_kind,OLD.booking_id,OLD.member_id,OLD.benefit_ref)
      IS NOT DISTINCT FROM (NEW.benefit_kind,NEW.booking_id,NEW.member_id,NEW.benefit_ref) THEN
    IF OLD.status='pending' THEN
     SELECT b.booking_date INTO NEW.settled_point_reservation_date
     FROM %1$I.bookings b WHERE b.id=NEW.booking_id AND b.member_id=NEW.member_id
       AND b.status IN ('pending','confirmed','completed');
     IF FOUND THEN NEW.settled_point_reservation_xid:=pg_current_xact_id(); END IF;
    ELSIF OLD.status IN ('redeemed','applied') THEN
     NEW.settled_point_reservation_date:=OLD.settled_point_reservation_date;
     NEW.settled_point_reservation_xid:=OLD.settled_point_reservation_xid;
    END IF;
   END IF;
   RETURN NEW;
  END $record$;

  -- Serialize the final count with the existing event quota key. Take no
  -- additional row locks here. Confirmed reservations survive a lower cap
  -- when consumed on the reserved day, but moving or creating one is checked.
  CREATE OR REPLACE FUNCTION %1$I.enforce_point_ticket_daily_allowance()
  RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $daily$
  DECLARE v_member uuid; v_date date; v_limit integer; v_ticket text;
  BEGIN
   IF TG_TABLE_NAME='point_tickets' THEN
    SELECT pt.member_id,(pt.used_at AT TIME ZONE 'Asia/Taipei')::date,pt.ticket_id
      INTO v_member,v_date,v_ticket FROM %1$I.point_tickets pt
      WHERE pt.id=NEW.id AND pt.status='used';
    IF EXISTS(SELECT 1 FROM %1$I.booking_benefit_selections s
       JOIN %1$I.bookings b ON b.id=s.booking_id AND b.member_id=s.member_id
       WHERE s.member_id=v_member AND s.benefit_kind='points' AND s.benefit_ref=v_ticket
         AND s.status IN ('redeemed','applied') AND b.booking_date=v_date
         AND b.status IN ('pending','confirmed','completed')
         AND s.settled_point_reservation_date=v_date
         AND s.settled_point_reservation_xid=pg_current_xact_id())
    THEN RETURN NULL; END IF;
   -- A retrospective receipt can create and settle a selection together.
   -- On a different service date only the actual-use trigger checks quota.
   ELSIF TG_TABLE_NAME='booking_benefit_selections' THEN
    IF TG_OP='UPDATE' AND OLD.status='pending'
      AND (OLD.benefit_kind,OLD.booking_id,OLD.member_id,OLD.benefit_ref)
       IS NOT DISTINCT FROM (NEW.benefit_kind,NEW.booking_id,NEW.member_id,NEW.benefit_ref)
    THEN RETURN NULL; END IF;
    SELECT s.member_id,b.booking_date INTO v_member,v_date
      FROM %1$I.booking_benefit_selections s
      JOIN %1$I.bookings b ON b.id=s.booking_id AND b.member_id=s.member_id
      WHERE s.id=NEW.id AND s.benefit_kind='points'
        AND ((s.status='pending' AND b.status IN ('pending','confirmed') AND b.completed_at IS NULL)
         OR (s.status IN ('redeemed','applied') AND s.settled_point_reservation_date=b.booking_date
            AND s.settled_point_reservation_xid=pg_current_xact_id()
            AND EXISTS (SELECT 1 FROM %1$I.point_tickets pt
              WHERE pt.member_id=s.member_id AND pt.ticket_id=s.benefit_ref AND pt.status='used'
                AND (pt.used_at AT TIME ZONE 'Asia/Taipei')::date=b.booking_date)));
   ELSE
    SELECT b.member_id,b.booking_date INTO v_member,v_date FROM %1$I.bookings b
     WHERE b.id=NEW.id AND b.booking_date IS DISTINCT FROM OLD.booking_date
      AND EXISTS(SELECT 1 FROM %1$I.booking_benefit_selections s
       WHERE s.booking_id=b.id AND s.member_id=b.member_id AND s.benefit_kind='points'
         AND ((s.status='pending' AND b.status IN ('pending','confirmed') AND b.completed_at IS NULL)
          OR (s.status IN ('redeemed','applied') AND s.settled_point_reservation_date=b.booking_date
            AND s.settled_point_reservation_xid=pg_current_xact_id()
            AND EXISTS (SELECT 1 FROM %1$I.point_tickets pt
              WHERE pt.member_id=s.member_id AND pt.ticket_id=s.benefit_ref AND pt.status='used'
                AND (pt.used_at AT TIME ZONE 'Asia/Taipei')::date=b.booking_date))));
   END IF;
   IF v_member IS NULL OR v_date IS NULL THEN RETURN NULL; END IF;
   PERFORM pg_advisory_xact_lock(hashtextextended('ticket-daily-quota:'||%2$L||':'||v_member::text,0));
   v_limit:=(%1$I.member_ticket_category_caps(v_member)->>'pointTicketsPerUse')::integer;
   IF v_limit>0 AND %1$I.booking_point_ticket_daily_usage(v_member,v_date,NULL)>v_limit
    THEN RAISE EXCEPTION 'POINT_TICKET_DAILY_LIMIT_REACHED'; END IF;
   RETURN NULL;
  END $daily$;

  REVOKE ALL ON FUNCTION %1$I.booking_point_ticket_daily_usage(uuid,date,uuid),
    %1$I.record_point_ticket_reservation_settlement(),%1$I.enforce_point_ticket_daily_allowance()
   FROM PUBLIC,anon,authenticated;
  GRANT EXECUTE ON FUNCTION %1$I.booking_point_ticket_daily_usage(uuid,date,uuid),
    %1$I.record_point_ticket_reservation_settlement(),%1$I.enforce_point_ticket_daily_allowance()
   TO service_role;
  CREATE TRIGGER point_ticket_reservation_settlement BEFORE INSERT OR UPDATE
   ON %1$I.booking_benefit_selections FOR EACH ROW EXECUTE FUNCTION %1$I.record_point_ticket_reservation_settlement();
  CREATE CONSTRAINT TRIGGER point_daily_selection_quota
   AFTER INSERT OR UPDATE OF booking_id,member_id,benefit_kind,benefit_ref,status ON %1$I.booking_benefit_selections
   DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.benefit_kind='points' AND NEW.status='pending')
   EXECUTE FUNCTION %1$I.enforce_point_ticket_daily_allowance();
  CREATE CONSTRAINT TRIGGER point_daily_reschedule_quota
   AFTER UPDATE OF booking_date ON %1$I.bookings
   DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (OLD.booking_date IS DISTINCT FROM NEW.booking_date)
   EXECUTE FUNCTION %1$I.enforce_point_ticket_daily_allowance();
  CREATE CONSTRAINT TRIGGER point_daily_redemption_quota
   AFTER UPDATE OF status,used_at ON %1$I.point_tickets
   DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.status='used'
    AND (OLD.status IS DISTINCT FROM NEW.status OR OLD.used_at IS DISTINCT FROM NEW.used_at))
   EXECUTE FUNCTION %1$I.enforce_point_ticket_daily_allowance();
 $ddl$,p_schema,p_schema);

 -- The old merchant-only batch check precedes the idempotent result and
 -- duplicates the effective merchant/tier check in the fresh-use branch.
 -- Leave that later check in place. Only the existing private settlement
 -- call can mark a batch reserved, and the deferred guard checks each date.
 src:=pg_get_functiondef(format('%I.redeem_point_tickets_internal(text,text[],text,boolean)',p_schema)::regprocedure);
 anchor:=$old$  v_global_max_tickets := coalesce(v_global_max_tickets, 1);
  if v_global_max_tickets > 0 and cardinality(p_ticket_ids) > v_global_max_tickets then raise exception 'TICKET_BATCH_LIMIT_EXCEEDED'; end if;$old$;
 IF strpos(src,format($check$if not p_reserved_settlement then
    v_global_max_tickets := (%I.member_ticket_category_caps(v_member.id)->>'pointTicketsPerUse')::integer;
    if v_global_max_tickets > 0 and cardinality(p_ticket_ids) > v_global_max_tickets then raise exception 'TICKET_BATCH_LIMIT_EXCEEDED'; end if;$check$,p_schema))=0
 THEN RAISE EXCEPTION 'POINT_DAILY_REDEMPTION_CONTRACT_CHANGED'; END IF;
 EXECUTE platform_private.friend_booking_bonus_replace_once(src,anchor,
   '  v_global_max_tickets := coalesce(v_global_max_tickets, 1);');
 -- Recheck at snapshot submission and review. A catalog returned before a
 -- concurrent hold is not proof of capacity. Only check requested categories,
 -- so a lower cap on previous uses cannot block the other type or an empty receipt.
 src:=pg_get_functiondef(format('%I.validate_snapshot_ticket_selection(uuid,uuid,jsonb,text)',p_schema)::regprocedure);
 anchor:=format($old$v_max_points := (%1$I.member_ticket_category_caps(p_member)->>'pointTicketsPerUse')::integer;
 if v_max_points>0 and
 (select count(*) from jsonb_array_elements(selections) s where s->>'kind'='points')>v_max_points
 then raise exception 'TICKET_BATCH_LIMIT_EXCEEDED'; end if;
 v_max_events := (%1$I.member_ticket_category_caps(p_member)->>'eventTicketsPerDay')::integer;
 if v_max_events>0 then
   select count(*)::integer into v_used_today from %1$I.event_ticket_claims c
   where c.member_id=p_member and c.status='used'
     and c.used_at>=(((clock_timestamp() at time zone 'Asia/Taipei')::date)::timestamp at time zone 'Asia/Taipei')
     and c.used_at<(((((clock_timestamp() at time zone 'Asia/Taipei')::date)+1)::timestamp) at time zone 'Asia/Taipei');
   if v_used_today+
      (select count(*) from jsonb_array_elements(selections) s where s->>'kind'='event')>v_max_events
   then raise exception 'EVENT_TICKET_DAILY_LIMIT_REACHED'; end if;
 end if;$old$,p_schema);
 EXECUTE platform_private.friend_booking_bonus_replace_once(src,anchor,format($new$
 declare
   v_today date := (clock_timestamp() at time zone 'Asia/Taipei')::date;
   v_caps jsonb := %1$I.member_ticket_category_caps(p_member);
   v_points integer;
   v_events integer;
 begin
   v_max_points := (v_caps->>'pointTicketsPerUse')::integer;
   v_max_events := (v_caps->>'eventTicketsPerDay')::integer;
   select count(*) filter (where s->>'kind'='points'), count(*) filter (where s->>'kind'='event')
     into v_points, v_events from jsonb_array_elements(selections) s;
   if v_points>0 and v_max_points>0 then
     if v_points>v_max_points then raise exception 'TICKET_BATCH_LIMIT_EXCEEDED'; end if;
     if v_points + %1$I.booking_point_ticket_daily_usage(p_member,v_today,p_booking)>v_max_points
     then raise exception 'POINT_TICKET_DAILY_LIMIT_REACHED'; end if;
   end if;
   if v_events>0 and v_max_events>0 then
     if v_events + %1$I.booking_event_ticket_daily_usage(p_member,v_today,p_booking)>v_max_events
     then raise exception 'EVENT_TICKET_DAILY_LIMIT_REACHED'; end if;
   end if;
 end;$new$,p_schema));
END $install$;
REVOKE ALL ON FUNCTION platform_private.install_point_ticket_daily_usage(text) FROM PUBLIC,anon,authenticated,service_role;

DO $apply$
DECLARE scope text;
BEGIN
 PERFORM platform_private.install_point_ticket_daily_usage('public');
 FOR scope IN SELECT runtime_schema FROM platform_private.tenants WHERE runtime_schema IS NOT NULL ORDER BY runtime_schema LOOP
  PERFORM platform_private.install_point_ticket_daily_usage(scope);
 END LOOP;
END $apply$;

ALTER FUNCTION public.platform_provision_business(uuid) RENAME TO platform_provision_before_point_ticket_daily_usage;
REVOKE ALL ON FUNCTION public.platform_provision_before_point_ticket_daily_usage(uuid) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.platform_provision_business(p_tenant_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $provision$
DECLARE scope text;
BEGIN
 PERFORM public.platform_provision_before_point_ticket_daily_usage(p_tenant_id);
 SELECT runtime_schema INTO STRICT scope FROM platform_private.tenants WHERE id=p_tenant_id;
 PERFORM platform_private.install_point_ticket_daily_usage(scope);
END $provision$;
REVOKE ALL ON FUNCTION public.platform_provision_business(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_provision_business(uuid) TO service_role;
NOTIFY pgrst,'reload schema';

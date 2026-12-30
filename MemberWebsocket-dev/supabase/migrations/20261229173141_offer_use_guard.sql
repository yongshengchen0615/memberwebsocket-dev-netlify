-- #449. Add a date-list restriction to the independent single-ticket RPC
-- and the count of today's available claims. Leave the shared batch, booking
-- and receipt transactions unchanged. The date writer remains disabled.
CREATE FUNCTION platform_private.offer_usable_on(p_dates jsonb,p_day date)
RETURNS boolean LANGUAGE sql STABLE SET search_path='' AS $day$
 SELECT CASE
  WHEN p_day IS NULL OR NOT isfinite(p_day) THEN false
  WHEN p_dates IS NULL THEN true
  WHEN p_day NOT BETWEEN DATE '1000-01-01' AND DATE '9999-12-31' THEN false
  ELSE jsonb_typeof(p_dates)='array' AND p_dates ? to_char(p_day::timestamp,'YYYY-MM-DD')
 END
$day$;
REVOKE ALL ON FUNCTION platform_private.offer_usable_on(jsonb,date) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION platform_private.install_offer_use_guard(p_schema text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $install$
DECLARE source text; anchor text; guarded text;
BEGIN
 IF p_schema IS NULL OR (p_schema<>'public' AND NOT EXISTS(
   SELECT FROM platform_private.tenants t WHERE t.runtime_schema=p_schema AND p_schema='business_'||replace(t.id::text,'-','')
 )) THEN RAISE EXCEPTION 'PLATFORM_INVALID_BUSINESS_SCHEMA'; END IF;
 IF NOT EXISTS(SELECT FROM pg_catalog.pg_attribute
  WHERE attrelid=format('%I.event_tickets',p_schema)::regclass AND attname='usable_dates'
    AND atttypid='jsonb'::regtype AND NOT attisdropped)
 THEN RAISE EXCEPTION 'OFFER_USABLE_DATES_SCHEMA_CHANGED'; END IF;

 -- Both paths already capture the Taipei day once. Keep the original lock,
 -- ownership, earlier replay result, range, tier, GPS and quota checks.
 source:=pg_get_functiondef(format('%I.redeem_event_ticket(text,text,jsonb)',p_schema)::regprocedure);
 anchor:=$old$if v_event.ends_on is not null and v_today > v_event.ends_on then raise exception 'EVENT_ENDED'; end if;$old$;
 guarded:=anchor||$new$
  if v_event.usable_dates is not null and not platform_private.offer_usable_on(v_event.usable_dates,v_today)
    then raise exception 'EVENT_TICKET_NOT_AVAILABLE'; end if;$new$;
 IF strpos(source,guarded)=0 THEN
  EXECUTE platform_private.booking_roster_replace_once(source,anchor,guarded);
 END IF;

 -- Restrict only available claims. Historical spend, reservations and the
 -- member's effective daily cap retain their existing accounting.
 source:=pg_get_functiondef(format('%I.count_today_usable_event_tickets(text)',p_schema)::regprocedure);
 anchor:=$old$and (e.ends_on is null or e.ends_on>=v_today)$old$;
 guarded:=anchor||$new$
    and (e.usable_dates is null or platform_private.offer_usable_on(e.usable_dates,v_today))$new$;
 IF strpos(source,guarded)=0 THEN
  EXECUTE platform_private.booking_roster_replace_once(source,anchor,guarded);
 END IF;
END $install$;
REVOKE ALL ON FUNCTION platform_private.install_offer_use_guard(text) FROM PUBLIC,anon,authenticated,service_role;

-- Extend #449's existing provisioning hook immediately after column creation.
-- Subsequent tier and administrator-issue installers patch different anchors.
DO $apply$
DECLARE s text; source text; anchor text;
BEGIN
 -- Serialize activation writes before the tenant scan. Match CREATE TRIGGER's
 -- lock through release commit, without blocking tenant reads or row locks.
 LOCK TABLE platform_private.tenants IN SHARE ROW EXCLUSIVE MODE;
 PERFORM platform_private.install_offer_use_guard('public');
 FOR s IN SELECT runtime_schema FROM platform_private.tenants WHERE runtime_schema IS NOT NULL ORDER BY runtime_schema LOOP
  PERFORM platform_private.install_offer_use_guard(s);
 END LOOP;
 source:=pg_get_functiondef('platform_private.provision_offer_usable_dates()'::regprocedure);
 anchor:='PERFORM platform_private.install_offer_usable_dates(NEW.runtime_schema);';
 EXECUTE platform_private.booking_roster_replace_once(source,anchor,
   anchor||E'\n  PERFORM platform_private.install_offer_use_guard(NEW.runtime_schema);');
END $apply$;

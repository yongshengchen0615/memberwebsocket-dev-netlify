-- #449. Both member Edge APIs send even a single event claim through this
-- transaction. Only this layer knows whether the request has a booking.
-- Keep date writes disabled and the shared lower-level/receipt RPCs unchanged.
CREATE FUNCTION platform_private.install_offer_batch_use_guard(p_schema text)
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

 source:=pg_get_functiondef(format('%I.redeem_member_tickets_for_booking_request(text,uuid,text,text[],text,jsonb)',p_schema)::regprocedure);
 anchor:=format($old$v_result:=%I.redeem_event_tickets_with_location(p_line_user_id,v_refs,'BTU_'||md5(v_member.id::text||p_request_id),p_location);$old$,p_schema);
 -- At this point both replay checks have run. The transaction still holds
 -- the original ordered claim and event locks. Check its own Taipei business
 -- date (including waits across midnight), not a second clock reading. An
 -- exception rolls back the whole batch, audit and realtime rows together.
 guarded:=anchor||format($new$
    if p_booking_id is null and v_result->'alreadyApplied' is distinct from 'true'::jsonb then
      if exists(
        select 1 from %1$I.event_ticket_claims c
        join %1$I.event_tickets e on e.id=c.event_ticket_id
        where c.member_id=v_member.id and c.claim_id=any(v_refs)
          and e.usable_dates is not null
          and not platform_private.offer_usable_on(e.usable_dates,(v_result->>'businessDate')::date)
      ) then raise exception 'EVENT_TICKET_NOT_AVAILABLE'; end if;
    end if;$new$,p_schema);
 IF strpos(source,guarded)=0 THEN
  EXECUTE platform_private.booking_roster_replace_once(source,anchor,guarded);
 END IF;
END $install$;
REVOKE ALL ON FUNCTION platform_private.install_offer_batch_use_guard(text) FROM PUBLIC,anon,authenticated,service_role;

DO $apply$
DECLARE s text; source text; anchor text;
BEGIN
 -- Serialize activation writes before the tenant scan. Match CREATE TRIGGER's
 -- lock through release commit, without blocking tenant reads or row locks.
 LOCK TABLE platform_private.tenants IN SHARE ROW EXCLUSIVE MODE;
 PERFORM platform_private.install_offer_batch_use_guard('public');
 FOR s IN SELECT runtime_schema FROM platform_private.tenants WHERE runtime_schema IS NOT NULL ORDER BY runtime_schema LOOP
  PERFORM platform_private.install_offer_batch_use_guard(s);
 END LOOP;
 source:=pg_get_functiondef('platform_private.provision_offer_usable_dates()'::regprocedure);
 anchor:='PERFORM platform_private.install_offer_use_guard(NEW.runtime_schema);';
 EXECUTE platform_private.booking_roster_replace_once(source,anchor,
   anchor||E'\n  PERFORM platform_private.install_offer_batch_use_guard(NEW.runtime_schema);');
END $apply$;

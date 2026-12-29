-- #449. A linked coupon uses the booking's stored service day even when
-- redemption follows midnight. The original Taipei business day still drives
-- unlinked use, daily caps and ledger timestamps. Keep all other gates.
CREATE FUNCTION platform_private.install_booking_coupon_service_day(p_schema text)
RETURNS void LANGUAGE plpgsql SET search_path='' AS $install$
DECLARE source text; anchor text; guarded text; target text;
BEGIN
 IF p_schema IS NULL OR (p_schema<>'public' AND NOT EXISTS (
   SELECT FROM platform_private.tenants t WHERE t.runtime_schema=p_schema
    AND p_schema='business_'||replace(t.id::text,'-','')
 )) THEN RAISE EXCEPTION 'PLATFORM_INVALID_BUSINESS_SCHEMA'; END IF;
 IF NOT EXISTS(SELECT FROM pg_catalog.pg_attribute
    WHERE attrelid=format('%I.event_tickets',p_schema)::regclass AND attname='usable_dates'
      AND atttypid='jsonb'::regtype AND NOT attisdropped)
 THEN RAISE EXCEPTION 'OFFER_USABLE_DATES_SCHEMA_CHANGED'; END IF;

 -- One shared #448 matcher covers options, attachment, snapshot validation
 -- and pending-selection reconciliation. Its invoker has no access to the
 -- private schema, so use the same ISO membership check on the existing join.
 -- A later edit must not retroactively invalidate a spent claim.
 source:=pg_get_functiondef(format('%I.booking_ticket_matches_services(uuid,uuid,text,text)',p_schema)::regprocedure);
 anchor:='and (et.min_booking_party_size=0 or b.party_size>=et.min_booking_party_size)';
 guarded:=anchor||$date$
        and (et.usable_dates is null or ec.status='used' or (
          jsonb_typeof(et.usable_dates)='array' and et.usable_dates ? to_char(b.booking_date::timestamp,'YYYY-MM-DD')))$date$;
 IF strpos(source,guarded)=0 THEN
  EXECUTE platform_private.booking_roster_replace_once(source,anchor,guarded);
 END IF;

 -- A member submitting an unlinked snapshot has no service date yet.
 -- Validate only the first submission, after the original ownership, GPS,
 -- tier and quota checks. Neither replay nor review of a held receipt is
 -- a new submission. The actual debit later uses the reviewed booking.
 source:=pg_get_functiondef(format('%I.prepare_snapshot_receipt_v2(uuid,text,text,text,integer,jsonb,jsonb,uuid)',p_schema)::regprocedure);
 anchor:=format('update %I.booking_receipts set requested_benefits=requested,requested_booking_id=p_booking_id where id=r.id;',p_schema);
 guarded:=format($date$if p_booking_id is null and exists(
     select from jsonb_array_elements(requested) choice
     join %1$I.event_ticket_claims claim on claim.claim_id=choice->>'id' and claim.member_id=p_member_id
     join %1$I.event_tickets ticket on ticket.id=claim.event_ticket_id
     where choice->>'kind'='event' and ticket.usable_dates is not null
       and not (jsonb_typeof(ticket.usable_dates)='array'
         and ticket.usable_dates ? to_char(clock_timestamp() at time zone 'Asia/Taipei','YYYY-MM-DD'))
   ) then raise exception 'BOOKING_BENEFIT_NOT_AVAILABLE'; end if;
   $date$,p_schema)||anchor;
 IF strpos(source,guarded)=0 THEN
  EXECUTE platform_private.booking_roster_replace_once(source,anchor,guarded);
 END IF;

 -- Legacy clients can still submit a calendar selection. Require the
 -- booking's own date as well as the existing owner and service checks.
 source:=pg_get_functiondef(format('%I.validate_booking_benefit_service_requirement_row()',p_schema)::regprocedure);
 anchor:=$old$and ci.item_type='event'$old$;
 guarded:=anchor||format($date$
      and (ci.usable_dates is null or exists(
        select from %I.bookings b where b.id=new.booking_id and b.member_id=new.member_id
          and jsonb_typeof(ci.usable_dates)='array'
          and ci.usable_dates ? to_char(b.booking_date::timestamp,'YYYY-MM-DD')))$date$,p_schema);
 IF strpos(source,guarded)=0 THEN
  EXECUTE platform_private.booking_roster_replace_once(source,anchor,guarded);
 END IF;

 -- Release a pending activity on a later date change in both reconcilers.
 -- Keep the original predicate for protected or already redeemed rows.
 FOREACH target IN ARRAY ARRAY['reconcile_booking_ticket_services(uuid)','root_reconcile_booking_ticket_services(uuid,uuid[])'] LOOP
  IF p_schema='public' AND target LIKE 'root_%' THEN CONTINUE; END IF;
  source:=pg_get_functiondef(format('%I.%s',p_schema,target)::regprocedure);
  anchor:=format($old$and ci.calendar_item_id=s.benefit_ref
      and not %I.booking_meets_activity_usage$old$,p_schema);
  guarded:=format($date$and ci.calendar_item_id=s.benefit_ref
      and ((ci.usable_dates is not null and not platform_private.offer_usable_on(ci.usable_dates,v_booking.booking_date))
        or not %I.booking_meets_activity_usage$date$,p_schema);
  IF strpos(source,guarded)=0 THEN
   source:=platform_private.booking_roster_replace_once(source,anchor,guarded);
   EXECUTE platform_private.booking_roster_replace_once(source,
     'ci.min_booking_party_size,ci.max_booking_party_size);',
     'ci.min_booking_party_size,ci.max_booking_party_size));');
  END IF;
 END LOOP;

 -- The member batch preflight precedes the event lock. Recheck the actual
 -- locked event after the inner RPC, preserving the existing exact replay
 -- path and all-or-nothing rollback. v_booking was locked and owner-checked.
 source:=pg_get_functiondef(format('%I.redeem_member_tickets_for_booking_request(text,uuid,text,text[],text,jsonb)',p_schema)::regprocedure);
 anchor:=$old$platform_private.offer_usable_on(e.usable_dates,(v_result->>'businessDate')::date)$old$;
 guarded:=$new$platform_private.offer_usable_on(e.usable_dates,
            case when p_booking_id is null then (v_result->>'businessDate')::date else v_booking.booking_date end)$new$;
 IF strpos(source,guarded)=0 THEN
  source:=platform_private.booking_roster_replace_once(source,anchor,guarded);
  EXECUTE platform_private.booking_roster_replace_once(source,
    $old$if p_booking_id is null and v_result->'alreadyApplied' is distinct from 'true'::jsonb then$old$,
    $new$if v_result->'alreadyApplied' is distinct from 'true'::jsonb then$new$);
 END IF;

 -- Completion has its own privileged debit, with ordered event row locks.
 source:=pg_get_functiondef(format('%I.redeem_event_tickets_for_booking_request(text,text[],text,jsonb,uuid)',p_schema)::regprocedure);
 anchor:=$old$if v_event.ends_on is not null and v_today > v_event.ends_on then raise exception 'EVENT_ENDED'; end if;$old$;
 guarded:=anchor||$new$
    if v_event.usable_dates is not null and not platform_private.offer_usable_on(v_event.usable_dates,v_booking.booking_date)
      then raise exception 'EVENT_TICKET_NOT_AVAILABLE'; end if;$new$;
 IF strpos(source,guarded)=0 THEN
  EXECUTE platform_private.booking_roster_replace_once(source,anchor,guarded);
 END IF;
END $install$;
REVOKE ALL ON FUNCTION platform_private.install_booking_coupon_service_day(text) FROM PUBLIC,anon,authenticated,service_role;

DO $rollout$
DECLARE scope text; source text; anchor text;
BEGIN
 LOCK TABLE platform_private.tenants IN SHARE ROW EXCLUSIVE MODE;
 PERFORM platform_private.install_booking_coupon_service_day('public');
 FOR scope IN SELECT runtime_schema FROM platform_private.tenants WHERE runtime_schema IS NOT NULL ORDER BY runtime_schema LOOP
  PERFORM platform_private.install_booking_coupon_service_day(scope);
 END LOOP;
 source:=pg_get_functiondef('public.platform_provision_business(uuid)'::regprocedure);
 anchor:='PERFORM platform_private.install_activity_usable_day(scope);';
 EXECUTE platform_private.booking_roster_replace_once(source,anchor,
   anchor||E'\n PERFORM platform_private.install_booking_coupon_service_day(scope);');
END $rollout$;

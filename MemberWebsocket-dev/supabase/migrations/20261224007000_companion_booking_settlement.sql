-- Award only at canonical completion, using actual participant services.
-- One frozen rate and aggregate rounding per booking; correction uses the
-- original participant identities, not today's relationship or membership tier.
CREATE FUNCTION platform_private.companion_qualified_minutes(p_schema text,p_booking uuid,p_primary uuid,p_ids uuid[])
RETURNS integer LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE eligible boolean; result integer;
BEGIN
 IF p_schema !~ '^business_[a-f0-9]{32}$' OR NOT EXISTS(
  SELECT 1 FROM platform_private.tenants WHERE runtime_schema=p_schema)
 THEN RAISE EXCEPTION 'INVALID_BOOKING_COMPANION'; END IF;
 EXECUTE format($q$SELECT EXISTS(SELECT 1 FROM %1$I.booking_participants p
  JOIN %1$I.bookings b ON b.id=p.booking_id AND b.companion_reserved_owner_participant_id=p.id
  JOIN %1$I.booking_participant_items i ON i.participant_id=p.id
  WHERE p.booking_id=$1 AND p.position=1 AND p.technician_id=$2
    AND i.service_id<>'00000000-0000-4000-8000-000000000010'::uuid
    AND i.unit_duration_minutes>0 AND i.quantity>0)$q$,p_schema)
 INTO eligible USING p_booking,p_primary;
 IF eligible IS DISTINCT FROM true THEN RETURN 0; END IF;
 EXECUTE format($q$SELECT coalesce(sum(i.unit_duration_minutes*i.quantity),0)::integer
  FROM %1$I.booking_participants p JOIN %1$I.booking_participant_items i ON i.participant_id=p.id
  JOIN %1$I.booking_items bi ON bi.booking_id=p.booking_id AND bi.service_id=i.service_id
  WHERE p.booking_id=$1 AND p.position>1 AND p.id=ANY($2)
    AND bi.counts_toward_membership AND i.service_id<>'00000000-0000-4000-8000-000000000010'::uuid$q$,p_schema)
 INTO result USING p_booking,p_ids;
 RETURN result;
END $fn$;
REVOKE ALL ON FUNCTION platform_private.companion_qualified_minutes(text,uuid,uuid,uuid[]) FROM PUBLIC,anon,authenticated,service_role;

-- Corrections affecting a membership ledger require the current merchant grant,
-- regardless of whether the normal settlement awarded any minutes or points.
CREATE FUNCTION platform_private.require_companion_credit_membership(p_schema text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $guard$
BEGIN
 PERFORM 1 FROM platform_private.tenants t
  WHERE t.runtime_schema=p_schema AND t.status='active'
    AND (t.expires_at IS NULL OR t.expires_at>statement_timestamp())
    AND t.features->'membership'='true'::jsonb AND t.features->'booking'='true'::jsonb
  FOR SHARE NOWAIT;
 IF NOT FOUND THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;
EXCEPTION WHEN lock_not_available THEN RAISE EXCEPTION 'BOOKING_CONFLICT: COMPANION_BOOKING_BONUS_BUSY';
END $guard$;
REVOKE ALL ON FUNCTION platform_private.require_companion_credit_membership(text) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION platform_private.post_companion_booking_credit()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE s text:=TG_TABLE_SCHEMA; row record; participant record; ids uuid[]:='{}';
 primary_id uuid; owner_id uuid; rate integer; minutes integer; delta integer; prior bigint; marker text;
BEGIN
 IF TG_OP<>'INSERT' OR s !~ '^business_[a-f0-9]{32}$' THEN RAISE EXCEPTION 'INVALID_BOOKING_COMPANION'; END IF;
 IF TG_TABLE_NAME='booking_completion_settlements' THEN
  IF NOT EXISTS(SELECT 1 FROM platform_private.tenants t
    WHERE t.runtime_schema=s AND t.status='active'
      AND (t.expires_at IS NULL OR t.expires_at>statement_timestamp())
      AND t.features->'membership'='true'::jsonb AND t.features->'booking'='true'::jsonb
      AND t.entitlements->'membershipTierEnabled' IS DISTINCT FROM 'false'::jsonb)
  THEN RETURN NULL; END IF;
  -- Ordinary booking only; a historical delegate or independent snapshot
  -- never carries the authenticated member's primary reservation marker.
  EXECUTE format($q$SELECT cfg.primary_technician_id,b.member_id
   FROM %1$I.bookings b JOIN %1$I.booking_settings cfg ON cfg.id=1
   JOIN %1$I.booking_participants p ON p.booking_id=b.id AND p.position=1
   JOIN %1$I.members a ON a.id=b.member_id
   WHERE b.id=$1 AND b.member_id=$2 AND b.status IN ('confirmed','completed')
     AND b.request_id~'^BOOK-[A-Za-z0-9-]{8,95}$' AND b.service_recipient_member_id IS NULL
     AND cfg.primary_technician_id=b.companion_reserved_primary_id AND p.technician_id=cfg.primary_technician_id
     AND p.id=b.companion_reserved_owner_participant_id
     AND a.status='active' AND a.membership_status='active' AND %1$I.has_current_membership_terms_consent(a.id)
   FOR SHARE OF cfg NOWAIT$q$,s) INTO primary_id,owner_id USING NEW.booking_id,NEW.member_id;
  IF primary_id IS NULL OR owner_id IS NULL THEN RETURN NULL; END IF;
  -- Freeze the tier before any award from this booking. The canonical
  -- base minutes are already present and the earlier activity trigger may
  -- have credited its own exact booking request, which must not self-promote
  -- the companion rate. All historical entries (including null IDs) remain.
  EXECUTE format('SELECT greatest(0,coalesce(sum(minutes),0)-$2)::bigint FROM %I.service_time_entries
   WHERE member_id=$1 AND request_id IS DISTINCT FROM $3',s)
   INTO prior USING owner_id,NEW.service_minutes,'booking-tier-activity:'||NEW.booking_id::text;
  EXECUTE format('SELECT companion_booking_bonus_percent FROM %I.membership_tier_settings WHERE required_service_minutes<=$1 ORDER BY required_service_minutes DESC LIMIT 1',s)
   INTO rate USING prior;
  IF coalesce(rate,0)<=0 THEN RETURN NULL; END IF;
  -- Recheck friendship and profile under locks, and freeze exactly the
  -- eligible participant ids even if an actual-services correction is needed.
  FOR participant IN EXECUTE format($q$SELECT p.id FROM %1$I.booking_participants p
   JOIN %1$I.members a ON a.id=$2 JOIN %1$I.members f ON f.id=p.friend_member_id
   JOIN %1$I.member_friendships rel ON rel.member_a=least(a.id,f.id) AND rel.member_b=greatest(a.id,f.id)
   WHERE p.booking_id=$1 AND p.position>1 AND f.id<>a.id AND rel.status='accepted'
     AND f.status='active' AND f.membership_status='active' AND f.is_test_account=a.is_test_account
     AND %1$I.has_current_membership_terms_consent(f.id)
   ORDER BY f.id FOR SHARE OF f,rel NOWAIT$q$,s) USING NEW.booking_id,owner_id
  LOOP
   ids:=array_append(ids,participant.id);
  END LOOP;
  IF cardinality(ids)=0 THEN RETURN NULL; END IF;
  minutes:=floor(platform_private.companion_qualified_minutes(s,NEW.booking_id,primary_id,ids)::numeric*rate/100)::integer;
  EXECUTE format($q$INSERT INTO %I.companion_booking_service_credits
   (booking_id,owner_member_id,primary_technician_id,participant_ids,bonus_percent,credited_minutes)
   VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(booking_id) DO NOTHING RETURNING booking_id::text$q$,s)
   INTO marker USING NEW.booking_id,owner_id,primary_id,ids,rate,minutes;
  IF marker IS NULL OR minutes=0 THEN RETURN NULL; END IF;
  EXECUTE format($q$INSERT INTO %1$I.service_time_entries(entry_id,member_id,minutes,note,created_by,request_id)
   VALUES(%1$I.new_public_id('SE'),$1,$2,'好友同行服務時數加成',$3,$4)$q$,s)
   USING owner_id,minutes,NEW.completed_by,'companion-service:'||NEW.booking_id::text;
 ELSIF TG_TABLE_NAME='booking_completion_adjustments' THEN
  EXECUTE format('SELECT * FROM %I.companion_booking_service_credits WHERE booking_id=$1 FOR UPDATE',s) INTO row USING NEW.booking_id;
  IF row.booking_id IS NULL THEN RETURN NULL; END IF;
  minutes:=floor(platform_private.companion_qualified_minutes(s,NEW.booking_id,row.primary_technician_id,row.participant_ids)::numeric*row.bonus_percent/100)::integer;
  delta:=minutes-row.credited_minutes;
  IF delta IS DISTINCT FROM (NEW.result->>'companionBookingBonusMinutesDelta')::integer THEN RAISE EXCEPTION 'CORRECTION_PREVIEW_STALE'; END IF;
  IF delta=0 THEN RETURN NULL; END IF;
  PERFORM platform_private.require_companion_credit_membership(s);
  EXECUTE format('SELECT coalesce(sum(minutes),0) FROM %I.service_time_entries WHERE member_id=$1',s) INTO prior USING row.owner_member_id;
  IF prior+delta<0 THEN RAISE EXCEPTION 'INVALID_SERVICE_TIME_BALANCE'; END IF;
  EXECUTE format($q$INSERT INTO %1$I.service_time_entries(entry_id,member_id,minutes,note,created_by,request_id,entry_kind)
   VALUES(%1$I.new_public_id('SE'),$1,$2,'好友同行服務時數更正',$3,$4,'adjustment')$q$,s)
   USING row.owner_member_id,delta,NEW.actor,'companion-service-adjustment:'||NEW.id::text;
  EXECUTE format('UPDATE %I.companion_booking_service_credits SET credited_minutes=$2 WHERE booking_id=$1',s) USING NEW.booking_id,minutes;
 ELSE
  RAISE EXCEPTION 'INVALID_BOOKING_COMPANION';
 END IF;
 RETURN NULL;
EXCEPTION WHEN lock_not_available THEN RAISE EXCEPTION 'BOOKING_CONFLICT: COMPANION_BOOKING_BONUS_BUSY';
END $fn$;
REVOKE ALL ON FUNCTION platform_private.post_companion_booking_credit() FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION platform_private.install_companion_booking_settlement(p_schema text)
RETURNS void LANGUAGE plpgsql SET search_path='' AS $fn$
DECLARE src text; name text; anchor constant text:=' if not p_apply then raise sqlstate ''ZX001''; end if;';
BEGIN
 IF p_schema !~ '^business_[a-f0-9]{32}$' OR NOT EXISTS(
  SELECT 1 FROM platform_private.tenants WHERE runtime_schema=p_schema)
 THEN RAISE EXCEPTION 'INVALID_BOOKING_COMPANION'; END IF;
 EXECUTE format($ddl$
  CREATE TABLE IF NOT EXISTS %1$I.companion_booking_service_credits (
    booking_id uuid PRIMARY KEY REFERENCES %1$I.booking_completion_settlements(booking_id) ON DELETE CASCADE,
    owner_member_id uuid NOT NULL REFERENCES %1$I.members(id) ON DELETE CASCADE,
    primary_technician_id uuid NOT NULL,
    participant_ids uuid[] NOT NULL CHECK(cardinality(participant_ids)>0),
    bonus_percent integer NOT NULL CHECK(bonus_percent BETWEEN 1 AND 100),
    credited_minutes integer NOT NULL CHECK(credited_minutes>=0)
  );
  ALTER TABLE %1$I.companion_booking_service_credits ENABLE ROW LEVEL SECURITY;
  REVOKE ALL ON %1$I.companion_booking_service_credits FROM PUBLIC,anon,authenticated,service_role;
  CREATE OR REPLACE FUNCTION %1$I.preview_companion_booking_bonus_delta(p_booking uuid)
  RETURNS integer LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $preview$
    SELECT floor(platform_private.companion_qualified_minutes(%2$L,booking_id,primary_technician_id,participant_ids)::numeric*bonus_percent/100)::integer-credited_minutes
    FROM %1$I.companion_booking_service_credits WHERE booking_id=$1
  $preview$;
  REVOKE ALL ON FUNCTION %1$I.preview_companion_booking_bonus_delta(uuid) FROM PUBLIC,anon,authenticated;
  GRANT EXECUTE ON FUNCTION %1$I.preview_companion_booking_bonus_delta(uuid) TO service_role;
  DROP TRIGGER IF EXISTS companion_booking_credit ON %1$I.booking_completion_settlements;
  CREATE TRIGGER companion_booking_credit AFTER INSERT ON %1$I.booking_completion_settlements FOR EACH ROW
    EXECUTE FUNCTION platform_private.post_companion_booking_credit();
  DROP TRIGGER IF EXISTS companion_booking_credit_adjust ON %1$I.booking_completion_adjustments;
  CREATE TRIGGER companion_booking_credit_adjust AFTER INSERT ON %1$I.booking_completion_adjustments FOR EACH ROW
    EXECUTE FUNCTION platform_private.post_companion_booking_credit();
 $ddl$,p_schema,p_schema);
 -- Calendar promotions run after the base settlement (and its companion
 -- credit trigger). Remove only this booking's companion ledger entry from
 -- the existing pre-service tier calculation; earlier companion grants are
 -- still ordinary history, and the existing activity/referral rules stay.
 SELECT pg_get_functiondef(format('%I.complete_booking_with_rewards_request(uuid,timestamptz,text,text)',p_schema)::regprocedure) INTO STRICT src;
 IF strpos(src,'companion-service:')=0 THEN
  src:=platform_private.friend_booking_bonus_replace_once(src,
   format('INTO prior_minutes FROM %I.service_time_entries WHERE member_id=recipient;',p_schema),
   format($patch$INTO prior_minutes FROM %I.service_time_entries WHERE member_id=recipient
    AND request_id IS DISTINCT FROM 'companion-service:'||p_booking_id::text;$patch$,p_schema));
  EXECUTE src;
 END IF;
 FOREACH name IN ARRAY ARRAY['correct_completed_booking_request','root_correct_completed_booking_request'] LOOP
  SELECT pg_get_functiondef(to_regprocedure(format('%I.%I(uuid,timestamptz,text,text,text,jsonb,boolean,jsonb)',p_schema,name))) INTO src;
  IF src IS NULL THEN RAISE EXCEPTION 'COMPANION_CORRECTION_CONTRACT_MISSING'; END IF;
  IF strpos(src,'companionBookingBonusMinutesDelta')>0 THEN CONTINUE; END IF;
  src:=platform_private.friend_booking_bonus_replace_once(src,anchor,format($patch$
 result:=CASE WHEN %1$I.preview_companion_booking_bonus_delta(b.id) IS NULL THEN result
   ELSE result||jsonb_build_object('companionBookingBonusMinutesDelta',%1$I.preview_companion_booking_bonus_delta(b.id)) END;
 IF coalesce((result->>'companionBookingBonusMinutesDelta')::integer,0)<>0 THEN
  PERFORM platform_private.require_companion_credit_membership(%3$L);
 END IF;
 %2$s$patch$,p_schema,anchor,p_schema));
  EXECUTE src;
 END LOOP;
END $fn$;
REVOKE ALL ON FUNCTION platform_private.install_companion_booking_settlement(text) FROM PUBLIC,anon,authenticated,service_role;

DO $rollout$
DECLARE s text; src text;
BEGIN
 -- Keep the root wrapper's explicit current-merchant authorization contract
 -- complete, including this distinct companion-only correction delta.
 SELECT pg_get_functiondef('public.platform_root_native_completed_booking_correct(text,text,uuid,timestamptz,text,text,jsonb,boolean,jsonb,integer)'::regprocedure) INTO STRICT src;
 src:=platform_private.friend_booking_bonus_replace_once(src,
  $a$or coalesce((solved->>'friendBookingBonusMinutesDelta')::integer,0)<>0))$a$,
  $a$or coalesce((solved->>'friendBookingBonusMinutesDelta')::integer,0)<>0
       or coalesce((solved->>'companionBookingBonusMinutesDelta')::integer,0)<>0))$a$);
 EXECUTE src;
 FOR s IN SELECT runtime_schema FROM platform_private.tenants WHERE runtime_schema IS NOT NULL LOOP
  PERFORM platform_private.install_companion_booking_settlement(s);
 END LOOP;
END $rollout$;
ALTER FUNCTION public.platform_provision_business(uuid) RENAME TO platform_provision_before_companion_settlement;
REVOKE ALL ON FUNCTION public.platform_provision_before_companion_settlement(uuid) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.platform_provision_business(p_tenant_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE s text;
BEGIN
 PERFORM public.platform_provision_before_companion_settlement(p_tenant_id);
 SELECT runtime_schema INTO STRICT s FROM platform_private.tenants WHERE id=p_tenant_id;
 PERFORM platform_private.install_companion_booking_settlement(s);
END $fn$;
REVOKE ALL ON FUNCTION public.platform_provision_business(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_provision_business(uuid) TO service_role;
NOTIFY pgrst,'reload schema';

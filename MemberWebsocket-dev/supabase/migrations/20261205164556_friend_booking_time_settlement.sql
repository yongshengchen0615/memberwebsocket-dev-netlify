-- New friend-time awards only: existing delegation reward tables and all
-- historical settlements are untouched. Credit rows preserve the completion
-- rate so a later tier change cannot change the accounting for this booking.
CREATE FUNCTION platform_private.post_friend_booking_time_credit()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $credit$
DECLARE r record; s text:=TG_TABLE_SCHEMA; marker text; rate integer; minutes integer; delta bigint:=0;
BEGIN
 IF TG_OP<>'INSERT' OR s !~ '^business_[a-f0-9]{32}$' THEN RAISE EXCEPTION 'FRIEND_SCHEMA_INVALID'; END IF;
 IF TG_TABLE_NAME='booking_completion_settlements' THEN
   IF NOT EXISTS(SELECT 1 FROM platform_private.tenants t
     WHERE t.runtime_schema=s AND t.status='active'
       AND (t.expires_at IS NULL OR t.expires_at>statement_timestamp())
       AND t.features->'membership'='true'::jsonb AND t.features->'booking'='true'::jsonb
       AND t.entitlements->'membershipTierEnabled' IS DISTINCT FROM 'false'::jsonb)
   THEN RETURN NULL; END IF;
   EXECUTE format('SELECT 1 FROM %I.membership_tier_settings WHERE friend_booking_bonus_percent>0 LIMIT 1',s) INTO marker;
   IF marker IS NULL THEN RETURN NULL; END IF;
   FOR r IN EXECUTE format($query$
     SELECT a.id AS friend_id
     FROM %1$I.bookings o
     JOIN %1$I.members b ON b.id=o.member_id
     JOIN %1$I.member_friendships f ON b.id IN (f.member_a,f.member_b)
     JOIN %1$I.members a ON a.id=f.requested_by
     WHERE o.id=$1 AND o.member_id=$2 AND o.status IN ('confirmed','completed')
       AND o.request_id ~ '^BOOK-[A-Za-z0-9-]{8,95}$'
       AND o.service_recipient_member_id IS NULL
       AND f.status='accepted' AND f.updated_at<=o.created_at AND a.id<>b.id
       AND a.is_test_account=b.is_test_account
       AND b.status='active' AND b.membership_status='active'
       AND a.status='active' AND a.membership_status='active'
       AND %1$I.has_current_membership_terms_consent(a.id)
       AND %1$I.has_current_membership_terms_consent(b.id)
     ORDER BY a.id
     FOR NO KEY UPDATE OF a NOWAIT
   $query$,s) USING NEW.booking_id,NEW.member_id
   LOOP
     -- Existing settlement locks its booking member first. Never wait for a
     -- recommender here (that member may be settling a reciprocal booking).
     -- Resolve the tier in a separate query after acquiring the member lock.
     EXECUTE format($tier$
       SELECT friend_booking_bonus_percent FROM %1$I.membership_tier_settings
        WHERE tier_key=%1$I.current_tier_key($1)
     $tier$,s) INTO rate USING r.friend_id;
     IF coalesce(rate,0)<=0 THEN CONTINUE; END IF;
     minutes:=floor(greatest(NEW.service_minutes,0)::numeric*rate/100)::integer;
     -- Preserve positive-rate attribution even when initially no minutes post.
     EXECUTE format($record$
       INSERT INTO %I.friend_booking_service_credits(booking_id,recommender_id,bonus_percent,credited_minutes)
        VALUES($1,$2,$3,$4) ON CONFLICT(booking_id,recommender_id) DO NOTHING RETURNING recommender_id::text
     $record$,s) INTO marker USING NEW.booking_id,r.friend_id,rate,minutes;
     IF marker IS NULL OR minutes=0 THEN CONTINUE; END IF;
     EXECUTE format($post$
       INSERT INTO %1$I.service_time_entries(entry_id,member_id,minutes,note,created_by,request_id)
       VALUES(%1$I.new_public_id('SE'),$1,$2,'好友完成預約服務時數加成',$3,$4)
     $post$,s) USING r.friend_id,minutes,NEW.completed_by,
       'friend-service:'||NEW.booking_id::text||':'||r.friend_id::text;
   END LOOP;
 ELSIF TG_TABLE_NAME='booking_completion_adjustments' THEN
   IF NOT (NEW.result ? 'friendBookingBonusMinutesDelta') THEN RETURN NULL; END IF;
   FOR r IN EXECUTE format($query$
      SELECT recommender_id,credited_minutes,
        (floor($2::numeric*bonus_percent/100))::integer AS next_minutes
      FROM %I.friend_booking_service_credits WHERE booking_id=$1 ORDER BY recommender_id FOR UPDATE
   $query$,s) USING NEW.booking_id,(NEW.after_settlement->>'serviceMinutes')::integer
   LOOP
     IF r.next_minutes=r.credited_minutes THEN CONTINUE; END IF;
     -- Corrections also change the recommender’s tier input.
     EXECUTE format('SELECT 1 FROM %I.members WHERE id=$1 FOR NO KEY UPDATE NOWAIT',s) USING r.recommender_id;
     delta:=delta+r.next_minutes-r.credited_minutes;
     EXECUTE format($post$
       INSERT INTO %1$I.service_time_entries(entry_id,member_id,minutes,note,created_by,request_id,entry_kind)
       VALUES(%1$I.new_public_id('SE'),$1,$2,'好友預約服務時數更正',$3,$4,'adjustment')
     $post$,s) USING r.recommender_id,r.next_minutes-r.credited_minutes,NEW.actor,
       'friend-service-adjustment:'||NEW.id::text||':'||r.recommender_id::text;
     EXECUTE format('UPDATE %I.friend_booking_service_credits SET credited_minutes=$3 WHERE booking_id=$1 AND recommender_id=$2',s)
       USING NEW.booking_id,r.recommender_id,r.next_minutes;
   END LOOP;
   IF delta IS DISTINCT FROM (NEW.result->>'friendBookingBonusMinutesDelta')::bigint THEN
     RAISE EXCEPTION 'CORRECTION_PREVIEW_STALE';
   END IF;
 ELSE
   RAISE EXCEPTION 'FRIEND_CREDIT_TABLE_INVALID';
 END IF;
 RETURN NULL;
EXCEPTION WHEN lock_not_available THEN
 RAISE EXCEPTION 'BOOKING_CONFLICT: FRIEND_BOOKING_BONUS_BUSY';
END $credit$;
REVOKE ALL ON FUNCTION platform_private.post_friend_booking_time_credit() FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION platform_private.install_friend_booking_time_settlement(p_schema text)
RETURNS void LANGUAGE plpgsql SET search_path='' AS $install$
DECLARE src text; anchor constant text:=' if not p_apply then raise sqlstate ''ZX001''; end if;';
BEGIN
 IF p_schema IS NULL OR p_schema !~ '^business_[a-f0-9]{32}$'
   OR NOT EXISTS(SELECT 1 FROM platform_private.tenants WHERE runtime_schema=p_schema)
 THEN RAISE EXCEPTION 'FRIEND_SCHEMA_INVALID'; END IF;
 EXECUTE format($ddl$
  CREATE TABLE IF NOT EXISTS %1$I.friend_booking_service_credits (
    booking_id uuid NOT NULL REFERENCES %1$I.booking_completion_settlements(booking_id) ON DELETE CASCADE,
    recommender_id uuid NOT NULL REFERENCES %1$I.members(id) ON DELETE CASCADE,
    bonus_percent integer NOT NULL CHECK (bonus_percent BETWEEN 1 AND 100),
    credited_minutes integer NOT NULL CHECK (credited_minutes>=0),
    PRIMARY KEY(booking_id,recommender_id)
  );
  CREATE INDEX IF NOT EXISTS friend_booking_service_credits_recommender_idx ON %1$I.friend_booking_service_credits(recommender_id);
  ALTER TABLE %1$I.friend_booking_service_credits ENABLE ROW LEVEL SECURITY;
  REVOKE ALL ON TABLE %1$I.friend_booking_service_credits FROM PUBLIC,anon,authenticated,service_role;
  CREATE OR REPLACE FUNCTION %1$I.preview_friend_booking_bonus_delta(p_booking uuid,p_minutes integer)
   RETURNS bigint LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $preview$
    SELECT sum(floor(greatest($2,0)::numeric*bonus_percent/100)::integer-credited_minutes)
      FROM %1$I.friend_booking_service_credits WHERE booking_id=$1
   $preview$;
  REVOKE ALL ON FUNCTION %1$I.preview_friend_booking_bonus_delta(uuid,integer) FROM PUBLIC,anon,authenticated;
  GRANT EXECUTE ON FUNCTION %1$I.preview_friend_booking_bonus_delta(uuid,integer) TO service_role;
  DROP TRIGGER IF EXISTS friend_booking_time_credit ON %1$I.booking_completion_settlements;
  CREATE TRIGGER friend_booking_time_credit AFTER INSERT ON %1$I.booking_completion_settlements
   FOR EACH ROW EXECUTE FUNCTION platform_private.post_friend_booking_time_credit();
  DROP TRIGGER IF EXISTS friend_booking_time_credit_adjust ON %1$I.booking_completion_adjustments;
  CREATE TRIGGER friend_booking_time_credit_adjust AFTER INSERT ON %1$I.booking_completion_adjustments
   FOR EACH ROW EXECUTE FUNCTION platform_private.post_friend_booking_time_credit();
 $ddl$,p_schema);
 SELECT pg_get_functiondef(to_regprocedure(format('%I.correct_completed_booking_request(uuid,timestamptz,text,text,text,jsonb,boolean,jsonb)',p_schema))) INTO src;
 IF src IS NULL THEN RAISE EXCEPTION 'FRIEND_BOOKING_CORRECTION_CONTRACT_MISSING'; END IF;
 IF strpos(src,'friendBookingBonusMinutesDelta')=0 THEN
  src:=platform_private.friend_booking_bonus_replace_once(src,' entry_request text; delegated boolean;',
   ' entry_request text; delegated boolean; friend_bonus_delta bigint;');
  src:=platform_private.friend_booking_bonus_replace_once(src,anchor,format($projection$
 friend_bonus_delta:=%1$I.preview_friend_booking_bonus_delta(b.id,(after_value->>'serviceMinutes')::integer);
 if friend_bonus_delta is not null then
  result:=result||jsonb_build_object('friendBookingBonusMinutesDelta',friend_bonus_delta);
 end if;
 %2$s$projection$,p_schema,anchor));
  EXECUTE src;
 END IF;
END $install$;
REVOKE ALL ON FUNCTION platform_private.install_friend_booking_time_settlement(text) FROM PUBLIC,anon,authenticated,service_role;

DO $rollout$
DECLARE s text;
BEGIN
 FOR s IN SELECT runtime_schema FROM platform_private.tenants WHERE runtime_schema IS NOT NULL ORDER BY runtime_schema
 LOOP
  PERFORM platform_private.install_friend_booking_time_settlement(s);
 END LOOP;
END $rollout$;

ALTER FUNCTION public.platform_provision_business(uuid) RENAME TO platform_provision_before_friend_time_settlement;
REVOKE ALL ON FUNCTION public.platform_provision_before_friend_time_settlement(uuid) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.platform_provision_business(p_tenant_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $provision$
DECLARE s text;
BEGIN
 PERFORM public.platform_provision_before_friend_time_settlement(p_tenant_id);
 SELECT runtime_schema INTO STRICT s FROM platform_private.tenants WHERE id=p_tenant_id;
 PERFORM platform_private.install_friend_booking_time_settlement(s);
END $provision$;
REVOKE ALL ON FUNCTION public.platform_provision_business(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_provision_business(uuid) TO service_role;
NOTIFY pgrst,'reload schema';

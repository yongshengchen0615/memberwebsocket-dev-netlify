-- #505: independently settle the actual linked friends who use another
-- configured activity-exclusive technician. Keep the original canonical
-- settlement row and freeze each additional recipient in its existing
-- correction context; never turn a companion's service into the owner's.
CREATE FUNCTION platform_private.booking_activity_exclusive_additional_awards(p_schema text,p_booking uuid,p_actor text,p_result jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE owner_id uuid; base_id uuid; ids uuid[]; candidate record; linked record; context jsonb; award jsonb;
 allocations jsonb:='[]'; details jsonb; card record; points_row record; minutes integer; request_id text:='booking-complete:'||p_booking::text;
BEGIN
 IF p_schema IS NULL OR p_schema !~ '^business_[0-9a-f]{32}$' OR NOT EXISTS(
  SELECT 1 FROM platform_private.tenants t WHERE t.runtime_schema=p_schema
   AND p_schema=('business_'||replace(t.id::text,'-','')))
 THEN RAISE EXCEPTION 'INVALID_BOOKING_COMPANION'; END IF;
 EXECUTE format($q$SELECT b.member_id,cfg.primary_technician_ids
  FROM %1$I.bookings b JOIN %1$I.booking_settings cfg ON cfg.id=1
  WHERE b.id=$1 AND b.service_recipient_member_id IS NULL$q$,p_schema) INTO owner_id,ids USING p_booking;
 IF owner_id IS NULL OR coalesce(cardinality(ids),0)<2 THEN RETURN p_result; END IF;
 base_id:=(p_result->>'serviceRecipientMemberId')::uuid;
 FOR candidate IN EXECUTE format($q$SELECT p.id,p.friend_member_id,p.technician_id FROM %I.booking_participants p
  WHERE p.booking_id=$1 AND p.position>1 AND p.companion_selected AND p.friend_member_id IS NOT NULL
    AND p.friend_member_id<>$2 AND p.friend_member_id IS DISTINCT FROM $3 AND p.technician_id=ANY($4)
  ORDER BY p.friend_member_id,p.id$q$,p_schema) USING p_booking,owner_id,base_id,ids
 LOOP
  SELECT * INTO linked FROM platform_private.companion_primary_recipient(p_schema,p_booking,owner_id,candidate.technician_id,true);
  IF linked.eligible IS DISTINCT FROM true OR linked.friend_id IS DISTINCT FROM candidate.friend_member_id
    OR linked.participant_id IS DISTINCT FROM candidate.id THEN CONTINUE; END IF;
  -- The canonical base already locked these members in UUID order, and
  -- the existing helper rechecks relationship/consent under a NOWAIT lock.
  EXECUTE format('SELECT %I.booking_reward_context($1)',p_schema) INTO context USING candidate.technician_id;
  context:=context||jsonb_build_object('companionRewardParticipantId',candidate.id);
  EXECUTE format('SELECT %I.calculate_corrected_booking_settlement($1,$2)',p_schema)
    INTO award USING p_booking,context;
  minutes:=coalesce((award->>'serviceMinutes')::integer,0);
  SELECT coalesce(jsonb_agg(r ORDER BY r->>'serviceTypeId'),'[]'::jsonb) INTO details
   FROM jsonb_array_elements(coalesce(award->'rewards','[]'::jsonb)) r WHERE (r->>'points')::integer>0;
  allocations:=allocations||jsonb_build_array(jsonb_build_object('memberId',candidate.friend_member_id,
    'participantId',candidate.id,'context',context,'serviceMinutes',minutes,'rewards',details));
 END LOOP;
 IF jsonb_array_length(allocations)=0 THEN RETURN p_result; END IF;
 -- Require current merchant features before awarding any additional
 -- ledger; keep point balance, ticket issuance and completion atomic.
 PERFORM platform_private.require_companion_credit_membership(p_schema);
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(allocations) a
  WHERE jsonb_array_length(a->'rewards')>0) AND NOT EXISTS(
   SELECT 1 FROM platform_private.tenants t WHERE t.runtime_schema=p_schema AND t.features->'points'='true'::jsonb)
 THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;
 -- Keep original base lock order; acquire every additional card together
 -- in UUID order without waiting, so conflicting grants roll back instead
 -- of leaving a partially settled group or creating a lock-order cycle.
 EXECUTE format($q$SELECT 1 FROM %I.point_cards pc WHERE pc.id IN (
  SELECT (r->>'pointCardId')::uuid FROM jsonb_array_elements($1) a
   CROSS JOIN LATERAL jsonb_array_elements(a->'rewards') r) ORDER BY pc.id FOR UPDATE NOWAIT$q$,p_schema) USING allocations;
 FOR context IN SELECT a FROM jsonb_array_elements(allocations) a ORDER BY a->>'memberId' LOOP
  base_id:=(context->>'memberId')::uuid;minutes:=(context->>'serviceMinutes')::integer;
  IF minutes>0 THEN
   EXECUTE format($q$INSERT INTO %1$I.service_time_entries(entry_id,member_id,minutes,note,created_by,request_id)
    VALUES(%1$I.new_public_id('SE'),$1,$2,'預約完成自動加入服務時間（活動專屬技師項目）',$3,$4)$q$,p_schema)
    USING base_id,minutes,p_actor,request_id;
  END IF;
  FOR points_row IN SELECT (r->>'pointCardId')::uuid card_id,sum((r->>'points')::integer)::integer amount
   FROM jsonb_array_elements(context->'rewards') r GROUP BY 1 ORDER BY 1 LOOP
   EXECUTE format('SELECT * FROM %I.point_cards WHERE id=$1',p_schema) INTO card USING points_row.card_id;
   IF card.id IS NULL OR card.status<>'active' OR (card.expiry_mode<>'unlimited'
     AND (card.expires_on IS NULL OR card.expires_on<(clock_timestamp() at time zone 'Asia/Taipei')::date))
   THEN RAISE EXCEPTION 'BOOKING_REWARD_POINT_CARD_UNAVAILABLE'; END IF;
   EXECUTE format($q$INSERT INTO %1$I.point_entries(entry_id,member_id,point_card_id,amount,note,created_by,request_id,entry_type,reference_type,reference_id)
    VALUES(%1$I.new_public_id('PE'),$1,$2,$3,'預約完成自動集點（活動專屬技師項目）',$4,$5,'grant','booking',$6)$q$,p_schema)
    USING base_id,points_row.card_id,points_row.amount,p_actor,request_id,p_booking::text;
   EXECUTE format($q$INSERT INTO %1$I.point_balances(member_id,point_card_id,stamps,updated_at)
    VALUES($1,$2,$3,now()) ON CONFLICT(member_id,point_card_id) DO UPDATE
    SET stamps=%1$I.point_balances.stamps+excluded.stamps,updated_at=now()$q$,p_schema)
    USING base_id,points_row.card_id,points_row.amount;
   EXECUTE format('SELECT %I.issue_eligible_point_tickets($1,$2)',p_schema) USING base_id,points_row.card_id;
  END LOOP;
 END LOOP;
 EXECUTE format($q$UPDATE %I.booking_completion_settlements SET correction_context=correction_context||
   jsonb_build_object('additionalNormalRecipients',$2) WHERE booking_id=$1$q$,p_schema) USING p_booking,allocations;
 SELECT coalesce(jsonb_agg(a-'context' ORDER BY a->>'memberId'),'[]'::jsonb) INTO details FROM jsonb_array_elements(allocations) a;
 RETURN p_result||jsonb_build_object('additionalNormalRewards',details);
EXCEPTION WHEN lock_not_available THEN RAISE EXCEPTION 'BOOKING_CONFLICT';
END;
$fn$;
REVOKE ALL ON FUNCTION platform_private.booking_activity_exclusive_additional_awards(text,uuid,text,jsonb)
 FROM PUBLIC,anon,authenticated,service_role;

-- Canonical correction's existing inner subtransaction invokes this helper
-- for both preview and apply, so any denied/stale/replayed correction has
-- exactly the same all-or-none semantics as the primary normal recipient.
CREATE FUNCTION platform_private.booking_activity_exclusive_correct_additional_awards(
 p_schema text,p_booking uuid,p_actor text,p_reason text,p_request text,p_context jsonb,p_result jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE frozen jsonb; initial jsonb; old_group jsonb; new_group jsonb:='[]'; allocation jsonb; old_award jsonb; new_award jsonb;
 before_member jsonb; old_rewards jsonb; new_rewards jsonb; member_id uuid; card record; card_id uuid; old_total integer; new_total integer;
 delta integer; balance integer; total_minutes bigint; point_deltas jsonb:='[]'; entry_request text:='booking-adjust:'||p_booking::text||':'||p_request;
BEGIN
 IF p_schema IS NULL OR p_schema !~ '^business_[0-9a-f]{32}$' OR NOT EXISTS(
  SELECT 1 FROM platform_private.tenants t WHERE t.runtime_schema=p_schema
   AND p_schema=('business_'||replace(t.id::text,'-','')))
 THEN RAISE EXCEPTION 'INVALID_BOOKING_COMPANION'; END IF;
 frozen:=coalesce(p_context->'additionalNormalRecipients','[]'::jsonb);
 IF jsonb_array_length(frozen)=0 THEN RETURN p_result; END IF;
 SELECT coalesce(jsonb_agg(a-'context' ORDER BY a->>'memberId'),'[]'::jsonb) INTO initial FROM jsonb_array_elements(frozen) a;
 old_group:=coalesce(p_result#>'{before,additionalNormalRewards}',initial);
 FOR allocation IN SELECT a FROM jsonb_array_elements(frozen) a ORDER BY a->>'memberId' LOOP
  SELECT a INTO old_award FROM jsonb_array_elements(old_group) a WHERE a->>'memberId'=allocation->>'memberId';
  IF old_award IS NULL THEN RAISE EXCEPTION 'CORRECTION_CONTEXT_REQUIRED'; END IF;
  EXECUTE format('SELECT %I.calculate_corrected_booking_settlement($1,$2)',p_schema)
   INTO new_award USING p_booking,allocation->'context';
  new_group:=new_group||jsonb_build_array(jsonb_build_object('memberId',allocation->'memberId',
   'participantId',allocation->'participantId','serviceMinutes',new_award->'serviceMinutes','rewards',new_award->'rewards'));
 END LOOP;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(old_group||new_group) a WHERE (a->>'serviceMinutes')::integer<>0)
 THEN PERFORM platform_private.require_companion_credit_membership(p_schema); END IF;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(old_group||new_group) a
   CROSS JOIN LATERAL jsonb_array_elements(a->'rewards') r WHERE (r->>'points')::integer<>0)
  AND NOT EXISTS(SELECT 1 FROM platform_private.tenants t WHERE t.runtime_schema=p_schema AND t.features->'points'='true'::jsonb)
 THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;
 EXECUTE format($q$SELECT 1 FROM %I.point_cards pc WHERE pc.id IN (
  SELECT (r->>'pointCardId')::uuid FROM jsonb_array_elements($1||$2) a
   CROSS JOIN LATERAL jsonb_array_elements(a->'rewards') r) ORDER BY pc.id FOR UPDATE NOWAIT$q$,p_schema) USING old_group,new_group;
 FOR new_award IN SELECT a FROM jsonb_array_elements(new_group) a ORDER BY a->>'memberId' LOOP
  SELECT a INTO STRICT old_award FROM jsonb_array_elements(old_group) a WHERE a->>'memberId'=new_award->>'memberId';
  member_id:=(new_award->>'memberId')::uuid;
  old_rewards:=old_award->'rewards';new_rewards:=new_award->'rewards';
  FOR card_id IN SELECT DISTINCT (r->>'pointCardId')::uuid FROM jsonb_array_elements(old_rewards||new_rewards) r ORDER BY 1 LOOP
   SELECT coalesce(sum((r->>'points')::integer),0)::integer INTO old_total FROM jsonb_array_elements(old_rewards) r WHERE r->>'pointCardId'=card_id::text;
   SELECT coalesce(sum((r->>'points')::integer),0)::integer INTO new_total FROM jsonb_array_elements(new_rewards) r WHERE r->>'pointCardId'=card_id::text;
   delta:=new_total-old_total;
   IF delta=0 THEN CONTINUE; END IF;
   EXECUTE format('SELECT * FROM %I.point_cards WHERE id=$1',p_schema) INTO card USING card_id;
   IF card.id IS NULL OR (delta>0 AND (card.status<>'active' OR (card.expiry_mode<>'unlimited'
    AND (card.expires_on IS NULL OR card.expires_on<(clock_timestamp() at time zone 'Asia/Taipei')::date))))
   THEN RAISE EXCEPTION 'BOOKING_REWARD_POINT_CARD_UNAVAILABLE'; END IF;
   EXECUTE format('SELECT stamps FROM %I.point_balances WHERE member_id=$1 AND point_card_id=$2 FOR UPDATE',p_schema)
    INTO balance USING member_id,card_id;
   IF coalesce(balance,0)+delta<0 THEN RAISE EXCEPTION 'INSUFFICIENT_POINTS'; END IF;
   EXECUTE format($q$INSERT INTO %1$I.point_entries(entry_id,member_id,point_card_id,amount,note,created_by,request_id,entry_type,reference_type,reference_id)
    VALUES(%1$I.new_public_id('PE'),$1,$2,$3,$4,$5,$6,'adjustment','booking',$7)$q$,p_schema)
    USING member_id,card_id,delta,p_reason,p_actor,entry_request,p_booking::text;
   EXECUTE format($q$INSERT INTO %I.point_balances(member_id,point_card_id,stamps)
    VALUES($1,$2,$3) ON CONFLICT(member_id,point_card_id) DO UPDATE SET stamps=excluded.stamps,updated_at=now()$q$,p_schema)
    USING member_id,card_id,coalesce(balance,0)+delta;
   IF delta>0 THEN EXECUTE format('SELECT %I.issue_eligible_point_tickets($1,$2)',p_schema) USING member_id,card_id; END IF;
   point_deltas:=point_deltas||jsonb_build_array(jsonb_build_object('memberId',member_id,'pointCardId',card_id,'cardTitle',card.title,'delta',delta));
  END LOOP;
  delta:=(new_award->>'serviceMinutes')::integer-(old_award->>'serviceMinutes')::integer;
  IF delta<>0 THEN
   EXECUTE format('SELECT coalesce(sum(minutes),0)::bigint FROM %I.service_time_entries WHERE member_id=$1',p_schema)
    INTO total_minutes USING member_id;
   IF total_minutes+delta<0 THEN RAISE EXCEPTION 'INVALID_SERVICE_TIME_BALANCE'; END IF;
   EXECUTE format($q$INSERT INTO %1$I.service_time_entries(entry_id,member_id,minutes,note,created_by,request_id,entry_kind)
    VALUES(%1$I.new_public_id('SE'),$1,$2,$3,$4,$5,'adjustment')$q$,p_schema)
    USING member_id,delta,p_reason,p_actor,entry_request;
  END IF;
 END LOOP;
 p_result:=jsonb_set(p_result,'{before,additionalNormalRewards}',old_group);
 p_result:=jsonb_set(p_result,'{after,additionalNormalRewards}',new_group);
 RETURN jsonb_set(p_result,'{pointDeltas}',coalesce(p_result->'pointDeltas','[]'::jsonb)||point_deltas);
EXCEPTION WHEN lock_not_available THEN RAISE EXCEPTION 'BOOKING_CONFLICT';
END;
$fn$;
REVOKE ALL ON FUNCTION platform_private.booking_activity_exclusive_correct_additional_awards(text,uuid,text,text,text,jsonb,jsonb)
 FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION platform_private.install_booking_activity_exclusive_multi_recipient(p_schema text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE d text; anchor text; name text;
BEGIN
 IF p_schema IS NULL OR p_schema !~ '^business_[0-9a-f]{32}$' OR NOT EXISTS(
  SELECT 1 FROM platform_private.tenants t WHERE t.runtime_schema=p_schema
   AND p_schema=('business_'||replace(t.id::text,'-','')))
 THEN RAISE EXCEPTION 'INVALID_BOOKING_COMPANION'; END IF;
 d:=pg_get_functiondef(format('%I.complete_booking_with_rewards_base(uuid,timestamptz,text,text)',p_schema)::regprocedure);
 IF strpos(d,'exclusive_multi_recipient_lock')=0 THEN
  anchor:=format('  perform 1 from %I.members where id in(v_actor_member_id,v_recipient_member_id) order by id for update;',p_schema);
  d:=platform_private.friend_booking_bonus_replace_once(d,anchor,format($lock$
  -- exclusive_multi_recipient_lock
  perform 1 from %1$I.members where id in(v_actor_member_id,v_recipient_member_id) OR id IN (
   SELECT p.friend_member_id FROM %1$I.booking_participants p JOIN %1$I.booking_settings cfg ON cfg.id=1
   WHERE p.booking_id=p_booking_id AND p.position>1 AND p.companion_selected
    AND p.technician_id=ANY(cfg.primary_technician_ids) AND cardinality(cfg.primary_technician_ids)>1
    AND v_booking.service_recipient_member_id IS NULL)
   order by id for update;$lock$,p_schema));
  EXECUTE d;
 END IF;
 d:=pg_get_functiondef(format('%I.complete_booking_with_rewards_request(uuid,timestamptz,text,text)',p_schema)::regprocedure);
 IF strpos(d,'booking_activity_exclusive_additional_awards')=0 THEN
  anchor:=$tail$calendar_bonus_details=applied_bonuses
    WHERE booking_id=p_booking_id;$tail$;
  d:=platform_private.friend_booking_bonus_replace_once(d,anchor,
   anchor||format(E'\n    result:=platform_private.booking_activity_exclusive_additional_awards(%L,p_booking_id,p_actor,result);',p_schema));
  EXECUTE d;
 END IF;
 FOREACH name IN ARRAY ARRAY['correct_completed_booking_request','root_correct_completed_booking_request'] LOOP
  d:=pg_get_functiondef(format('%I.%I(uuid,timestamptz,text,text,text,jsonb,boolean,jsonb)',p_schema,name)::regprocedure);
  IF strpos(d,'booking_activity_exclusive_correct_additional_awards')>0 THEN CONTINUE; END IF;
  anchor:=format(' perform 1 from %I.members where id in(recipient,b.member_id) order by id for update;',p_schema);
  d:=platform_private.friend_booking_bonus_replace_once(d,anchor,format($lock$
  perform 1 from %1$I.members where id in(recipient,b.member_id) OR id IN (
   SELECT (a->>'memberId')::uuid FROM jsonb_array_elements(coalesce(original.correction_context->'additionalNormalRecipients','[]'::jsonb)) a)
   order by id for update;$lock$,p_schema));
  anchor:=' if not p_apply then raise sqlstate ''ZX001''; end if;';
  d:=platform_private.friend_booking_bonus_replace_once(d,anchor,format($correct$
  result:=platform_private.booking_activity_exclusive_correct_additional_awards(%1$L,b.id,p_actor,p_reason,p_request_id,context,result);
  before_value:=result->'before'; after_value:=result->'after';
  %2$s$correct$,p_schema,anchor));
  EXECUTE d;
 END LOOP;
END;
$fn$;
REVOKE ALL ON FUNCTION platform_private.install_booking_activity_exclusive_multi_recipient(text)
 FROM PUBLIC,anon,authenticated,service_role;
DO $install$
DECLARE s text;
BEGIN
 FOR s IN SELECT runtime_schema FROM platform_private.tenants WHERE runtime_schema IS NOT NULL ORDER BY runtime_schema LOOP
  PERFORM platform_private.install_booking_activity_exclusive_multi_recipient(s);
 END LOOP;
END;
$install$;
ALTER FUNCTION public.platform_provision_business(uuid) RENAME TO platform_provision_before_exclusive_multi_recipient;
REVOKE ALL ON FUNCTION public.platform_provision_before_exclusive_multi_recipient(uuid)
 FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.platform_provision_business(p_tenant_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE s text;
BEGIN
 PERFORM public.platform_provision_before_exclusive_multi_recipient(p_tenant_id);
 SELECT runtime_schema INTO STRICT s FROM platform_private.tenants WHERE id=p_tenant_id;
 PERFORM platform_private.install_booking_activity_exclusive_multi_recipient(s);
END;
$fn$;
REVOKE ALL ON FUNCTION public.platform_provision_business(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_provision_business(uuid) TO service_role;
NOTIFY pgrst,'reload schema';

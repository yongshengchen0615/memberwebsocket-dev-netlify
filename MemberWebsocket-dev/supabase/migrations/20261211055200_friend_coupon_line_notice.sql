-- Enqueue LINE notification only for a new coupon issued by friend acceptance.
-- The existing provisioner invokes this installer for every future merchant.
CREATE OR REPLACE FUNCTION platform_private.install_member_friend_accept_rewards(p_schema text)
RETURNS void LANGUAGE plpgsql SET search_path='' AS $install$
BEGIN
 IF p_schema IS NULL OR p_schema !~ '^business_[a-f0-9]{32}$'
    OR NOT EXISTS(SELECT 1 FROM platform_private.tenants WHERE runtime_schema=p_schema)
 THEN RAISE EXCEPTION 'FRIEND_SCHEMA_INVALID'; END IF;
 EXECUTE format($ddl$
  CREATE OR REPLACE FUNCTION %1$I.member_friend_accept(p_actor text,p_friend_code text)
  RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $accept$
  DECLARE actor %1$I.members; requester %1$I.members; accepted jsonb; v_relation uuid; reward jsonb;
  BEGIN
    PERFORM 1 FROM platform_private.tenants
     WHERE runtime_schema=%2$L AND status='active' AND features->'membership'='true'::jsonb
       AND (expires_at IS NULL OR expires_at>statement_timestamp()) FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'MEMBERSHIP_REQUIRED'; END IF;
    SELECT * INTO actor FROM %1$I.members WHERE line_user_id=p_actor
      AND status='active' AND membership_status='active';
    IF NOT FOUND THEN RAISE EXCEPTION 'MEMBERSHIP_REQUIRED'; END IF;
    IF NOT %1$I.has_current_membership_terms_consent(actor.id) THEN RAISE EXCEPTION 'TERMS_RECONSENT_REQUIRED'; END IF;
    SELECT * INTO requester FROM %1$I.members WHERE member_code=upper(btrim(p_friend_code))
      AND status='active' AND membership_status='active' AND is_test_account=actor.is_test_account;
    IF NOT FOUND THEN RAISE EXCEPTION 'FRIEND_NOT_FOUND'; END IF;
    accepted:=%1$I.member_friend_action(p_actor,'accept',requester.member_code);

    -- The established friend RPC took the ordered pair lock. Confirm the
    -- orientation again because a prior acceptance replay can be called by
    -- either party; never issue to the opposite side or expose its result.
    SELECT id INTO v_relation FROM %1$I.member_friendships
     WHERE member_a=least(actor.id,requester.id) AND member_b=greatest(actor.id,requester.id)
       AND requested_by=requester.id AND status='accepted';
    IF NOT FOUND OR NOT platform_private.activity_ticket_type_enabled(%2$L,'referral')
       OR NOT EXISTS(SELECT 1 FROM platform_private.tenants WHERE runtime_schema=%2$L AND features->'events'='true'::jsonb)
    THEN RETURN accepted; END IF;
    IF coalesce(actor.invite_code,'') !~ '^[A-F0-9]{10}$' THEN RETURN accepted; END IF;
    BEGIN
     -- Pre-lock deterministically and fail retryably rather than wait against
     -- another issuer that already holds one member. Expected campaign rule
     -- rejections roll back only the coupon attempt, not the friendship.
     PERFORM id FROM %1$I.members WHERE id IN (actor.id,requester.id) ORDER BY id FOR UPDATE NOWAIT;
     IF NOT EXISTS(SELECT 1 FROM %1$I.members m WHERE m.id=requester.id AND
       m.status='active' AND m.membership_status='active' AND m.is_test_account=actor.is_test_account)
       OR NOT EXISTS(SELECT 1 FROM %1$I.members m WHERE m.id=actor.id AND m.status='active'
       AND m.membership_status='active' AND m.invite_code=actor.invite_code AND m.is_test_account=actor.is_test_account)
       OR NOT %1$I.has_current_membership_terms_consent(requester.id)
     THEN RETURN accepted; END IF;
     reward:=%1$I.bind_member_referral(requester.line_user_id,actor.invite_code,'FRIEND-ACCEPT-'||v_relation::text||'-'||requester.id::text);
    EXCEPTION WHEN raise_exception THEN
     IF SQLERRM NOT IN ('REFERRAL_REWARD_UNAVAILABLE','REFERRAL_REWARD_TEMPLATE_MISSING',
        'REFERRAL_REWARD_NOT_ELIGIBLE','REFERRAL_REWARD_SOLD_OUT','REFERRAL_ALREADY_BOUND',
        'REFERRAL_CYCLE_NOT_ALLOWED','REFERRAL_WINDOW_CLOSED','EVENT_TICKET_TYPE_DISABLED')
     THEN RAISE; END IF;
    END;

    IF reward->'alreadyApplied'='false'::jsonb AND reward->>'rewardStatus'='issued'
       AND requester.is_test_account IS FALSE AND requester.line_user_id ~ '^U[0-9a-f]{32}$'
    THEN
     BEGIN
      -- Queue the server-generated new claim only. The worker sends after commit
      -- on the membership channel; a replay cannot enqueue an old claim.
      INSERT INTO %1$I.scheduled_grant_messages(
       schedule_id,request_id,member_id,line_user_id,scheduled_for,message_text,status,created_by
      )
      SELECT 'FRIEND-COUPON-'||c.claim_id,'FRIEND-COUPON-'||c.claim_id,
       requester.id,requester.line_user_id,now(),
       '你已獲得好友券「'||left(c.ticket_title,200)||'」。'
       ||CASE WHEN t.ends_on IS NOT NULL THEN E'\n使用期限：'||to_char(t.ends_on,'YYYY/MM/DD') ELSE '' END
       ||E'\n請到活動票券查看。','pending','friend-coupon-automation'
      FROM %1$I.event_ticket_claims c
      JOIN %1$I.event_tickets t ON t.id=c.event_ticket_id
      WHERE c.claim_id=reward->>'rewardClaimId' AND c.member_id=requester.id
        AND c.ticket_type='referral' AND c.status='claimed'
      ON CONFLICT (request_id) DO NOTHING;
     EXCEPTION WHEN data_exception OR integrity_constraint_violation THEN
      -- A malformed notice is secondary to issuance. Keep low-sensitivity
      -- diagnostic evidence without sending, re-issuing or exposing member data.
      RAISE WARNING 'FRIEND_COUPON_NOTICE_QUEUE_FAILED [%%]', SQLSTATE;
     END;
    END IF;
    RETURN accepted;
  END $accept$;
  REVOKE ALL ON FUNCTION %1$I.member_friend_accept(text,text) FROM PUBLIC,anon,authenticated;
  GRANT EXECUTE ON FUNCTION %1$I.member_friend_accept(text,text) TO service_role;
  CREATE OR REPLACE FUNCTION %1$I.member_friend_referral_coupon_sources(p_member_id uuid)
  RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $source$
    SELECT coalesce(jsonb_object_agg(c.claim_id,
      CASE WHEN nullif(btrim(b.display_name),'') IS NULL THEN '好友' ELSE left(btrim(b.display_name),1)||'○' END
      ||'（'||b.member_code||'）'),'{}'::jsonb)
    FROM %1$I.member_referrals r
    JOIN %1$I.event_ticket_claims c ON c.event_ticket_id=r.reward_event_ticket_id AND c.member_id=r.inviter_member_id
    JOIN %1$I.members b ON b.id=r.invitee_member_id
    WHERE r.inviter_member_id=p_member_id AND r.reward_status='issued'
      AND r.request_id='FRIEND-ACCEPT-'||(
        SELECT f.id::text FROM %1$I.member_friendships f
        WHERE f.member_a=least(r.inviter_member_id,r.invitee_member_id)
          AND f.member_b=greatest(r.inviter_member_id,r.invitee_member_id)
      )||'-'||r.inviter_member_id::text;
  $source$;
  REVOKE ALL ON FUNCTION %1$I.member_friend_referral_coupon_sources(uuid) FROM PUBLIC,anon,authenticated;
  GRANT EXECUTE ON FUNCTION %1$I.member_friend_referral_coupon_sources(uuid) TO service_role;
  -- Releases install SQL before Deno. Keep old workers from claiming this
  -- job kind and sending it as an ordinary grant during the rollout or rollback.
  CREATE OR REPLACE FUNCTION %1$I.claim_due_grant_messages(p_limit integer,p_include_friend_coupon boolean)
  RETURNS SETOF %1$I.scheduled_grant_messages LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $claim$
  BEGIN
    UPDATE %1$I.scheduled_grant_messages
     SET status='pending',scheduled_for=now(),
      last_error=CASE WHEN last_error='' THEN 'dispatcher_timeout' ELSE last_error END,updated_at=now()
     WHERE status='sending' AND updated_at<now()-interval '10 minutes' AND attempt_count<3
      AND (p_include_friend_coupon IS TRUE OR created_by<>'friend-coupon-automation');
    UPDATE %1$I.scheduled_grant_messages
     SET status='failed',last_error=CASE WHEN last_error='' THEN 'max_attempts_reached' ELSE last_error END,updated_at=now()
     WHERE status='sending' AND updated_at<now()-interval '10 minutes' AND attempt_count>=3
      AND (p_include_friend_coupon IS TRUE OR created_by<>'friend-coupon-automation');
    RETURN QUERY WITH candidates AS (
      SELECT id FROM %1$I.scheduled_grant_messages
       WHERE status='pending' AND scheduled_for<=now()
        AND (p_include_friend_coupon IS TRUE OR created_by<>'friend-coupon-automation')
       ORDER BY scheduled_for,created_at FOR UPDATE SKIP LOCKED
       LIMIT greatest(1,least(coalesce(p_limit,20),50))
    )
    UPDATE %1$I.scheduled_grant_messages msg
     SET status='sending',attempt_count=msg.attempt_count+1,updated_at=now()
     FROM candidates WHERE msg.id=candidates.id RETURNING msg.*;
  END $claim$;
  REVOKE ALL ON FUNCTION %1$I.claim_due_grant_messages(integer,boolean) FROM PUBLIC,anon,authenticated;
  GRANT EXECUTE ON FUNCTION %1$I.claim_due_grant_messages(integer,boolean) TO service_role;
  CREATE OR REPLACE FUNCTION %1$I.claim_due_grant_messages(p_limit integer DEFAULT 20)
  RETURNS SETOF %1$I.scheduled_grant_messages LANGUAGE sql SECURITY DEFINER SET search_path='' AS $compat$
    SELECT * FROM %1$I.claim_due_grant_messages(p_limit,false)
  $compat$;
  REVOKE ALL ON FUNCTION %1$I.claim_due_grant_messages(integer) FROM PUBLIC,anon,authenticated;
  GRANT EXECUTE ON FUNCTION %1$I.claim_due_grant_messages(integer) TO service_role;
 $ddl$,p_schema,p_schema);
END $install$;
REVOKE ALL ON FUNCTION platform_private.install_member_friend_accept_rewards(text) FROM PUBLIC,anon,authenticated,service_role;

DO $rollout$
DECLARE s text;
BEGIN
 FOR s IN SELECT runtime_schema FROM platform_private.tenants
   WHERE runtime_schema IS NOT NULL ORDER BY runtime_schema
 LOOP
  PERFORM platform_private.install_member_friend_accept_rewards(s);
 END LOOP;
END $rollout$;

NOTIFY pgrst,'reload schema';

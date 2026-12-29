-- Only the accepting member can complete the pending handshake. Coupon
-- issuance reuses the existing referral campaign, limits and attribution.
CREATE FUNCTION platform_private.install_member_friend_accept_rewards(p_schema text)
RETURNS void LANGUAGE plpgsql SET search_path='' AS $install$
BEGIN
 IF p_schema IS NULL OR p_schema !~ '^business_[a-f0-9]{32}$'
    OR NOT EXISTS(SELECT 1 FROM platform_private.tenants WHERE runtime_schema=p_schema)
 THEN RAISE EXCEPTION 'FRIEND_SCHEMA_INVALID'; END IF;
 EXECUTE format($ddl$
  CREATE OR REPLACE FUNCTION %1$I.member_friend_accept(p_actor text,p_friend_code text)
  RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $accept$
  DECLARE actor %1$I.members; requester %1$I.members; accepted jsonb; v_relation uuid;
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
     PERFORM %1$I.bind_member_referral(requester.line_user_id,actor.invite_code,'FRIEND-ACCEPT-'||v_relation::text||'-'||requester.id::text);
    EXCEPTION WHEN raise_exception THEN
     IF SQLERRM NOT IN ('REFERRAL_REWARD_UNAVAILABLE','REFERRAL_REWARD_TEMPLATE_MISSING',
        'REFERRAL_REWARD_NOT_ELIGIBLE','REFERRAL_REWARD_SOLD_OUT','REFERRAL_ALREADY_BOUND',
        'REFERRAL_CYCLE_NOT_ALLOWED','REFERRAL_WINDOW_CLOSED','EVENT_TICKET_TYPE_DISABLED')
     THEN RAISE; END IF;
    END;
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

ALTER FUNCTION public.platform_provision_business(uuid) RENAME TO platform_provision_before_friend_accept_rewards;
REVOKE ALL ON FUNCTION public.platform_provision_before_friend_accept_rewards(uuid) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.platform_provision_business(p_tenant_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $provision$
DECLARE s text;
BEGIN
 PERFORM public.platform_provision_before_friend_accept_rewards(p_tenant_id);
 SELECT runtime_schema INTO STRICT s FROM platform_private.tenants WHERE id=p_tenant_id;
 PERFORM platform_private.install_member_friend_accept_rewards(s);
END $provision$;
REVOKE ALL ON FUNCTION public.platform_provision_business(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_provision_business(uuid) TO service_role;
NOTIFY pgrst,'reload schema';

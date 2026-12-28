-- #449. No backfill or public operation. Run in the verified consent /
-- friendship transaction, behind the existing private off-by-default gate.
-- Freeze the intended channel at issuance. A later route change or disabled
-- account must not redirect a retry to a different official account.
CREATE FUNCTION platform_private.membership_reward_channel(t platform_private.tenants)
RETURNS text LANGUAGE plpgsql STABLE SET search_path='' AS $route$
DECLARE m jsonb:=t.module_line->'membership'; n jsonb:=m#>'{notifications,member}'; channel text;
BEGIN
 IF jsonb_typeof(t.module_line)<>'object' OR jsonb_typeof(m)<>'object'
    OR jsonb_typeof(m->'notifications')<>'object' OR jsonb_typeof(n)<>'object' THEN RETURN NULL; END IF;
 IF n->>'mode'='custom' AND jsonb_typeof(n->'channelId')='string' THEN
  SELECT r.channel_id INTO channel FROM platform_private.module_notification_routes r
   WHERE r.tenant_id=t.id AND r.feature='membership' AND r.purpose='member' AND r.mode='custom'
     AND r.verified_at<=now() AND r.channel_id=n->>'channelId';
 ELSIF (n IS NULL OR (n->>'mode'='inherit' AND coalesce(n->'channelId','null'::jsonb)='null'::jsonb))
   AND (CASE WHEN m IS NULL THEN t.credentials_configured ELSE m->'credentialsConfigured'='true'::jsonb END) THEN
  IF jsonb_typeof(coalesce(m->'line',t.line_config)->'messagingChannelId')='string' THEN
   channel:=coalesce(m->'line',t.line_config)->>'messagingChannelId';
  END IF;
 END IF;
 IF channel ~ '^[0-9]{5,30}$' THEN RETURN channel; END IF;
 RETURN NULL;
END $route$;
REVOKE ALL ON FUNCTION platform_private.membership_reward_channel(platform_private.tenants) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION platform_private.apply_membership_reward_first_event(
 p_tenant_id uuid,p_event_key text,p_audit_id text
) RETURNS void LANGUAGE plpgsql SET search_path='' AS $apply$
DECLARE
 ev platform_private.membership_reward_first_events; t platform_private.tenants;
 setting platform_private.membership_reward_settings; card record; m record;
 recipient_line text; matched int:=0; new_receipt uuid:=gen_random_uuid(); entry uuid;
 card_pk uuid; label text; note text; request_id text:='MEMBERSHIP-REWARD-'||new_receipt;
 channel text;
BEGIN
 IF NOT platform_private.membership_reward_fulfillment_enabled() THEN RETURN; END IF;
 SELECT * INTO ev FROM platform_private.membership_reward_first_events
  WHERE tenant_id=p_tenant_id AND event_key=p_event_key AND audit_id=p_audit_id
    AND transition_xid=pg_current_xact_id() AND phase='closed' AND eligible FOR UPDATE;
 IF NOT FOUND OR EXISTS(SELECT 1 FROM platform_private.membership_reward_receipts
  WHERE tenant_id=p_tenant_id AND event_key=p_event_key) THEN RETURN; END IF;
 SELECT * INTO t FROM platform_private.tenants WHERE id=p_tenant_id AND status='active'
  AND runtime_schema='business_'||replace(p_tenant_id::text,'-','') AND features->'membership'='true'::jsonb FOR SHARE;
 IF NOT FOUND THEN RETURN; END IF;
 SELECT * INTO setting FROM platform_private.membership_reward_settings
  WHERE tenant_id=p_tenant_id AND source=ev.source AND version=ev.settings_version AND enabled FOR SHARE;
 IF NOT FOUND THEN RETURN; END IF;

 -- Match the friendship grant lock order. Never wait on a second member
 -- while holding the first. A conflicting write rolls back the transition.
 FOR m IN EXECUTE format($members$
  SELECT id,line_user_id FROM %1$I.members WHERE id IN ($1,$2) AND membership_status='active'
   AND status='active' AND is_test_account=$3 AND %1$I.has_current_membership_terms_consent(id)
   ORDER BY id FOR UPDATE NOWAIT
  $members$,t.runtime_schema) USING ev.recipient_id,ev.actor_id,ev.is_test_account LOOP
  matched:=matched+1;
  IF m.id=ev.recipient_id THEN recipient_line:=m.line_user_id; END IF;
 END LOOP;
 IF recipient_line IS NULL OR matched<>(CASE WHEN ev.source='membership_join' THEN 1 ELSE 2 END) THEN RETURN; END IF;
 IF setting.point_amount IS NOT NULL THEN
  IF t.features->'points' IS DISTINCT FROM 'true'::jsonb THEN RETURN; END IF;
  -- Allow independent members to earn on the same card concurrently.
  -- Block changes of status or expiry until this receipt is committed.
  EXECUTE format('SELECT id,title,status,expiry_mode,expires_on FROM %I.point_cards WHERE card_id=$1 FOR SHARE NOWAIT',t.runtime_schema)
   INTO card USING setting.card_id;
  IF card.status IS DISTINCT FROM 'active' OR (card.expiry_mode='unlimited' OR
     (card.expiry_mode='date' AND isfinite(card.expires_on) AND
      card.expires_on>=(clock_timestamp() AT TIME ZONE 'Asia/Taipei')::date)) IS DISTINCT FROM true THEN RETURN; END IF;
  card_pk:=card.id; label:=card.title;
 END IF;
 IF t.expires_at<=clock_timestamp() THEN RETURN; END IF;
 note:=CASE WHEN ev.source='membership_join' THEN '入會獎勵' ELSE '好友邀請獎勵' END;
 IF card_pk IS NOT NULL THEN
  EXECUTE format($points$
   INSERT INTO %1$I.point_entries(entry_id,member_id,point_card_id,amount,note,created_by,request_id,entry_type)
    VALUES(%1$I.new_public_id('PE'),$1,$2,$3,$4,'membership-reward-automation',$5,'grant') RETURNING id
   $points$,t.runtime_schema) INTO STRICT entry USING ev.recipient_id,card_pk,setting.point_amount,note,request_id;
  EXECUTE format($balance$
   INSERT INTO %1$I.point_balances(member_id,point_card_id,stamps,updated_at) VALUES($1,$2,$3,now())
    ON CONFLICT(member_id,point_card_id) DO UPDATE SET stamps=%1$I.point_balances.stamps+excluded.stamps,updated_at=now()
   $balance$,t.runtime_schema) USING ev.recipient_id,card_pk,setting.point_amount;
  EXECUTE format('SELECT %I.issue_eligible_point_tickets($1,$2)',t.runtime_schema) USING ev.recipient_id,card_pk;
 ELSE
  EXECUTE format($time$
   INSERT INTO %1$I.service_time_entries(entry_id,member_id,minutes,note,created_by,request_id)
    VALUES(%1$I.new_public_id('SE'),$1,$2,$3,'membership-reward-automation',$4) RETURNING id
   $time$,t.runtime_schema) INTO STRICT entry USING ev.recipient_id,setting.service_minutes,note,request_id;
 END IF;
 INSERT INTO platform_private.membership_reward_receipts
  (tenant_id,event_key,receipt,source,settings_version,member_id,entry_id,point_card_id,card_title,points,service_minutes)
  VALUES(t.id,ev.event_key,new_receipt,ev.source,setting.version,ev.recipient_id,entry,card_pk,label,setting.point_amount,setting.service_minutes);
 IF ev.is_test_account IS FALSE AND recipient_line ~ '^U[0-9a-f]{32}$' THEN
  channel:=platform_private.membership_reward_channel(t);
  IF channel IS NOT NULL THEN
   INSERT INTO platform_private.membership_reward_notices(tenant_id,receipt,line_user_id,channel_id)
    VALUES(t.id,new_receipt,recipient_line,channel);
  END IF;
 END IF;
 -- Existing point/time ledger triggers already notify every affected scope.
 -- Retain SQLSTATE 55P03 for the established bounded friend-accept retry.
END $apply$;
REVOKE ALL ON FUNCTION platform_private.apply_membership_reward_first_event(uuid,text,text)
 FROM PUBLIC,anon,authenticated,service_role;

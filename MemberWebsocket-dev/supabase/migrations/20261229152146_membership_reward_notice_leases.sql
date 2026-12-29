-- #449. No schedule or enablement is installed. No existing work, including
-- legacy grant notices, may enter this dispatch path. Only a newly inserted
-- notice inside an explicitly authorized tenant epoch is claimable.
CREATE TABLE platform_private.membership_reward_dispatch_epochs(
 tenant_id uuid PRIMARY KEY REFERENCES platform_private.tenants(id) ON DELETE CASCADE,
 epoch uuid NOT NULL DEFAULT gen_random_uuid()
);
ALTER TABLE platform_private.membership_reward_dispatch_epochs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE platform_private.membership_reward_dispatch_epochs FROM PUBLIC,anon,authenticated,service_role;
ALTER TABLE platform_private.membership_reward_notices ADD COLUMN epoch_id uuid;
-- Keep earlier epochs out of every queue scan. The two cleanup ranges
-- are ordered by deadline, independent of the number of live pending jobs.
-- Missing leases and exhausted attempts sort before any real deadline.
DROP INDEX platform_private.membership_reward_notices_ready;
CREATE INDEX membership_reward_notices_ready ON platform_private.membership_reward_notices(tenant_id,epoch_id,scheduled_for,receipt)
 WHERE epoch_id IS NOT NULL AND status='pending' AND attempt_count<3;
CREATE INDEX membership_reward_notices_leases ON platform_private.membership_reward_notices
 (tenant_id,epoch_id,coalesce(lease_until,'-infinity'::timestamptz),receipt)
 WHERE epoch_id IS NOT NULL AND status='sending';
CREATE INDEX membership_reward_notices_cutoffs ON platform_private.membership_reward_notices
 (tenant_id,epoch_id,(CASE WHEN attempt_count>=3 THEN '-infinity'::timestamptz ELSE retry_until END),receipt)
 WHERE epoch_id IS NOT NULL AND status='pending';
CREATE FUNCTION platform_private.stamp_membership_reward_notice()
RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $stamp$
BEGIN
 SELECT epoch INTO NEW.epoch_id FROM platform_private.membership_reward_dispatch_epochs
  WHERE tenant_id=NEW.tenant_id FOR SHARE;
 IF NEW.epoch_id IS NULL THEN NEW.status:='cancelled'; END IF;
 RETURN NEW;
END $stamp$;
REVOKE ALL ON FUNCTION platform_private.stamp_membership_reward_notice() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER membership_reward_notice_epoch BEFORE INSERT ON platform_private.membership_reward_notices
 FOR EACH ROW EXECUTE FUNCTION platform_private.stamp_membership_reward_notice();

-- At or before the 23-hour boundary, a live job must span more than
-- 23 hours plus the 12-second send margin. Keep only these exceptions
-- in the older queue index. Timestamp subtraction uses elapsed time across DST.
CREATE INDEX membership_reward_notices_extended ON platform_private.membership_reward_notices
 (tenant_id,epoch_id,scheduled_for,receipt,retry_until)
 WHERE epoch_id IS NOT NULL AND status='pending' AND attempt_count<3
   AND retry_until - scheduled_for > interval '23 hours 12 seconds';

CREATE FUNCTION public.platform_claim_membership_reward_notices(p_tenant_id uuid,p_limit integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $claim$
DECLARE active_epoch uuid; at_time timestamptz; claims jsonb;
BEGIN
 IF p_tenant_id IS NULL OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 4
 THEN RAISE EXCEPTION 'INVALID_MEMBERSHIP_REWARD_SCOPE'; END IF;
 IF NOT platform_private.membership_reward_fulfillment_enabled() THEN RETURN '[]'::jsonb; END IF;
 SELECT e.epoch INTO active_epoch FROM platform_private.membership_reward_dispatch_epochs e
  JOIN platform_private.tenants t ON t.id=e.tenant_id
  WHERE e.tenant_id=p_tenant_id AND t.status='active' AND t.features->'membership'='true'::jsonb
    AND (t.expires_at IS NULL OR t.expires_at>clock_timestamp())
    AND t.runtime_schema='business_'||replace(t.id::text,'-','') FOR SHARE OF e,t;
 IF NOT FOUND THEN RETURN '[]'::jsonb; END IF;
 at_time:=clock_timestamp();
 -- An expired lease is not evidence that a provider never received the
 -- request. Quarantine it. Never re-lease or mutate a previous epoch.
 WITH expired AS (
   WITH lapsed AS (
     SELECT j.receipt FROM platform_private.membership_reward_notices j
      WHERE j.tenant_id=p_tenant_id AND j.epoch_id=active_epoch AND j.status='sending'
        AND coalesce(j.lease_until,'-infinity'::timestamptz)<=at_time
      ORDER BY coalesce(j.lease_until,'-infinity'::timestamptz),j.receipt LIMIT 20 FOR UPDATE SKIP LOCKED
   ), exhausted AS (
     SELECT j.receipt FROM platform_private.membership_reward_notices j
      WHERE j.tenant_id=p_tenant_id AND j.epoch_id=active_epoch AND j.status='pending'
        AND (CASE WHEN j.attempt_count>=3 THEN '-infinity'::timestamptz ELSE j.retry_until END)<=at_time+interval '12 seconds'
      ORDER BY CASE WHEN j.attempt_count>=3 THEN '-infinity'::timestamptz ELSE j.retry_until END,j.receipt
      LIMIT (20-(SELECT count(*) FROM lapsed)) FOR UPDATE SKIP LOCKED
   )
   SELECT receipt FROM lapsed UNION ALL SELECT receipt FROM exhausted
 )
 UPDATE platform_private.membership_reward_notices j SET lease_until=NULL,updated_at=at_time,
  status=CASE WHEN j.attempt_count>0 THEN 'uncertain' ELSE 'cancelled' END
 -- Probe at most 20 primary keys. A join here can hash-scan the entire
 -- tenant again as soon as even one expired receipt was found.
 WHERE j.tenant_id=p_tenant_id AND j.receipt=ANY(ARRAY(SELECT receipt FROM expired));
 -- Claim older exceptions first, then use the remaining budget for
 -- recent work. Both ranges retain FIFO order and the real retry cutoff.
 WITH ready AS (
   WITH older AS (
     SELECT j.receipt FROM platform_private.membership_reward_notices j
      WHERE j.tenant_id=p_tenant_id AND j.epoch_id=active_epoch AND j.status='pending' AND j.attempt_count<3
        AND j.scheduled_for<=at_time-interval '23 hours' AND j.retry_until>at_time+interval '12 seconds'
        AND j.retry_until - j.scheduled_for > interval '23 hours 12 seconds'
      ORDER BY j.scheduled_for,j.receipt LIMIT p_limit FOR UPDATE SKIP LOCKED
   ), recent AS (
     SELECT j.receipt FROM platform_private.membership_reward_notices j
      WHERE j.tenant_id=p_tenant_id AND j.epoch_id=active_epoch AND j.status='pending' AND j.attempt_count<3
        AND j.scheduled_for>at_time-interval '23 hours' AND j.scheduled_for<=at_time
        AND j.retry_until>at_time+interval '12 seconds'
      ORDER BY j.scheduled_for,j.receipt LIMIT (p_limit-(SELECT count(*) FROM older)) FOR UPDATE SKIP LOCKED
   )
   SELECT receipt FROM older UNION ALL SELECT receipt FROM recent
 ), leased AS (
   UPDATE platform_private.membership_reward_notices j SET status='sending',attempt_count=j.attempt_count+1,
      lease_until=at_time+interval '90 seconds',updated_at=at_time
    WHERE j.tenant_id=p_tenant_id AND j.receipt=ANY(ARRAY(SELECT receipt FROM ready))
    RETURNING j.*
 )
 SELECT jsonb_agg(jsonb_build_object('tenantId',l.tenant_id,'memberId',r.member_id,'lineUserId',l.line_user_id,
     'channelId',l.channel_id,'receipt',l.receipt,'attempt',l.attempt_count) ORDER BY l.scheduled_for,l.receipt)
  INTO claims FROM leased l JOIN platform_private.membership_reward_receipts r USING(tenant_id,receipt);
 RETURN coalesce(claims,'[]'::jsonb);
END $claim$;

CREATE FUNCTION public.platform_read_membership_reward_notice(p_tenant_id uuid,p_receipt uuid,p_attempt integer)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $read$
DECLARE t platform_private.tenants; j platform_private.membership_reward_notices;
 r platform_private.membership_reward_receipts; req text; valid boolean; deadline timestamptz;
BEGIN
 -- The post-ledger statement needs a fresh snapshot. Only READ COMMITTED
 -- (also used by PostgreSQL for READ UNCOMMITTED) can provide one here.
 IF current_setting('transaction_isolation') NOT IN ('read committed','read uncommitted')
    OR NOT platform_private.membership_reward_fulfillment_enabled() THEN RETURN NULL; END IF;
 SELECT * INTO t FROM platform_private.tenants WHERE id=p_tenant_id AND status='active'
  AND runtime_schema='business_'||replace(p_tenant_id::text,'-','') AND features->'membership'='true'::jsonb
  AND (expires_at IS NULL OR expires_at>clock_timestamp()+interval '12 seconds');
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT n.* INTO j FROM platform_private.membership_reward_notices n
  JOIN platform_private.membership_reward_dispatch_epochs e ON e.tenant_id=n.tenant_id AND e.epoch=n.epoch_id
  WHERE n.tenant_id=t.id AND n.receipt=p_receipt AND n.status='sending' AND n.attempt_count=p_attempt
   AND n.lease_until>clock_timestamp()+interval '12 seconds' AND n.retry_until>clock_timestamp()+interval '12 seconds';
 IF NOT FOUND OR platform_private.membership_reward_channel(t) IS DISTINCT FROM j.channel_id THEN RETURN NULL; END IF;
 SELECT * INTO r FROM platform_private.membership_reward_receipts WHERE tenant_id=t.id AND receipt=j.receipt;
 IF NOT FOUND THEN RETURN NULL; END IF;
 req:='MEMBERSHIP-REWARD-'||r.receipt;
 -- Validate the immutable entry against the credited ledger, not against a
 -- possibly edited campaign, a caller-supplied amount or a current balance.
 IF r.points IS NOT NULL THEN
  IF t.features->'points' IS DISTINCT FROM 'true'::jsonb THEN RETURN NULL; END IF;
  EXECUTE format($points$
   SELECT EXISTS(SELECT 1 FROM %1$I.point_entries p JOIN %1$I.members m ON m.id=p.member_id
    WHERE p.id=$1 AND p.request_id=$2 AND p.member_id=$3 AND m.line_user_id=$4
     AND m.status='active' AND m.membership_status='active' AND m.is_test_account IS FALSE
     AND p.entry_type='grant' AND p.created_by='membership-reward-automation' AND p.amount=$5 AND p.point_card_id=$6)
  $points$,t.runtime_schema) INTO valid USING r.entry_id,req,r.member_id,j.line_user_id,r.points,r.point_card_id;
 ELSE
  EXECUTE format($time$
   SELECT EXISTS(SELECT 1 FROM %1$I.service_time_entries p JOIN %1$I.members m ON m.id=p.member_id
    WHERE p.id=$1 AND p.request_id=$2 AND p.member_id=$3 AND m.line_user_id=$4
     AND m.status='active' AND m.membership_status='active' AND m.is_test_account IS FALSE
     AND p.created_by='membership-reward-automation' AND p.minutes=$5)
  $time$,t.runtime_schema) INTO valid USING r.entry_id,req,r.member_id,j.line_user_id,r.service_minutes;
 END IF;
 IF valid IS DISTINCT FROM true THEN RETURN NULL; END IF;
 -- Ledger access can wait behind DDL. Re-authorize in one new snapshot,
 -- matching the exact notice and receipt against the evidence just checked.
 -- This also binds the epoch, attempt, recipient, channel and deadlines.
 EXECUTE format($live$
  -- Return the fresh access boundary to the worker. Its earlier tenant
  -- snapshot may have a later expiry, even none. Keep retryUntil distinct.
  SELECT least(n.lease_until,shop.expires_at)
   FROM platform_private.tenants shop
   JOIN platform_private.membership_reward_dispatch_epochs e ON e.tenant_id=shop.id
   JOIN platform_private.membership_reward_notices n ON n.tenant_id=shop.id AND n.epoch_id=e.epoch
   JOIN platform_private.membership_reward_receipts grant_row ON grant_row.tenant_id=shop.id AND grant_row.receipt=n.receipt
   JOIN %I.members m ON m.id=grant_row.member_id AND m.line_user_id=n.line_user_id
   WHERE shop.id=($1).tenant_id AND n.receipt=($1).receipt AND shop.runtime_schema=$3
    AND n IS NOT DISTINCT FROM $1 AND grant_row IS NOT DISTINCT FROM $2
    AND shop.status='active' AND shop.features->'membership'='true'::jsonb
    AND (grant_row.points IS NULL OR shop.features->'points'='true'::jsonb)
    AND m.status='active' AND m.membership_status='active' AND m.is_test_account IS FALSE
    AND platform_private.membership_reward_fulfillment_enabled()
    AND platform_private.membership_reward_channel(shop)=n.channel_id
 $live$,t.runtime_schema) INTO deadline USING j,r,t.runtime_schema;
 IF deadline IS NULL OR least(deadline,j.retry_until)<=clock_timestamp()+interval '12 seconds' THEN RETURN NULL; END IF;
 RETURN jsonb_build_object(
  'member',jsonb_build_object('id',r.member_id,'tenant_id',t.id,'status','active','membership_status','active',
    'is_test_account',false,'line_user_id',j.line_user_id),
  'job',jsonb_build_object('tenant_id',t.id,'id',j.receipt,'receipt',j.receipt,'request_id',req,'schedule_id',req,
   'status',j.status,'attempt_count',j.attempt_count,'member_id',r.member_id,'line_user_id',j.line_user_id,
   'created_by','membership-reward-automation'),
  'grant',jsonb_build_object('tenant_id',t.id,'member_id',r.member_id,'request_id',req,'source',r.source,
   'points',r.points,'service_minutes',r.service_minutes,'card_title',r.card_title),
  'channelId',j.channel_id,'leaseUntil',deadline,'retryUntil',j.retry_until);
END $read$;

CREATE FUNCTION public.platform_finish_membership_reward_notice(
 p_tenant_id uuid,p_receipt uuid,p_attempt integer,p_result text
) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $finish$
DECLARE at_time timestamptz; held_until timestamptz; cutoff timestamptz; recorded text;
BEGIN
 IF p_result IS NULL OR p_result NOT IN ('sent','retry','uncertain','cancelled','failed')
    OR p_attempt IS NULL OR p_attempt NOT BETWEEN 1 AND 3 THEN RETURN NULL; END IF;
 -- Preserve an authorized in-flight outcome even when future work pauses.
 -- A waiting finisher must validate the locked attempt against the clock
 -- after the wait, never against the time at which it started waiting.
 SELECT j.lease_until,j.retry_until INTO held_until,cutoff FROM platform_private.membership_reward_notices j
  WHERE j.tenant_id=p_tenant_id AND j.receipt=p_receipt AND j.status='sending'
    AND j.attempt_count=p_attempt AND j.epoch_id IS NOT NULL FOR UPDATE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 at_time:=clock_timestamp();
 IF held_until IS NULL OR held_until<=at_time THEN RETURN NULL; END IF;
 -- A one-minute retry must still leave the next attempt its 12-second margin.
 recorded:=CASE WHEN p_result<>'retry' THEN p_result
   WHEN p_attempt>=3 OR cutoff<=at_time+interval '72 seconds' THEN 'uncertain' ELSE 'pending' END;
 UPDATE platform_private.membership_reward_notices j SET lease_until=NULL,updated_at=at_time,status=recorded,
   scheduled_for=CASE WHEN recorded='pending' THEN at_time+interval '1 minute' ELSE j.scheduled_for END
  WHERE j.tenant_id=p_tenant_id AND j.receipt=p_receipt AND j.status='sending' AND j.attempt_count=p_attempt
  RETURNING j.status INTO recorded;
 RETURN CASE WHEN recorded='pending' THEN 'retry' ELSE recorded END;
END $finish$;
REVOKE ALL ON FUNCTION public.platform_claim_membership_reward_notices(uuid,integer),
 public.platform_read_membership_reward_notice(uuid,uuid,integer),
 public.platform_finish_membership_reward_notice(uuid,uuid,integer,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_claim_membership_reward_notices(uuid,integer),
 public.platform_read_membership_reward_notice(uuid,uuid,integer),
 public.platform_finish_membership_reward_notice(uuid,uuid,integer,text) TO service_role;

-- #449. Only events observed from creation can qualify. No scan/backfill,
-- job, grant, historical claim or change to existing coupon routines.
CREATE TABLE platform_private.membership_reward_first_events (
 tenant_id uuid NOT NULL REFERENCES platform_private.tenants(id) ON DELETE CASCADE,
 event_key text NOT NULL,
 source text NOT NULL CHECK(source IN ('membership_join','referral')),
 origin_id uuid NOT NULL,
 actor_id uuid NOT NULL,
 recipient_id uuid NOT NULL,
 phase text NOT NULL CHECK(phase IN ('pending','observed','closed')),
 transition_xid xid8,
 occurred_at timestamptz,
 settings_version integer CHECK(settings_version>0),
 audit_id text,
 is_test_account boolean,
 eligible boolean NOT NULL DEFAULT false,
 PRIMARY KEY(tenant_id,event_key),
 UNIQUE(tenant_id,audit_id),
 CHECK(NOT eligible OR (phase='closed' AND audit_id IS NOT NULL AND settings_version IS NOT NULL
       AND is_test_account IS NOT NULL AND transition_xid IS NOT NULL AND occurred_at IS NOT NULL)),
 CHECK(CASE WHEN source='membership_join'
        THEN actor_id=recipient_id AND event_key='membership_join:'||recipient_id::text
        ELSE actor_id<>recipient_id AND event_key='referral:'||least(actor_id,recipient_id)::text||':'||greatest(actor_id,recipient_id)::text END)
);
CREATE INDEX membership_reward_event_actor ON platform_private.membership_reward_first_events(tenant_id,actor_id);
CREATE INDEX membership_reward_event_recipient ON platform_private.membership_reward_first_events(tenant_id,recipient_id);
ALTER TABLE platform_private.membership_reward_first_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE platform_private.membership_reward_first_events FROM PUBLIC,anon,authenticated,service_role;

-- Deleting the invited member removes the pair key (including the UUID),
-- not the inviter's own award. Deleting a recipient clears their receipts
-- and private notices even if a pair was removed earlier.
CREATE TABLE platform_private.membership_reward_receipts(
 tenant_id uuid NOT NULL,
 event_key text,
 receipt uuid NOT NULL DEFAULT gen_random_uuid(),
 source text NOT NULL CHECK(source IN ('membership_join','referral')),
 settings_version integer NOT NULL CHECK(settings_version>0),
 member_id uuid NOT NULL,
 entry_id uuid NOT NULL,
 point_card_id uuid,
 card_title text,
 points smallint CHECK(points BETWEEN 1 AND 100),
 service_minutes smallint CHECK(service_minutes BETWEEN 1 AND 1440),
 credited_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant_id,receipt),
 UNIQUE(tenant_id,event_key),
 UNIQUE(tenant_id,entry_id),
 FOREIGN KEY(tenant_id,event_key) REFERENCES platform_private.membership_reward_first_events(tenant_id,event_key) ON DELETE SET NULL (event_key),
 CHECK(num_nonnulls(points,service_minutes)=1 AND (points IS NULL)=(point_card_id IS NULL) AND (points IS NULL)=(card_title IS NULL))
);

CREATE INDEX membership_reward_receipts_member ON platform_private.membership_reward_receipts(tenant_id,member_id);

-- Keep existing grant workers and their historical queues entirely separate.
-- Receipt UUID is also the immutable provider retry key across attempts.
CREATE TABLE platform_private.membership_reward_notices(
 tenant_id uuid NOT NULL,
 receipt uuid NOT NULL,
 line_user_id text NOT NULL CHECK(line_user_id ~ '^U[0-9a-f]{32}$'),
 channel_id text NOT NULL CHECK(channel_id ~ '^[0-9]{5,30}$'),
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','sending','sent','cancelled','failed','uncertain')),
 attempt_count smallint NOT NULL DEFAULT 0 CHECK(attempt_count BETWEEN 0 AND 3),
 scheduled_for timestamptz NOT NULL DEFAULT clock_timestamp(),
 lease_until timestamptz,
 retry_until timestamptz NOT NULL DEFAULT clock_timestamp()+interval '23 hours',
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant_id,receipt),
 FOREIGN KEY(tenant_id,receipt) REFERENCES platform_private.membership_reward_receipts(tenant_id,receipt) ON DELETE CASCADE
);
CREATE INDEX membership_reward_notices_ready ON platform_private.membership_reward_notices(tenant_id,scheduled_for,receipt)
 WHERE status IN ('pending','sending');
ALTER TABLE platform_private.membership_reward_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_private.membership_reward_notices ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE platform_private.membership_reward_receipts,platform_private.membership_reward_notices
 FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION platform_private.membership_reward_fulfillment_enabled()
RETURNS boolean LANGUAGE sql STABLE SET search_path='' AS $$SELECT false$$;
-- Future fulfillment must recheck tenant, key, audit, eligible closed state,
-- settings version and pg_current_xact_id(). This boundary has no worker.
CREATE FUNCTION platform_private.apply_membership_reward_first_event(
 p_tenant_id uuid,p_event_key text,p_audit_id text
) RETURNS void LANGUAGE plpgsql SET search_path='' AS $$BEGIN RETURN; END$$;
REVOKE ALL ON FUNCTION platform_private.membership_reward_fulfillment_enabled(),
 platform_private.apply_membership_reward_first_event(uuid,text,text) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION platform_private.observe_membership_reward_transition()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $observe$
DECLARE
 shop uuid:=TG_ARGV[0]::uuid; k text; kind text; actor uuid; recipient uuid; valid boolean; revision integer;
BEGIN
 IF TG_TABLE_SCHEMA IS DISTINCT FROM 'business_'||replace(shop::text,'-','')
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_BUSINESS_SCHEMA'; END IF;
 IF TG_TABLE_NAME='members' THEN
  IF TG_OP='DELETE' THEN
   DELETE FROM platform_private.membership_reward_receipts WHERE tenant_id=shop AND member_id=OLD.id;
   DELETE FROM platform_private.membership_reward_first_events
    WHERE tenant_id=shop AND (actor_id=OLD.id OR recipient_id=OLD.id);
   RETURN NULL;
  END IF;
  kind:='membership_join'; actor:=NEW.id; recipient:=NEW.id; k:=kind||':'||NEW.id;
  IF TG_OP='UPDATE' THEN
   valid:=OLD.id=NEW.id AND OLD.membership_status='pending' AND OLD.joined_at IS NULL
     AND NEW.status='active' AND NEW.joined_at=transaction_timestamp();
  END IF;
 ELSIF TG_TABLE_NAME='member_friendships' THEN
  kind:='referral'; k:=kind||':'||least(NEW.member_a,NEW.member_b)||':'||greatest(NEW.member_a,NEW.member_b);
  recipient:=NEW.requested_by;
  actor:=CASE WHEN recipient=NEW.member_a THEN NEW.member_b ELSE NEW.member_a END;
  IF TG_OP='UPDATE' THEN
   valid:=OLD.status='pending' AND OLD.id=NEW.id AND OLD.requested_by=NEW.requested_by
     AND OLD.member_a=NEW.member_a AND OLD.member_b=NEW.member_b AND NEW.updated_at=transaction_timestamp();
  END IF;
 ELSE RAISE EXCEPTION 'PLATFORM_INVALID_BUSINESS_SCHEMA';
 END IF;
 IF TG_OP='INSERT' THEN
  -- Only a physical INSERT opens a pair. Removing and re-adding either way
  -- uses ON CONFLICT UPDATE on the same unique pair, even for two old members.
  INSERT INTO platform_private.membership_reward_first_events(tenant_id,event_key,source,origin_id,actor_id,recipient_id,phase)
   VALUES(shop,k,kind,NEW.id,actor,recipient,'pending') ON CONFLICT(tenant_id,event_key) DO NOTHING;
  RETURN NULL;
 END IF;
 IF valid AND platform_private.membership_reward_fulfillment_enabled() THEN
  SELECT version INTO revision FROM platform_private.membership_reward_settings
   WHERE tenant_id=shop AND source=kind AND enabled;
 END IF;
 -- A transition consumes the opportunity even if disabled. An observation
 -- with missing proof can never be closed by an audit in another transaction.
 UPDATE platform_private.membership_reward_first_events
 SET phase=CASE WHEN valid THEN 'observed' ELSE 'closed' END,
     transition_xid=pg_current_xact_id(),occurred_at=transaction_timestamp(),
     actor_id=actor,recipient_id=recipient,settings_version=revision
 WHERE tenant_id=shop AND event_key=k AND phase='pending' AND origin_id=NEW.id;
 RETURN NULL;
END $observe$;
REVOKE ALL ON FUNCTION platform_private.observe_membership_reward_transition() FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION platform_private.prove_membership_reward_transition()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $prove$
DECLARE
 shop uuid:=TG_ARGV[0]::uuid; actor uuid; recipient uuid; k text; valid boolean; test_member boolean; allowed boolean:=false;
 ev platform_private.membership_reward_first_events;
BEGIN
 IF TG_TABLE_SCHEMA IS DISTINCT FROM 'business_'||replace(shop::text,'-','') OR TG_TABLE_NAME<>'audit_logs'
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_BUSINESS_SCHEMA'; END IF;
 IF NEW.created_at IS DISTINCT FROM transaction_timestamp() OR NEW.target_id IS NULL
    OR NEW.target_id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
 THEN RETURN NULL; END IF;
 recipient:=NEW.target_id::uuid;
 IF NEW.action='MEMBERSHIP_JOIN_CONSENT' THEN
  -- The actor and recipient must be the same member. Resolve the audit
  -- identity in the consent query below, avoiding a second member lookup.
  actor:=recipient;
  k:='membership_join:'||recipient;
 ELSE
  EXECUTE format('SELECT id,is_test_account FROM %I.members WHERE line_user_id=$1
    AND status=''active'' AND membership_status=''active''',TG_TABLE_SCHEMA)
    INTO actor,test_member USING NEW.actor_line_user_id;
  IF actor IS NULL OR test_member IS NULL THEN RETURN NULL; END IF;
  k:='referral:'||least(actor,recipient)||':'||greatest(actor,recipient);
 END IF;
 SELECT * INTO ev FROM platform_private.membership_reward_first_events
  WHERE tenant_id=shop AND event_key=k AND phase='observed' AND transition_xid=pg_current_xact_id()
    AND actor_id=actor AND recipient_id=recipient;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF ev.source='membership_join' THEN
  EXECUTE format($proof$
   SELECT true,m.is_test_account FROM %1$I.members m
    JOIN %1$I.membership_consents c ON c.member_id=m.id
    JOIN %1$I.membership_terms tr ON tr.id=c.terms_id
    WHERE m.id=$1 AND m.line_user_id=$6 AND m.status='active' AND m.membership_status='active'
      AND m.joined_at=$2 AND c.accepted_at=$2 AND c.result='accepted'
      AND tr.id::text=$3 AND tr.version=$4 AND tr.scope=$5 AND tr.required
      AND (tr.scope='production' OR (m.is_test_account AND tr.scope='e2e' AND tr.e2e_member_id=m.id))
      AND tr.status='active' AND tr.effective_at<=$2
  $proof$,TG_TABLE_SCHEMA) INTO valid,test_member USING actor,NEW.created_at,NEW.detail->>'termsId',
    NEW.detail->>'version',NEW.detail->>'scope',NEW.actor_line_user_id;
 ELSE
  EXECUTE format($proof$
   SELECT EXISTS(SELECT 1 FROM %1$I.member_friendships f
    JOIN %1$I.members m ON m.id=f.requested_by
    WHERE f.id=$1 AND f.status='accepted' AND f.updated_at=$2 AND f.requested_by=$3
      AND f.member_a=least($3,$4) AND f.member_b=greatest($3,$4)
      AND m.status='active' AND m.membership_status='active' AND m.is_test_account=$5)
  $proof$,TG_TABLE_SCHEMA) INTO valid USING ev.origin_id,NEW.created_at,recipient,actor,test_member;
 END IF;
 IF valid IS DISTINCT FROM true OR test_member IS NULL THEN RETURN NULL; END IF;
 IF ev.settings_version IS NOT NULL AND platform_private.membership_reward_fulfillment_enabled() THEN
  PERFORM 1 FROM platform_private.tenants t
   JOIN platform_private.membership_reward_settings r ON r.tenant_id=t.id
   WHERE t.id=shop AND t.runtime_schema=TG_TABLE_SCHEMA AND t.status='active'
    AND (t.expires_at IS NULL OR t.expires_at>clock_timestamp()) AND t.features->'membership'='true'::jsonb
    AND r.source=ev.source AND r.version=ev.settings_version AND r.enabled
    AND (r.card_id IS NULL OR t.features->'points'='true'::jsonb)
   FOR SHARE OF t,r;
  allowed:=FOUND;
 END IF;
 UPDATE platform_private.membership_reward_first_events SET phase='closed',audit_id=NEW.audit_id,eligible=allowed,is_test_account=test_member
  WHERE tenant_id=shop AND event_key=k AND phase='observed' AND transition_xid=pg_current_xact_id();
 IF FOUND AND allowed THEN
  PERFORM platform_private.apply_membership_reward_first_event(shop,k,NEW.audit_id);
 END IF;
 RETURN NULL;
END $prove$;
REVOKE ALL ON FUNCTION platform_private.prove_membership_reward_transition() FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION platform_private.install_membership_reward_first_events(shop uuid,s text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $install$
BEGIN
 IF shop IS NULL OR s IS DISTINCT FROM 'business_'||replace(shop::text,'-','')
    OR NOT EXISTS(SELECT FROM platform_private.tenants WHERE id=shop AND runtime_schema=s)
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_BUSINESS_SCHEMA'; END IF;
 -- The handlers observe the actual transitions and audit INSERTs. All
 -- service-role RPC signatures, grants and the two coupon paths are untouched.
 EXECUTE format($ddl$
  CREATE OR REPLACE TRIGGER membership_reward_join_pending AFTER INSERT ON %1$I.members
    FOR EACH ROW WHEN (NEW.membership_status='pending' AND NEW.joined_at IS NULL)
    EXECUTE FUNCTION platform_private.observe_membership_reward_transition(%2$L);
  CREATE OR REPLACE TRIGGER membership_reward_join_observed AFTER UPDATE OF membership_status ON %1$I.members
    FOR EACH ROW WHEN (NEW.membership_status='active' AND OLD.membership_status IS DISTINCT FROM NEW.membership_status)
    EXECUTE FUNCTION platform_private.observe_membership_reward_transition(%2$L);
  CREATE OR REPLACE TRIGGER membership_reward_member_removed AFTER DELETE ON %1$I.members
    FOR EACH ROW EXECUTE FUNCTION platform_private.observe_membership_reward_transition(%2$L);
  CREATE OR REPLACE TRIGGER membership_reward_friend_pending AFTER INSERT ON %1$I.member_friendships
    FOR EACH ROW WHEN (NEW.status='pending')
    EXECUTE FUNCTION platform_private.observe_membership_reward_transition(%2$L);
  CREATE OR REPLACE TRIGGER membership_reward_friend_observed AFTER UPDATE OF status ON %1$I.member_friendships
    FOR EACH ROW WHEN (NEW.status='accepted' AND OLD.status IS DISTINCT FROM NEW.status)
    EXECUTE FUNCTION platform_private.observe_membership_reward_transition(%2$L);
  CREATE OR REPLACE TRIGGER membership_reward_audit AFTER INSERT ON %1$I.audit_logs
    FOR EACH ROW WHEN (NEW.action IN ('MEMBERSHIP_JOIN_CONSENT','FRIEND_ACCEPT')
      AND NEW.actor_role='member' AND NEW.target_type='member' AND NEW.result='success')
    EXECUTE FUNCTION platform_private.prove_membership_reward_transition(%2$L);
 $ddl$,s,shop);
END $install$;
REVOKE ALL ON FUNCTION platform_private.install_membership_reward_first_events(uuid,text)
 FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION platform_private.provision_membership_reward_first_events()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $provision$
BEGIN
 IF NEW.runtime_schema IS NOT NULL AND (TG_OP='INSERT' OR NEW.runtime_schema IS DISTINCT FROM OLD.runtime_schema) THEN
  PERFORM platform_private.install_membership_reward_first_events(NEW.id,NEW.runtime_schema);
 END IF;
 RETURN NULL;
END $provision$;
REVOKE ALL ON FUNCTION platform_private.provision_membership_reward_first_events() FROM PUBLIC,anon,authenticated,service_role;

DO $rollout$
DECLARE t record;
BEGIN
 LOCK TABLE platform_private.tenants IN SHARE ROW EXCLUSIVE MODE;
 FOR t IN SELECT id,runtime_schema FROM platform_private.tenants WHERE runtime_schema IS NOT NULL ORDER BY runtime_schema LOOP
  PERFORM platform_private.install_membership_reward_first_events(t.id,t.runtime_schema);
 END LOOP;
 CREATE TRIGGER zzzz_membership_reward_first_events AFTER INSERT OR UPDATE OF runtime_schema
  ON platform_private.tenants FOR EACH ROW EXECUTE FUNCTION platform_private.provision_membership_reward_first_events();
END $rollout$;

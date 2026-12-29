-- Inactivity is an additional restriction, not a credential. The gateway must
-- verify the actor, current merchant, role and LINE channel before every call.
-- Keep old deadlines terminal even if root later lengthens the configured limit.
CREATE TABLE platform_private.portal_idle_sessions (
 key_hash text PRIMARY KEY CHECK(key_hash~'^[a-f0-9]{64}$'),
 tenant_id uuid NOT NULL REFERENCES platform_private.tenants(id) ON DELETE CASCADE,
 portal_role text NOT NULL CHECK(portal_role IN ('member','technician','admin','frontdesk','sharedFrontdesk')),
 actor_hash text NOT NULL CHECK(actor_hash~'^[a-f0-9]{64}$'),
 channel_id text NOT NULL CHECK(channel_id~'^[0-9]{5,30}$'),
 last_activity_at timestamptz NOT NULL,
 deadline_at timestamptz NOT NULL,
 ended_at timestamptz,
 CHECK(deadline_at>=last_activity_at)
);
ALTER TABLE platform_private.portal_idle_sessions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON platform_private.portal_idle_sessions FROM PUBLIC,anon,authenticated,service_role;
CREATE INDEX portal_idle_sessions_deadline_idx ON platform_private.portal_idle_sessions(deadline_at);
CREATE INDEX portal_idle_sessions_active_tenant_idx ON platform_private.portal_idle_sessions(tenant_id) WHERE ended_at IS NULL;
-- This trigger runs inside the same root policy CAS transaction. Persist the
-- shorter deadline even if no browser visits during the shorter-policy window.
CREATE FUNCTION platform_private.shorten_portal_idle_sessions()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE checked_at timestamptz:=clock_timestamp();
BEGIN
 UPDATE platform_private.portal_idle_sessions s
 SET deadline_at=s.last_activity_at+make_interval(mins=>coalesce((NEW.policy->>s.portal_role)::integer,
   CASE s.portal_role WHEN 'member' THEN 15 WHEN 'frontdesk' THEN 30 WHEN 'sharedFrontdesk' THEN 30 ELSE NULL END)),
     ended_at=CASE WHEN s.last_activity_at+make_interval(mins=>coalesce((NEW.policy->>s.portal_role)::integer,
   CASE s.portal_role WHEN 'member' THEN 15 WHEN 'frontdesk' THEN 30 WHEN 'sharedFrontdesk' THEN 30 ELSE NULL END))<=checked_at THEN checked_at END
 WHERE s.tenant_id=NEW.tenant_id AND s.ended_at IS NULL
   AND s.deadline_at>s.last_activity_at+make_interval(mins=>coalesce((NEW.policy->>s.portal_role)::integer,
   CASE s.portal_role WHEN 'member' THEN 15 WHEN 'frontdesk' THEN 30 WHEN 'sharedFrontdesk' THEN 30 ELSE NULL END));
 RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION platform_private.shorten_portal_idle_sessions() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER portal_idle_policy_shorten_sessions AFTER INSERT OR UPDATE OF policy ON platform_private.portal_idle_policies
 FOR EACH ROW EXECUTE FUNCTION platform_private.shorten_portal_idle_sessions();
CREATE FUNCTION public.platform_portal_idle_session(p_tenant_id uuid,p_role text,p_actor text,p_channel text,p_key_hash text,p_operation text)
RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE caller_hash text; configured_minutes integer; checked_at timestamptz:=clock_timestamp(); current_session platform_private.portal_idle_sessions;
BEGIN
 IF p_role IS NULL OR p_role NOT IN ('member','technician','admin','frontdesk','sharedFrontdesk')
  OR coalesce(p_actor,'')!~'^U[0-9a-f]{32}$' OR coalesce(p_channel,'')!~'^[0-9]{5,30}$'
  OR coalesce(p_key_hash,'')!~'^[a-f0-9]{64}$' OR p_operation IS NULL OR p_operation NOT IN ('begin','check','touch','end')
  OR NOT EXISTS(SELECT 1 FROM platform_private.tenants WHERE id=p_tenant_id) THEN RETURN false; END IF;
 PERFORM pg_advisory_xact_lock_shared(hashtextextended('portal-idle-tenant:'||p_tenant_id::text,0));
 checked_at:=clock_timestamp();
 SELECT (policy->>p_role)::integer INTO configured_minutes FROM platform_private.portal_idle_policies WHERE tenant_id=p_tenant_id;
 configured_minutes:=coalesce(configured_minutes,CASE p_role WHEN 'member' THEN 15 WHEN 'frontdesk' THEN 30 WHEN 'sharedFrontdesk' THEN 30 ELSE NULL END);
 caller_hash:=encode(sha256(convert_to('portal-idle:'||p_actor,'UTF8')),'hex');
 IF p_operation='begin' AND configured_minutes IS NOT NULL THEN
  -- Keep only hashed actor/key metadata and a terminal marker. Do not remove
  -- expired keys while the verified provider credential's absolute lifetime
  -- is not bounded by this contract: replaying a former begin must fail.
  INSERT INTO platform_private.portal_idle_sessions(key_hash,tenant_id,portal_role,actor_hash,channel_id,last_activity_at,deadline_at)
   VALUES(p_key_hash,p_tenant_id,p_role,caller_hash,p_channel,checked_at,checked_at+make_interval(mins=>configured_minutes))
   ON CONFLICT DO NOTHING;
  IF FOUND THEN RETURN true; END IF;
  checked_at:=clock_timestamp();
 END IF;
 SELECT * INTO current_session FROM platform_private.portal_idle_sessions WHERE key_hash=p_key_hash;
 IF NOT FOUND THEN
  -- A previously unconfigured admin/technician retains their normal credential
  -- validity; a role with an idle policy requires an established marker.
  RETURN configured_minutes IS NULL AND p_operation IN ('begin','check','touch');
 END IF;
 IF current_session.tenant_id IS DISTINCT FROM p_tenant_id OR current_session.portal_role IS DISTINCT FROM p_role
  OR current_session.actor_hash IS DISTINCT FROM caller_hash OR current_session.channel_id IS DISTINCT FROM p_channel
  OR current_session.ended_at IS NOT NULL THEN RETURN false; END IF;
 IF p_operation='end' THEN
  UPDATE platform_private.portal_idle_sessions SET ended_at=checked_at WHERE key_hash=p_key_hash AND ended_at IS NULL;
  RETURN FOUND;
 END IF;
 IF current_session.deadline_at<=checked_at OR (configured_minutes IS NOT NULL AND current_session.last_activity_at+make_interval(mins=>configured_minutes)<=checked_at) THEN
  -- Mark terminal only once, even when the policy is later increased.
  UPDATE platform_private.portal_idle_sessions SET ended_at=checked_at WHERE key_hash=p_key_hash AND ended_at IS NULL
    AND (deadline_at<=checked_at OR (configured_minutes IS NOT NULL AND last_activity_at+make_interval(mins=>configured_minutes)<=checked_at));
  RETURN false;
 END IF;
 IF p_operation='touch' AND configured_minutes IS NOT NULL THEN
  UPDATE platform_private.portal_idle_sessions SET last_activity_at=greatest(last_activity_at,checked_at),
   deadline_at=greatest(last_activity_at,checked_at)+make_interval(mins=>configured_minutes)
    WHERE key_hash=p_key_hash AND ended_at IS NULL AND deadline_at>checked_at
     AND last_activity_at+make_interval(mins=>configured_minutes)>checked_at;
  RETURN FOUND;
 END IF;
 RETURN true;
END $fn$;
REVOKE ALL ON FUNCTION public.platform_portal_idle_session(uuid,text,text,text,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_portal_idle_session(uuid,text,text,text,text,text) TO service_role;
-- Narrow classification for the provider-verified fresh begin gateway.
-- It cannot grant, update, or revive the old marker. Only a different actor
-- in its exact ordinary role/tenant/channel can make a fresh-key claim.
CREATE FUNCTION public.platform_portal_idle_identity_changed(p_tenant_id uuid,p_role text,p_actor text,p_channel text,p_key_hash text)
RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE checked_at timestamptz;
BEGIN
 IF p_role IS NULL OR p_role NOT IN ('member','admin','technician') OR coalesce(p_actor,'')!~'^U[0-9a-f]{32}$'
  OR coalesce(p_channel,'')!~'^[0-9]{5,30}$' OR coalesce(p_key_hash,'')!~'^[a-f0-9]{64}$' OR p_tenant_id IS NULL THEN RETURN false; END IF;
 PERFORM pg_advisory_xact_lock_shared(hashtextextended('portal-idle-tenant:'||p_tenant_id::text,0));
 checked_at:=clock_timestamp();
 RETURN EXISTS(SELECT 1 FROM platform_private.portal_idle_sessions s
  WHERE s.key_hash=p_key_hash AND s.tenant_id=p_tenant_id AND s.portal_role=p_role AND s.channel_id=p_channel
   AND s.actor_hash<>encode(sha256(convert_to('portal-idle:'||p_actor,'UTF8')),'hex')
   AND s.ended_at IS NULL AND s.deadline_at>checked_at);
END $fn$;
REVOKE ALL ON FUNCTION public.platform_portal_idle_identity_changed(uuid,text,text,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_portal_idle_identity_changed(uuid,text,text,text,text) TO service_role;
NOTIFY pgrst,'reload schema';

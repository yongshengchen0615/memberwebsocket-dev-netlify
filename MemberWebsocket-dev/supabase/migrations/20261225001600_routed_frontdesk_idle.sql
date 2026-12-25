-- Shared and merchant-source desks use one verified browser identity across
-- selectable merchants. Selection never counts as activity or renews a deadline.
CREATE TABLE platform_private.routed_frontdesk_idle_sessions (
 key_hash text PRIMARY KEY CHECK(key_hash~'^[a-f0-9]{64}$'),source_id uuid,
 actor_hash text NOT NULL CHECK(actor_hash~'^[a-f0-9]{64}$'),channel_id text NOT NULL,
 selected_tenant_id uuid,last_activity_at timestamptz NOT NULL,deadline_at timestamptz NOT NULL,ended_at timestamptz
);
ALTER TABLE platform_private.routed_frontdesk_idle_sessions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON platform_private.routed_frontdesk_idle_sessions FROM PUBLIC,anon,authenticated,service_role;

CREATE INDEX routed_frontdesk_idle_active_tenant_idx ON platform_private.routed_frontdesk_idle_sessions(selected_tenant_id) WHERE ended_at IS NULL;
CREATE FUNCTION platform_private.shorten_routed_frontdesk_idle_sessions()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE checked_at timestamptz:=clock_timestamp();
BEGIN
 -- A source desk uses its own frontdesk policy until selection of another
 -- merchant. The selected merchant's shared policy applies thereafter.
 UPDATE platform_private.routed_frontdesk_idle_sessions s
 SET deadline_at=s.last_activity_at+make_interval(mins=>coalesce((NEW.policy->>CASE WHEN s.source_id=s.selected_tenant_id THEN 'frontdesk' ELSE 'sharedFrontdesk' END)::integer,30)),
     ended_at=CASE WHEN s.last_activity_at+make_interval(mins=>coalesce((NEW.policy->>CASE WHEN s.source_id=s.selected_tenant_id THEN 'frontdesk' ELSE 'sharedFrontdesk' END)::integer,30))<=checked_at THEN checked_at END
 WHERE s.selected_tenant_id=NEW.tenant_id AND s.ended_at IS NULL
   AND s.deadline_at>s.last_activity_at+make_interval(mins=>coalesce((NEW.policy->>CASE WHEN s.source_id=s.selected_tenant_id THEN 'frontdesk' ELSE 'sharedFrontdesk' END)::integer,30));
 RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION platform_private.shorten_routed_frontdesk_idle_sessions() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER portal_idle_policy_shorten_routed_sessions AFTER INSERT OR UPDATE OF policy ON platform_private.portal_idle_policies
 FOR EACH ROW EXECUTE FUNCTION platform_private.shorten_routed_frontdesk_idle_sessions();
-- Resolve only an existing authorized store. The original operations also
-- enforce their own operation-specific grant in the actual data transaction.
CREATE FUNCTION platform_private.routed_frontdesk_idle_access(p_source uuid,p_actor text,p_channel text,p_issued_at timestamptz,p_target_slug text,p_scope text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE target uuid; tenant platform_private.tenants; entry jsonb; permission text; minutes integer;
BEGIN
 IF p_target_slug IS NOT NULL THEN
  SELECT id INTO target FROM platform_private.tenants WHERE slug=p_target_slug;
  IF NOT FOUND THEN RAISE EXCEPTION 'SHARED_FRONTDESK_STORE_FORBIDDEN'; END IF;
 END IF;
 IF p_source IS NULL THEN
  IF target IS NULL THEN
   entry:=public.platform_shared_frontdesk_bootstrap(p_actor,p_channel,'https://access.line.me',p_issued_at);
   IF entry#>>'{staff,status}' IN ('suspended','rejected') THEN RAISE EXCEPTION 'SHARED_FRONTDESK_STAFF_NOT_APPROVED'; END IF;
   RETURN jsonb_build_object('tenantId',null,'minutes',30,'configured',false);
  END IF;
  permission:=p_scope;
  IF p_scope='any' THEN
   SELECT CASE WHEN row->>'canConfirm'='true' OR row->>'canReject'='true' THEN 'read' WHEN row->>'canNotify'='true' THEN 'notify' END INTO permission
   FROM jsonb_array_elements(public.platform_shared_frontdesk_stores(p_actor,p_channel,'https://access.line.me',p_issued_at)->'stores') row WHERE row->>'business'=p_target_slug;
   IF permission IS NULL THEN RAISE EXCEPTION 'SHARED_FRONTDESK_STORE_FORBIDDEN'; END IF;
  END IF;
  tenant:=platform_private.require_shared_frontdesk_store(p_actor,p_channel,'https://access.line.me',p_issued_at,target,permission);
  SELECT (policy->>'sharedFrontdesk')::integer INTO minutes FROM platform_private.portal_idle_policies WHERE tenant_id=tenant.id;
 ELSE
  IF NOT EXISTS(SELECT 1 FROM platform_private.merchant_frontdesk_shared_source WHERE singleton AND tenant_id=p_source) THEN RAISE EXCEPTION 'SHARED_FRONTDESK_STORE_FORBIDDEN'; END IF;
  IF target IS NULL OR target=p_source THEN
   entry:=public.platform_frontdesk_request(p_source,p_actor,p_channel,p_issued_at,'bootstrap','{}');
   IF entry#>>'{staff,status}' IN ('suspended','rejected') THEN RAISE EXCEPTION 'SHARED_FRONTDESK_STAFF_NOT_APPROVED'; END IF;
   SELECT (policy->>'frontdesk')::integer INTO minutes FROM platform_private.portal_idle_policies WHERE tenant_id=p_source;
   RETURN jsonb_build_object('tenantId',p_source,'minutes',coalesce(minutes,30),'configured',minutes IS NOT NULL);
  END IF;
  tenant:=platform_private.require_source_frontdesk_store(p_source,p_actor,p_channel,p_issued_at,target,'read');
  SELECT (policy->>'sharedFrontdesk')::integer INTO minutes FROM platform_private.portal_idle_policies WHERE tenant_id=tenant.id;
 END IF;
 RETURN jsonb_build_object('tenantId',tenant.id,'minutes',coalesce(minutes,30),'configured',minutes IS NOT NULL);
END $fn$;
REVOKE ALL ON FUNCTION platform_private.routed_frontdesk_idle_access(uuid,text,text,timestamptz,text,text) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.platform_routed_frontdesk_idle(p_source uuid,p_actor text,p_channel text,p_issued_at timestamptz,p_target_slug text,p_scope text,p_key_hash text,p_operation text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE route jsonb;current_route jsonb;target uuid;active_slug text; caller_hash text; current_row platform_private.routed_frontdesk_idle_sessions; checked_at timestamptz;effective_deadline timestamptz;minutes integer; target_minutes integer; prior_selection uuid; locked_target uuid; tenant_lock bigint;
BEGIN
 IF coalesce(p_actor,'')!~'^U[0-9a-f]{32}$' OR coalesce(p_channel,'')!~'^[0-9]{5,30}$' OR p_issued_at IS NULL OR NOT isfinite(p_issued_at)
  OR p_scope IS NULL OR p_scope NOT IN ('any','read','notify') OR p_operation IS NULL OR p_operation NOT IN ('policy','begin','check','touch','select')
  OR (p_operation<>'policy' AND coalesce(p_key_hash,'')!~'^[a-f0-9]{64}$') OR (p_operation='begin' AND p_target_slug IS NOT NULL)
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 IF p_operation<>'policy' THEN
  -- Serialize only the same browser's selection before taking policy locks.
  -- Root edits never acquire this key lock. The stored selection cannot
  -- change underneath us, even while an unrelated merchant edits policy.
  PERFORM pg_advisory_xact_lock(hashtextextended('routed-frontdesk-idle-key:'||p_key_hash,0));
  SELECT selected_tenant_id INTO prior_selection FROM platform_private.routed_frontdesk_idle_sessions WHERE key_hash=p_key_hash;
  IF p_target_slug IS NULL THEN locked_target:=p_source;
  ELSE SELECT id INTO locked_target FROM platform_private.tenants WHERE slug=p_target_slug; END IF;
  -- Take both involved stores' shared locks in a single stable numeric order
  -- before any authorization reads or session row locks. A root policy write
  -- only takes its own exclusive tenant lock and then the affected rows.
  FOR tenant_lock IN SELECT DISTINCT hashtextextended('portal-idle-tenant:'||t::text,0)
   FROM unnest(ARRAY[prior_selection,locked_target]) t WHERE t IS NOT NULL ORDER BY 1 LOOP
   PERFORM pg_advisory_xact_lock_shared(tenant_lock);
  END LOOP;
 END IF;
 caller_hash:=encode(sha256(convert_to('routed-frontdesk-idle:'||p_actor,'UTF8')),'hex');
 BEGIN
 route:=platform_private.routed_frontdesk_idle_access(p_source,p_actor,p_channel,p_issued_at,p_target_slug,p_scope);
 EXCEPTION WHEN OTHERS THEN
  -- A denial on the currently selected store must not become usable again
  -- merely because its grant is later restored. Other target denials do not
  -- end a valid session in a different selected store.
  IF p_operation<>'policy' THEN
   UPDATE platform_private.routed_frontdesk_idle_sessions s SET ended_at=clock_timestamp()
    WHERE s.key_hash=p_key_hash AND s.source_id IS NOT DISTINCT FROM p_source AND s.actor_hash=caller_hash AND s.channel_id=p_channel AND s.ended_at IS NULL
     AND s.selected_tenant_id IS NOT DISTINCT FROM (CASE WHEN p_target_slug IS NULL THEN p_source ELSE (SELECT id FROM platform_private.tenants WHERE slug=p_target_slug) END);
   IF FOUND THEN RETURN jsonb_build_object('active',false,'revoked',true); END IF;
  END IF;
  RAISE;
 END;
 IF p_operation='policy' THEN RETURN route; END IF;
 target:=(route->>'tenantId')::uuid;
 IF target IS DISTINCT FROM locked_target THEN RETURN jsonb_build_object('active',false); END IF;
 target_minutes:=(route->>'minutes')::integer;
 checked_at:=clock_timestamp();
 IF p_operation='begin' THEN
  INSERT INTO platform_private.routed_frontdesk_idle_sessions(key_hash,source_id,actor_hash,channel_id,selected_tenant_id,last_activity_at,deadline_at)
   VALUES(p_key_hash,p_source,caller_hash,p_channel,target,checked_at,checked_at+make_interval(mins=>target_minutes)) ON CONFLICT DO NOTHING;
 END IF;
 SELECT * INTO current_row FROM platform_private.routed_frontdesk_idle_sessions WHERE key_hash=p_key_hash FOR UPDATE;
 IF NOT FOUND OR current_row.source_id IS DISTINCT FROM p_source OR current_row.actor_hash IS DISTINCT FROM caller_hash OR current_row.channel_id IS DISTINCT FROM p_channel OR current_row.ended_at IS NOT NULL THEN RETURN jsonb_build_object('active',false); END IF;
 -- If the previous selection lost authority (or was deleted), another store
 -- cannot keep the old browser session alive. The new grant cannot revive it.
 current_route:=route;
 IF current_row.selected_tenant_id IS DISTINCT FROM target THEN
  IF current_row.selected_tenant_id IS NULL OR current_row.selected_tenant_id=p_source THEN active_slug:=NULL;
  ELSE SELECT slug INTO active_slug FROM platform_private.tenants WHERE id=current_row.selected_tenant_id;
   IF NOT FOUND THEN UPDATE platform_private.routed_frontdesk_idle_sessions SET ended_at=clock_timestamp() WHERE key_hash=p_key_hash;RETURN jsonb_build_object('active',false,'revoked',true); END IF;
  END IF;
  BEGIN
   current_route:=platform_private.routed_frontdesk_idle_access(p_source,p_actor,p_channel,p_issued_at,active_slug,'any');
  EXCEPTION WHEN OTHERS THEN
   UPDATE platform_private.routed_frontdesk_idle_sessions SET ended_at=clock_timestamp() WHERE key_hash=p_key_hash;
   RETURN jsonb_build_object('active',false,'revoked',true);
  END;
 END IF;
 minutes:=(current_route->>'minutes')::integer;checked_at:=clock_timestamp();
 effective_deadline:=least(current_row.deadline_at,current_row.last_activity_at+make_interval(mins=>minutes));
 IF effective_deadline<=checked_at THEN
  UPDATE platform_private.routed_frontdesk_idle_sessions SET ended_at=checked_at WHERE key_hash=p_key_hash;
  RETURN jsonb_build_object('active',false);
 END IF;
 IF p_operation='select' THEN
  -- Switching is not a touch: even a longer policy cannot move this deadline
  -- until a later trusted foreground activity in the selected store succeeds.
  effective_deadline:=least(effective_deadline,current_row.last_activity_at+make_interval(mins=>target_minutes));
  IF effective_deadline<=checked_at THEN UPDATE platform_private.routed_frontdesk_idle_sessions SET ended_at=checked_at WHERE key_hash=p_key_hash;RETURN jsonb_build_object('active',false);END IF;
  UPDATE platform_private.routed_frontdesk_idle_sessions SET selected_tenant_id=target,deadline_at=effective_deadline WHERE key_hash=p_key_hash;
  minutes:=target_minutes;
 ELSIF p_operation='touch' THEN
  IF current_row.selected_tenant_id IS DISTINCT FROM target THEN RETURN jsonb_build_object('active',false);END IF;
  effective_deadline:=checked_at+make_interval(mins=>minutes);
  UPDATE platform_private.routed_frontdesk_idle_sessions SET last_activity_at=checked_at,deadline_at=effective_deadline WHERE key_hash=p_key_hash;
 ELSIF p_operation='check' AND target IS NOT NULL AND target IS DISTINCT FROM current_row.selected_tenant_id AND current_row.last_activity_at+make_interval(mins=>target_minutes)<=checked_at THEN
  -- A roster prefetch for another merchant may not prolong or terminate the
  -- selected store. Its own protected data simply remains unavailable.
  RETURN jsonb_build_object('active',false);
 END IF;
 RETURN jsonb_build_object('active',true,'minutes',minutes,'remainingMs',greatest(0,floor(extract(epoch FROM (effective_deadline-checked_at))*1000)));
END $fn$;
REVOKE ALL ON FUNCTION public.platform_routed_frontdesk_idle(uuid,text,text,timestamptz,text,text,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_routed_frontdesk_idle(uuid,text,text,timestamptz,text,text,text,text) TO service_role;

-- Existing public projections remain unchanged except the version capability.
ALTER FUNCTION public.platform_shared_frontdesk_public() RENAME TO platform_shared_frontdesk_public_before_idle;
CREATE FUNCTION public.platform_shared_frontdesk_public() RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $fn$
 SELECT public.platform_shared_frontdesk_public_before_idle()||jsonb_build_object('portalIdleRouting',true);
$fn$;
REVOKE ALL ON FUNCTION public.platform_shared_frontdesk_public() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_shared_frontdesk_public() TO service_role;
CREATE OR REPLACE FUNCTION public.platform_frontdesk_context(p_slug text) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $fn$
DECLARE route jsonb;policy jsonb;source boolean;
BEGIN
 route:=public.platform_frontdesk_context_before_portal_idle(p_slug);
 policy:=public.platform_portal_idle_policy((route->>'id')::uuid)->'policy';
 -- Source selection is public portal metadata, not a grant. The actual
 -- source route/target relationship is rechecked in the private idle RPC.
 source:=public.platform_portal_idle_source_exists((route->>'id')::uuid);
 RETURN route||jsonb_build_object('portalIdleMinutes',policy->'frontdesk','portalIdleRouting',source);
END $fn$;
CREATE FUNCTION public.platform_portal_idle_source_exists(p_tenant uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $fn$
 SELECT EXISTS(SELECT 1 FROM platform_private.merchant_frontdesk_shared_source WHERE singleton AND tenant_id=p_tenant);
$fn$;
REVOKE ALL ON FUNCTION public.platform_portal_idle_source_exists(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_portal_idle_source_exists(uuid) TO service_role;
NOTIFY pgrst,'reload schema';

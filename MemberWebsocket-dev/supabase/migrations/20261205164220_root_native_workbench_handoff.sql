-- Opaque two-step handoff from the existing, verified platform LINE page.
-- No raw platform token, handoff code or native session secret is stored here.
CREATE TABLE platform_private.root_native_workbench_handoffs (
 handoff_hash text PRIMARY KEY CHECK(handoff_hash ~ '^[a-f0-9]{64}$'),
 actor text NOT NULL CHECK(actor ~ '^U[0-9a-f]{32}$'),
 issued_at timestamptz NOT NULL,
 token_expires_at timestamptz NOT NULL,
 tenant_id uuid NOT NULL REFERENCES platform_private.tenants(id) ON DELETE CASCADE,
 surface text NOT NULL CHECK(surface IN ('admin','frontdesk')),
 expires_at timestamptz NOT NULL
);
CREATE INDEX root_native_workbench_handoffs_expire
 ON platform_private.root_native_workbench_handoffs(expires_at);
CREATE TABLE platform_private.root_native_workbench_sessions (
 session_hash text PRIMARY KEY CHECK(session_hash ~ '^[a-f0-9]{64}$'),
 actor text NOT NULL CHECK(actor ~ '^U[0-9a-f]{32}$'),
 issued_at timestamptz NOT NULL,
 tenant_id uuid NOT NULL REFERENCES platform_private.tenants(id) ON DELETE CASCADE,
 surface text NOT NULL CHECK(surface IN ('admin','frontdesk')),
 expires_at timestamptz NOT NULL
);
CREATE INDEX root_native_workbench_sessions_expire
 ON platform_private.root_native_workbench_sessions(expires_at);
REVOKE ALL ON TABLE platform_private.root_native_workbench_handoffs,
 platform_private.root_native_workbench_sessions FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.platform_root_merchant_workbench_handoff(
 p_actor text,p_slug text,p_issued_at timestamptz,p_token_expires_at timestamptz,p_surface text,p_handoff_hash text
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE a jsonb; expiry timestamptz;
BEGIN
 IF p_handoff_hash IS NULL OR p_handoff_hash !~ '^[a-f0-9]{64}$'
 OR p_token_expires_at IS NULL OR NOT isfinite(p_token_expires_at) OR p_token_expires_at<=clock_timestamp()
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 expiry:=least(p_token_expires_at,clock_timestamp()+interval '90 seconds');
 a:=public.platform_root_merchant_workbench_access(p_actor,p_slug,p_issued_at,p_surface);
 DELETE FROM platform_private.root_native_workbench_handoffs WHERE expires_at<=clock_timestamp();
 DELETE FROM platform_private.root_native_workbench_sessions WHERE expires_at<=clock_timestamp();
 INSERT INTO platform_private.root_native_workbench_handoffs(handoff_hash,actor,issued_at,token_expires_at,tenant_id,surface,expires_at)
 VALUES(p_handoff_hash,p_actor,p_issued_at,p_token_expires_at,(a->>'tenantId')::uuid,p_surface,expiry);
 RETURN jsonb_build_object('business',p_slug,'surface',p_surface,'expiresAt',expiry);
END $fn$;

CREATE FUNCTION public.platform_root_merchant_workbench_exchange(
 p_slug text,p_surface text,p_handoff_hash text,p_session_hash text
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE h platform_private.root_native_workbench_handoffs; a jsonb;
 expiry timestamptz;
BEGIN
 IF p_slug IS NULL OR p_surface IS NULL OR p_surface NOT IN ('admin','frontdesk')
 OR p_handoff_hash IS NULL OR p_handoff_hash !~ '^[a-f0-9]{64}$'
 OR p_session_hash IS NULL OR p_session_hash !~ '^[a-f0-9]{64}$'
 OR p_session_hash=p_handoff_hash THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 -- A simultaneous exchange can delete the row only once. A mistaken target
 -- raises before commit, so it cannot consume a legitimate transfer.
 DELETE FROM platform_private.root_native_workbench_handoffs
 WHERE handoff_hash=p_handoff_hash AND surface=p_surface AND expires_at>clock_timestamp()
 RETURNING * INTO h;
 IF NOT FOUND THEN RAISE EXCEPTION 'WORKBENCH_SESSION_INVALID'; END IF;
 expiry:=least(h.token_expires_at,clock_timestamp()+interval '15 minutes');
 a:=public.platform_root_merchant_workbench_access(h.actor,p_slug,h.issued_at,h.surface);
 IF (a->>'tenantId')::uuid IS DISTINCT FROM h.tenant_id
 THEN RAISE EXCEPTION 'WORKBENCH_SESSION_INVALID'; END IF;
 INSERT INTO platform_private.root_native_workbench_sessions(session_hash,actor,issued_at,tenant_id,surface,expires_at)
 VALUES(p_session_hash,h.actor,h.issued_at,h.tenant_id,h.surface,expiry);
 RETURN (a-'tenantId')||jsonb_build_object('sessionExpiresAt',expiry);
END $fn$;

-- Only service callers can convert the opaque session into an actor for a
-- named native route. Writers must still bind and lock that actor and target
-- again in their own SQL transaction via lock_root_native_workbench_target.
CREATE FUNCTION public.platform_root_merchant_workbench_session(
 p_slug text,p_surface text,p_session_hash text
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE s platform_private.root_native_workbench_sessions; a jsonb;
BEGIN
 IF p_session_hash IS NULL OR p_session_hash !~ '^[a-f0-9]{64}$'
 THEN RAISE EXCEPTION 'WORKBENCH_SESSION_INVALID'; END IF;
 SELECT * INTO s FROM platform_private.root_native_workbench_sessions
 WHERE session_hash=p_session_hash AND surface=p_surface AND expires_at>statement_timestamp();
 IF NOT FOUND THEN RAISE EXCEPTION 'WORKBENCH_SESSION_INVALID'; END IF;
 a:=public.platform_root_merchant_workbench_access(s.actor,p_slug,s.issued_at,s.surface);
 IF (a->>'tenantId')::uuid IS DISTINCT FROM s.tenant_id
 THEN RAISE EXCEPTION 'WORKBENCH_SESSION_INVALID'; END IF;
 RETURN a||jsonb_build_object('actor',s.actor,'issuedAt',s.issued_at,'sessionExpiresAt',s.expires_at);
END $fn$;

-- A leaf writer revalidates the workbench session and native data scope
-- inside its own modifying transaction, including after waiting for locks.
CREATE FUNCTION platform_private.lock_root_native_workbench_session_target(
 p_slug text,p_surface text,p_session_hash text,p_tenant_id uuid,p_profile text
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SET search_path='' AS $fn$
DECLARE a jsonb;
BEGIN
 a:=public.platform_root_merchant_workbench_session(p_slug,p_surface,p_session_hash);
 PERFORM platform_private.lock_root_native_workbench_target(
  a->>'actor',p_slug,(a->>'issuedAt')::timestamptz,p_tenant_id,p_profile);
 IF (a->>'sessionExpiresAt')::timestamptz<=clock_timestamp()
 THEN RAISE EXCEPTION 'WORKBENCH_SESSION_INVALID'; END IF;
 RETURN a;
END $fn$;
REVOKE ALL ON FUNCTION platform_private.lock_root_native_workbench_session_target(text,text,text,uuid,text)
 FROM PUBLIC,anon,authenticated,service_role;

REVOKE ALL ON FUNCTION
 public.platform_root_merchant_workbench_handoff(text,text,timestamptz,timestamptz,text,text),
 public.platform_root_merchant_workbench_exchange(text,text,text,text),
 public.platform_root_merchant_workbench_session(text,text,text)
 FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION
 public.platform_root_merchant_workbench_handoff(text,text,timestamptz,timestamptz,text,text),
 public.platform_root_merchant_workbench_exchange(text,text,text,text),
 public.platform_root_merchant_workbench_session(text,text,text)
 TO service_role;
NOTIFY pgrst,'reload schema';

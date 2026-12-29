-- The deployed root visibility transaction still mentions the unsupported
-- "booking" scope. Use the established tenant-local "all" signal so all
-- four intended surfaces refresh without a scope constraint failure.
DO $fix$
DECLARE src text; legacy constant text:='ARRAY[''event'',''booking'',''calendar'',''admin'']';
BEGIN
 SELECT pg_get_functiondef('public.platform_root_merchant_ticket_rules(text,text,timestamptz,text,timestamptz,jsonb)'::regprocedure) INTO STRICT src;
 IF length(src)-length(replace(src,legacy,''))<>length(legacy) THEN RAISE EXCEPTION 'ROOT_TICKET_RULE_SIGNAL_CONTRACT_CHANGED'; END IF;
 EXECUTE replace(src,legacy,'ARRAY[''all'']');
END $fix$;

-- Native workbench access to the original per-shop rules, not ticket issue,
-- redemption, or member records. The existing writer owns validation and
-- version comparisons, including the membership-tier and feature gates.
CREATE FUNCTION public.platform_root_native_ticket_rules(
 p_slug text,p_session_hash text,p_rule text,p_expected_updated_at timestamptz,p_input jsonb
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE a jsonb; t platform_private.tenants;
BEGIN
 IF p_input IS NOT NULL AND
  (jsonb_typeof(p_input) IS DISTINCT FROM 'object' OR NOT (p_input ? 'value') OR p_input-'value'<>'{}'::jsonb)
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 a:=public.platform_root_merchant_workbench_session(p_slug,'admin',p_session_hash);
 SELECT * INTO STRICT t FROM platform_private.tenants WHERE id=(a->>'tenantId')::uuid;
 a:=platform_private.lock_root_native_workbench_session_target(p_slug,'admin',p_session_hash,t.id,t.runtime_schema);
 RETURN public.platform_root_merchant_ticket_rules(a->>'actor',p_slug,(a->>'issuedAt')::timestamptz,
   p_rule,p_expected_updated_at,p_input->'value');
END $fn$;
REVOKE ALL ON FUNCTION public.platform_root_native_ticket_rules(text,text,text,timestamptz,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_root_native_ticket_rules(text,text,text,timestamptz,jsonb) TO service_role;
NOTIFY pgrst,'reload schema';

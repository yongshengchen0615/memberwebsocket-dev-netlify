-- Extend existing tenant-scoped, versioned preferences; do not add an account
-- action, grant access to booking data, or rewrite any tenant's preferences.
CREATE FUNCTION platform_private.frontdesk_pending_redirect_preference(p_preferences jsonb,p_liff_id text)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SET search_path='' AS $fn$
DECLARE destination text; host text;
BEGIN
 IF NOT coalesce(p_preferences?'pendingRedirectUrl',false) THEN RETURN '{}'::jsonb; END IF;
 IF jsonb_typeof(p_preferences->'pendingRedirectUrl') IS DISTINCT FROM 'string' THEN
  RAISE EXCEPTION 'PLATFORM_INVALID_INPUT';
 END IF;
 destination:=p_preferences->>'pendingRedirectUrl';
 IF destination='' THEN RETURN jsonb_build_object('pendingRedirectUrl',''); END IF;
 -- The edge has already parsed and canonicalized the URL. Independently reject
 -- malformed or non-HTTPS data before it can be persisted by a privileged RPC.
 host:=substring(destination FROM '^https://([^/?#]+)');
 IF length(destination)>2048 OR destination~'[[:space:][:cntrl:]]' OR strpos(destination,chr(92))>0
  OR destination!~'^https://[^/?#]+/'
  OR host IS NULL OR host!~'^(?:[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{1,62}$'
  OR host~'\.(localhost|local|internal|lan|home)$'
  OR destination~*'^https://[^/]+/frontdesk(-shared)?([/?#]|$)'
  OR (p_liff_id IS NOT NULL AND host IN ('liff.line.me','line.me')
    AND p_liff_id=ANY(string_to_array(split_part(split_part(destination,'?',1),'#',1),'/')))
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 RETURN jsonb_build_object('pendingRedirectUrl',destination);
END $fn$;
REVOKE ALL ON FUNCTION platform_private.frontdesk_pending_redirect_preference(jsonb,text)
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION platform_private.frontdesk_pending_redirect_preference(jsonb,text) TO service_role;

-- active-writers
DO $patch$
DECLARE sig regprocedure; ddl text;
 anchor constant text:=$old$pref:=jsonb_build_object('pageTitle',btrim(pref->>'pageTitle'))$old$;
BEGIN
 FOREACH sig IN ARRAY ARRAY[
  'public.platform_frontdesk_admin(text,uuid,timestamptz,text,jsonb)'::regprocedure,
  'platform_private.native_root_frontdesk_transaction(text,uuid,timestamptz,text,jsonb)'::regprocedure
 ] LOOP
  ddl:=pg_get_functiondef(sig);
  IF length(ddl)-length(replace(ddl,anchor,''))<>length(anchor) THEN
   RAISE EXCEPTION 'FRONTDESK_PENDING_REDIRECT_WRITER_CONTRACT: %',sig;
  END IF;
  EXECUTE replace(ddl,anchor,$new$pref:=platform_private.frontdesk_pending_redirect_preference(
   p_body->'preferences',t.module_line#>>'{booking,frontdesk,liffId}')||jsonb_build_object('pageTitle',btrim(pref->>'pageTitle'))$new$);
 END LOOP;
END $patch$;

-- native-active-projection
DO $patch$
DECLARE ddl text; anchor constant text:=$old$'pageTitle',t.module_line#>'{booking,frontdesk,pageTitle}',$old$;
BEGIN
 ddl:=pg_get_functiondef('platform_private.native_root_frontdesk_projection(platform_private.tenants)'::regprocedure);
 IF length(ddl)-length(replace(ddl,anchor,''))<>length(anchor) THEN
  RAISE EXCEPTION 'FRONTDESK_PENDING_REDIRECT_PROJECTION_CONTRACT';
 END IF;
 EXECUTE replace(ddl,anchor,anchor||$new$
    'pendingRedirectUrl',t.module_line#>'{booking,frontdesk,pendingRedirectUrl}',$new$);
END $patch$;

-- native-closed-drafts
DO $patch$
DECLARE ddl text;
 base_anchor constant text:=$old$'pageTitle',module_line#>'{booking,frontdesk,pageTitle}',$old$;
 keys_anchor constant text:=$old$prefs-ARRAY['pageTitle','conflictCadence']$old$;
 data_anchor constant text:=$old$next:=jsonb_build_object('pageTitle',btrim(prefs->>'pageTitle'));$old$;
BEGIN
 ddl:=pg_get_functiondef('platform_private.root_frontdesk_preference_base(jsonb)'::regprocedure);
 IF length(ddl)-length(replace(ddl,base_anchor,''))<>length(base_anchor) THEN
  RAISE EXCEPTION 'FRONTDESK_PENDING_REDIRECT_DRAFT_BASE_CONTRACT';
 END IF;
 EXECUTE replace(ddl,base_anchor,base_anchor||$new$
  'pendingRedirectUrl',module_line#>'{booking,frontdesk,pendingRedirectUrl}',$new$);
 ddl:=pg_get_functiondef('public.platform_root_closed_frontdesk_preferences(text,text,text,jsonb)'::regprocedure);
 IF length(ddl)-length(replace(ddl,keys_anchor,''))<>length(keys_anchor)
  OR length(ddl)-length(replace(ddl,data_anchor,''))<>length(data_anchor) THEN
  RAISE EXCEPTION 'FRONTDESK_PENDING_REDIRECT_DRAFT_SAVE_CONTRACT';
 END IF;
 ddl:=replace(ddl,keys_anchor,$new$prefs-ARRAY['pageTitle','conflictCadence','pendingRedirectUrl']$new$);
 EXECUTE replace(ddl,data_anchor,$new$next:=jsonb_build_object('pageTitle',btrim(prefs->>'pageTitle'))||
    platform_private.frontdesk_pending_redirect_preference(prefs,t.module_line#>>'{booking,frontdesk,liffId}');$new$);
END $patch$;
NOTIFY pgrst,'reload schema';

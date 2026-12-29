-- Copy only the existing LINE settings branch, not review or roster paths.
-- This keeps the deployed proof, revision, and suspension rules unchanged.
DO $install$
DECLARE src text; begin_at integer; end_at integer; branch text;
 start_anchor constant text:=$anchor$ if p_action='settings.save' then
  if p_body->'expectedVersion' is distinct from to_jsonb(version_value) then raise exception 'PLATFORM_CONFLICT';end if;$anchor$;
 end_anchor constant text:=' elsif p_action=''review'' then';
BEGIN
 SELECT pg_get_functiondef('public.platform_technician_admin(text,uuid,timestamptz,text,jsonb)'::regprocedure) INTO STRICT src;
 begin_at:=position(start_anchor IN src);end_at:=position(end_anchor IN src);
 IF begin_at<=0 OR end_at<=begin_at OR length(src)-length(replace(src,start_anchor,''))<>length(start_anchor)
 THEN RAISE EXCEPTION 'ROOT_TECHNICIAN_LINE_NATIVE_SETTINGS_CONTRACT_CHANGED'; END IF;
 branch:=substr(src,begin_at,end_at-begin_at);
 IF position('TECHNICIAN_LINE_SETTINGS_UPDATED' IN branch)=0 OR position('notification:=' IN branch)>0
 THEN RAISE EXCEPTION 'ROOT_TECHNICIAN_LINE_NATIVE_AUDIT_CONTRACT_CHANGED'; END IF;
 EXECUTE $body$
CREATE FUNCTION platform_private.root_technician_line_apply(
 t platform_private.tenants,p_actor text,p_body jsonb
) RETURNS void LANGUAGE plpgsql VOLATILE SET search_path='' AS $core$
DECLARE
 cfg jsonb; incoming jsonb; existing_route platform_private.technician_routes;
 new_channel text; new_login text; new_liff text; new_oa text; new_enabled boolean; new_bot text;
 route_changed boolean; version_value integer; p_action constant text:='settings.save';
BEGIN
 SELECT * INTO existing_route FROM platform_private.technician_routes WHERE tenant_id=t.id FOR UPDATE;
 cfg:=coalesce(existing_route.config,'{}'::jsonb);
 version_value:=coalesce((cfg->>'revision')::integer,1);
$body$||branch||$body$
 END IF;
END $core$;
$body$;
END $install$;
REVOKE ALL ON FUNCTION platform_private.root_technician_line_apply(platform_private.tenants,text,jsonb)
 FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.platform_root_merchant_technician_line(
 p_actor text,p_slug text,p_issued_at timestamptz,p_command text,p_input jsonb DEFAULT '{}'::jsonb
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE t platform_private.tenants; cfg jsonb; configured boolean;
BEGIN
 IF p_command IS NULL OR p_command NOT IN ('get','settings.save') OR jsonb_typeof(p_input) IS DISTINCT FROM 'object'
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 t:=platform_private.require_root_merchant_settings_target(p_actor,p_slug,p_issued_at);
 IF t.features->'booking' IS DISTINCT FROM 'true'::jsonb OR t.features->'technician'='false'::jsonb
 THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;
 IF p_command='settings.save' THEN
  PERFORM platform_private.root_technician_line_apply(t,p_actor,p_input);
 END IF;
 SELECT r.config,r.envelope IS NOT NULL INTO cfg,configured FROM platform_private.technician_routes r WHERE r.tenant_id=t.id;
 RETURN jsonb_build_object('tenantId',t.id,'business',t.slug,'version',coalesce((cfg->>'revision')::integer,1),
  'canEditSettings',true,'technician',jsonb_build_object(
   'enabled',coalesce(cfg->'enabled'='true'::jsonb,false),'liffId',cfg->>'liffId','loginChannelId',cfg->>'loginChannelId',
   'messagingChannelId',cfg->>'messagingChannelId','oaId',cfg->>'oaId','hasChannelAccessToken',coalesce(configured,false)));
END $fn$;
REVOKE ALL ON FUNCTION public.platform_root_merchant_technician_line(text,text,timestamptz,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_root_merchant_technician_line(text,text,timestamptz,text,jsonb) TO service_role;
NOTIFY pgrst,'reload schema';

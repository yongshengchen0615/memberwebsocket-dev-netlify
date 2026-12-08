-- Keep unopened module configuration in the existing module rows. The public
-- availability, ordinary merchant authorization, and dispatch credential
-- resolver still require an open module. Never seed shared login from a
-- future module, even for a merchant with no prior shared settings.
DO $patch$
DECLARE target regprocedure; definition text; anchor text; patch text;
BEGIN
 FOR target,anchor,patch IN VALUES
 ('platform_private.root_merchant_module_line_projection(platform_private.tenants,text)'::regprocedure,
   'IF t.features->p_feature IS DISTINCT FROM ''true''::jsonb THEN RAISE EXCEPTION ''PLATFORM_FEATURE_DISABLED''; END IF;',
   '-- Root settings can be inspected before opening the module.'),
 ('platform_private.root_native_module_line_view(platform_private.tenants)'::regprocedure,
   'WHERE t.features->f.feature=''true''::jsonb',''),
 ('platform_private.root_merchant_module_line_transaction(text,uuid,timestamptz,text,integer,uuid,text,jsonb,jsonb)'::regprocedure,
   'if not coalesce((t.features->>p_feature)::boolean,false) then raise exception ''PLATFORM_FEATURE_DISABLED''; end if;',
   '-- This private root transaction can preconfigure a closed module.'),
 ('platform_private.root_merchant_module_line_transaction(text,uuid,timestamptz,text,integer,uuid,text,jsonb,jsonb)'::regprocedure,
   'line_config=case when line_config=''{}''::jsonb then','line_config=case when line_config=''{}''::jsonb AND t.features->p_feature=''true''::jsonb then'),
 ('platform_private.root_merchant_notification_transaction(text,uuid,timestamptz,text,text,text,integer,uuid,text,text,jsonb)'::regprocedure,
   'if not coalesce((t.features->>p_feature)::boolean,false) then raise exception ''PLATFORM_FEATURE_DISABLED''; end if;',
   '-- This private root transaction can preconfigure a closed module.')
 LOOP
  definition:=pg_get_functiondef(target);
  IF length(definition)-length(replace(definition,anchor,''))<>length(anchor)
  THEN RAISE EXCEPTION 'ROOT_PRECONFIGURE_MODULE_LINE_CONTRACT_CHANGED: %',target; END IF;
  EXECUTE replace(definition,anchor,patch);
 END LOOP;
END $patch$;

-- Only the Edge save handler calls this. Existing encrypted member tokens
-- may be verified again for an unopened module, but never returned to UI,
-- used for a workbench send, or exposed by the dispatch credential function.
CREATE FUNCTION public.platform_root_native_module_line_envelope(
 p_slug text,p_session_hash text,p_feature text,p_channel text
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE a jsonb; result jsonb;
BEGIN
 IF coalesce(p_feature,'') NOT IN ('membership','points','events','booking')
 OR coalesce(p_channel,'') !~ '^[0-9]{5,30}$'
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 a:=public.platform_root_merchant_workbench_session(p_slug,'admin',p_session_hash);
 SELECT r.envelope INTO result FROM platform_private.module_notification_routes r
 WHERE r.tenant_id=(a->>'tenantId')::uuid AND r.feature=p_feature AND r.purpose='member'
 AND r.mode='custom' AND r.channel_id=p_channel;
 RETURN result;
END $fn$;
REVOKE ALL ON FUNCTION public.platform_root_native_module_line_envelope(text,text,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_root_native_module_line_envelope(text,text,text,text) TO service_role;
NOTIFY pgrst,'reload schema';

-- Mount the existing member-facing LINE settings with a limited native
-- projection. Admin recipient bindings and stored credentials stay separate.
CREATE FUNCTION platform_private.root_native_module_line_view(t platform_private.tenants)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path='' AS $fn$
DECLARE modules jsonb; shared jsonb;
BEGIN
 SELECT coalesce(jsonb_object_agg(m.feature,jsonb_build_object('line',jsonb_build_object(
    'memberChannelId',m.data->>'memberChannelId','messagingChannelId',m.data->>'messagingChannelId',
    m.key,m.data->>'memberLiffId'),'credentialsConfigured',m.data->'credentialsConfigured',
    'notifications',CASE WHEN m.data#>>'{notification,mode}' IS NULL THEN '{}'::jsonb
                          ELSE jsonb_build_object('member',m.data->'notification') END)),'{}'::jsonb)
 INTO modules FROM (
  SELECT f.feature,f.key,platform_private.root_merchant_module_line_projection(t,f.feature) AS data
  FROM (VALUES ('membership','memberLiffId'),('points','pointsLiffId'),('events','eventLiffId'),
    ('calendar','calendarLiffId'),('booking','bookingLiffId')) f(feature,key)
  WHERE t.features->f.feature='true'::jsonb
 ) m;
 shared:=jsonb_strip_nulls(jsonb_build_object('adminChannelId',t.line_config->>'adminChannelId',
  'adminLiffId',t.line_config->>'adminLiffId','memberChannelId',t.line_config->>'memberChannelId',
  'messagingChannelId',t.line_config->>'messagingChannelId','memberLiffId',t.line_config->>'memberLiffId',
  'pointsLiffId',t.line_config->>'pointsLiffId','eventLiffId',t.line_config->>'eventLiffId',
  'calendarLiffId',t.line_config->>'calendarLiffId','bookingLiffId',t.line_config->>'bookingLiffId'));
 RETURN jsonb_build_object('authorization','platform-root','permissions',jsonb_build_object('memberLineSettings',true),
  'tenant',jsonb_build_object('id',t.id,'slug',t.slug,'name',t.name,'status',t.status,'expired',false,
   'version',t.version,'features',t.features,'line',shared,'moduleLine',modules,'credentialsConfigured',t.credentials_configured));
END $fn$;
REVOKE ALL ON FUNCTION platform_private.root_native_module_line_view(platform_private.tenants)
 FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.platform_root_native_module_line(
 p_slug text,p_session_hash text,p_action text,p_feature text,p_input jsonb
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE a jsonb; t platform_private.tenants; nonce uuid;
BEGIN
 IF p_action IS NULL OR p_action NOT IN ('get','line.save','notification.save')
   OR jsonb_typeof(p_input) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 a:=public.platform_root_merchant_workbench_session(p_slug,'admin',p_session_hash);
 SELECT * INTO STRICT t FROM platform_private.tenants WHERE id=(a->>'tenantId')::uuid;
 IF p_action='get' THEN RETURN platform_private.root_native_module_line_view(t); END IF;
 IF p_feature IS NULL OR p_feature NOT IN ('membership','points','events','calendar','booking')
    OR coalesce(p_input->>'requestId','') !~ '^[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}$'
    OR jsonb_typeof(p_input->'expectedVersion') IS DISTINCT FROM 'number'
    OR coalesce(p_input->>'expectedVersion','') !~ '^[1-9][0-9]{0,8}$'
    OR (p_action='notification.save' AND (p_feature='calendar' OR coalesce(p_input->>'mode','') NOT IN ('custom','disabled')))
    OR p_input-ARRAY['requestId','expectedVersion','hash','line','mode','channel','envelope']<>'{}'::jsonb
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 nonce:=(p_input->>'requestId')::uuid;
 PERFORM platform_private.booking_price_authority_lock();
 PERFORM pg_advisory_xact_lock(hashtextextended(nonce::text,0));
 a:=platform_private.lock_root_native_workbench_session_target(p_slug,'admin',p_session_hash,t.id,t.runtime_schema);
 IF (a->>'sessionExpiresAt')::timestamptz<=clock_timestamp() THEN RAISE EXCEPTION 'WORKBENCH_SESSION_INVALID'; END IF;
 PERFORM public.platform_root_merchant_module_line(a->>'actor',p_slug,(a->>'issuedAt')::timestamptz,p_feature,p_action,
    (p_input->>'expectedVersion')::int,nonce,p_input->>'hash',p_input->'line',p_input->>'mode',
    p_input->>'channel',nullif(p_input->'envelope','null'::jsonb));
 SELECT * INTO STRICT t FROM platform_private.tenants WHERE id=t.id;
 RETURN platform_private.root_native_module_line_view(t);
END $fn$;
REVOKE ALL ON FUNCTION public.platform_root_native_module_line(text,text,text,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_root_native_module_line(text,text,text,text,jsonb) TO service_role;
NOTIFY pgrst,'reload schema';

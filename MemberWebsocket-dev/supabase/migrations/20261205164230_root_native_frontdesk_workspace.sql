-- The root frontdesk surface uses the original merchant action validators,
-- state transitions and audit semantics, but never the shop owner's identity.
CREATE FUNCTION platform_private.native_root_frontdesk_projection(t platform_private.tenants)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path='' AS $fn$
DECLARE base jsonb; route jsonb; defaults platform_private.default_frontdesk_notification;
BEGIN
 base:=platform_private.root_merchant_frontdesk_line_projection(t);
 route:=platform_private.frontdesk_effective_notification(t);
 SELECT * INTO defaults FROM platform_private.default_frontdesk_notification WHERE singleton;
 RETURN jsonb_build_object('version',t.version,
   'notificationSource',base->'notificationSource'||jsonb_build_object(
    'enabled',coalesce(route->'enabled','false'::jsonb),'defaultOaId',CASE WHEN defaults.enabled THEN defaults.oa_id END,
    'borrowedSourceName',route->'sourceName','borrowedOaId',CASE WHEN route->>'mode'='borrowed' THEN route->'oaId' END,
    'canShare',coalesce(route->>'mode'='custom' AND route->>'enabled'='true',false),
    'outgoingShares',coalesce((SELECT jsonb_agg(jsonb_build_object('recipientSlug',dest.slug) ORDER BY dest.slug)
     FROM platform_private.frontdesk_notification_shares x JOIN platform_private.tenants dest ON dest.id=x.recipient_tenant_id
     WHERE x.source_tenant_id=t.id AND x.active),'[]')),
   'frontdesk',base->'frontdesk'||jsonb_build_object(
    'oaId',t.module_line#>'{booking,frontdesk,oaId}',
    'pageTitle',t.module_line#>'{booking,frontdesk,pageTitle}',
    'conflictCadence',t.module_line#>'{booking,frontdesk,conflictCadence}',
    'rejectionSettings',coalesce(t.module_line#>'{booking,frontdesk,rejectionSettings}',platform_private.frontdesk_rejection_defaults())),
   'staff',coalesce((SELECT jsonb_agg(platform_private.frontdesk_staff_source_json(x,t)-'lineUserId' ORDER BY x.requested_at)
    FROM platform_private.frontdesk_staff x WHERE x.tenant_id=t.id),'[]'));
END $fn$;
REVOKE ALL ON FUNCTION platform_private.native_root_frontdesk_projection(platform_private.tenants)
 FROM PUBLIC,anon,authenticated,service_role;

-- Adapt the current native transaction, keeping validation, retries, audit and
-- notification reconciliation. The private entry accepts only a short list of
-- named setting actions, and is reachable only via the scoped definer below.
DO $install$
DECLARE body text; start_at integer; len integer; projection text;
 consent_prefix constant text:='CREATE OR REPLACE FUNCTION public.platform_shared_frontdesk_merchant_consent(';
 consent_gate constant text:='t:=platform_private.require_merchant_access(p_actor,p_tenant_id,p_issued_at);';
 share_prefix constant text:='CREATE OR REPLACE FUNCTION public.platform_frontdesk_share_save(';
 share_gate constant text:='source:=platform_private.require_frontdesk_settings_access(p_actor,p_tenant_id,p_issued_at);';
 share_owner constant text:='if source.owner_line_user_id<>p_actor then raise exception ''BUSINESS_FORBIDDEN'';end if;';
 share_projection constant text:='public.platform_frontdesk_admin(p_actor,p_tenant_id,p_issued_at,''get'',''{}'')';

 prefix constant text:='CREATE OR REPLACE FUNCTION public.platform_frontdesk_admin(';
 gate constant text:='t:=platform_private.require_frontdesk_settings_access(p_actor,p_tenant_id,p_issued_at);';
 operator constant text:='perform platform_private.require_operator_action(p_actor,p_tenant_id,p_issued_at,case when p_action<>''get'' then ''frontdesk.manage'' end);';
BEGIN
 SELECT pg_get_functiondef('public.platform_frontdesk_admin(text,uuid,timestamptz,text,jsonb)'::regprocedure) INTO STRICT body;
 IF NOT starts_with(body,prefix) OR length(body)-length(replace(body,gate,''))<>length(gate)
   OR length(body)-length(replace(body,operator,''))<>length(operator)
 THEN RAISE EXCEPTION 'NATIVE_ROOT_FRONTDESK_CONTRACT_CHANGED'; END IF;
 body:='CREATE FUNCTION platform_private.native_root_frontdesk_transaction('||substr(body,length(prefix)+1);
 body:=replace(body,gate,'select * into strict t from platform_private.tenants where id=p_tenant_id for update;');
 body:=replace(body,operator,'if p_action is null or p_action not in (''staff.save'',''staff.batch'',''staff.delete'',''preferences.save'',''rejection-settings.save'') then raise exception ''PLATFORM_INVALID_INPUT''; end if;');
 start_at:=position(' v:=jsonb_build_object(''version'',t.version,''notificationSource'',public.platform_frontdesk_notification_details' IN body);
 IF start_at=0 THEN RAISE EXCEPTION 'NATIVE_ROOT_FRONTDESK_PROJECTION_CHANGED'; END IF;
 len:=position(';' IN substr(body,start_at));
 projection:=substr(body,start_at,len);
 IF position('frontdesk_staff_source_json' IN projection)=0 THEN RAISE EXCEPTION 'NATIVE_ROOT_FRONTDESK_PROJECTION_CHANGED'; END IF;
 body:=replace(body,projection,' v:=platform_private.native_root_frontdesk_projection(t);');
 EXECUTE body;
 EXECUTE 'REVOKE ALL ON FUNCTION platform_private.native_root_frontdesk_transaction(text,uuid,timestamptz,text,jsonb) FROM PUBLIC,anon,authenticated,service_role';
 SELECT pg_get_functiondef('public.platform_shared_frontdesk_merchant_consent(text,uuid,timestamptz,text,boolean)'::regprocedure) INTO STRICT body;
 IF NOT starts_with(body,consent_prefix) OR length(body)-length(replace(body,consent_gate,''))<>length(consent_gate)
 THEN RAISE EXCEPTION 'NATIVE_ROOT_FRONTDESK_CONSENT_CHANGED'; END IF;
 body:='CREATE FUNCTION platform_private.native_root_frontdesk_consent('||substr(body,length(consent_prefix)+1);
 body:=replace(body,consent_gate,'select * into strict t from platform_private.tenants where id=p_tenant_id;');
 EXECUTE body;
 EXECUTE 'REVOKE ALL ON FUNCTION platform_private.native_root_frontdesk_consent(text,uuid,timestamptz,text,boolean) FROM PUBLIC,anon,authenticated,service_role';
 SELECT pg_get_functiondef('public.platform_frontdesk_share_save(text,uuid,timestamptz,text,boolean,uuid,text)'::regprocedure) INTO STRICT body;
 IF NOT starts_with(body,share_prefix) OR length(body)-length(replace(body,share_gate,''))<>length(share_gate)
   OR length(body)-length(replace(body,share_owner,''))<>length(share_owner)
   OR length(body)-length(replace(body,'perform platform_private.require_operator_action(p_actor,p_tenant_id,p_issued_at,''frontdesk.manage'');',''))
      <>length('perform platform_private.require_operator_action(p_actor,p_tenant_id,p_issued_at,''frontdesk.manage'');')
   OR length(body)-length(replace(body,share_projection,''))<>length(share_projection)
 THEN RAISE EXCEPTION 'NATIVE_ROOT_FRONTDESK_SHARE_CHANGED'; END IF;
 body:='CREATE FUNCTION platform_private.native_root_frontdesk_share('||substr(body,length(share_prefix)+1);
 body:=replace(body,share_gate,'select * into strict source from platform_private.tenants where id=p_tenant_id;');
 body:=replace(body,share_owner,'NULL;');
 body:=replace(body,'perform platform_private.require_operator_action(p_actor,p_tenant_id,p_issued_at,''frontdesk.manage'');','NULL;');
 body:=replace(body,share_projection,'platform_private.native_root_frontdesk_projection(source)');
 EXECUTE body;
 EXECUTE 'REVOKE ALL ON FUNCTION platform_private.native_root_frontdesk_share(text,uuid,timestamptz,text,boolean,uuid,text) FROM PUBLIC,anon,authenticated,service_role';


END $install$;

CREATE FUNCTION public.platform_root_native_frontdesk_settings(
 p_slug text,p_session_hash text,p_action text,p_input jsonb DEFAULT '{}'::jsonb
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE a jsonb; t platform_private.tenants; issued timestamptz; actor text; result jsonb; source_version integer; source_tenant uuid; route jsonb;
BEGIN
 IF p_action IS NULL OR p_action NOT IN ('get','staff.save','staff.batch','staff.delete','notification-share.save','preferences.save','rejection-settings.save',
    'line.replay','line.save','line.default.save','line.borrowed.save','source.get','source.save','source.label.save','consent.get','consent.save')
    OR jsonb_typeof(p_input) IS DISTINCT FROM 'object'
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 a:=public.platform_root_merchant_workbench_session(p_slug,'frontdesk',p_session_hash);
 SELECT * INTO STRICT t FROM platform_private.tenants WHERE id=(a->>'tenantId')::uuid;
 IF p_action='get' THEN RETURN platform_private.native_root_frontdesk_projection(t); END IF;
 IF p_action IN ('source.get','source.save','source.label.save') THEN
   -- Keep the shared-source -> tenant lock order used by the original route.
   SELECT version,tenant_id INTO STRICT source_version,source_tenant FROM platform_private.merchant_frontdesk_shared_source WHERE singleton FOR SHARE;
   a:=platform_private.lock_root_native_workbench_session_target(p_slug,'frontdesk',p_session_hash,t.id,t.runtime_schema);
   result:=public.platform_root_merchant_settings_frontdesk_share(
    a->>'actor',p_slug,(a->>'issuedAt')::timestamptz,substr(p_action,length('source.')+1),
    (p_input->>'enabled')::boolean,
    coalesce((p_input->>'sourceVersion')::integer,source_version),
    (p_input->>'displayNameVersion')::integer,p_input->>'displayName');
   IF result->>'active'='true' THEN route:=platform_private.merchant_frontdesk_shared_route(source_tenant); END IF;
   RETURN (result-'business')||jsonb_build_object('version',result->'sourceVersion',
    'liffId',route->'liffId','business',route->'business',
    'wasSelected',exists(select 1 from platform_private.merchant_frontdesk_shared_choices where tenant_id=t.id));
 END IF;

 -- Match the established price/tenant locking order before selecting tenant.
 PERFORM platform_private.booking_price_authority_lock();
 a:=platform_private.lock_root_native_workbench_session_target(p_slug,'frontdesk',p_session_hash,t.id,t.runtime_schema);
 actor:=a->>'actor'; issued:=(a->>'issuedAt')::timestamptz;
 IF p_action IN ('consent.get','consent.save') THEN
   RETURN platform_private.native_root_frontdesk_consent(actor,t.id,issued,substr(p_action,length('consent.')+1),
     (p_input->>'enabled')::boolean)||jsonb_build_object('canManage',true);
 END IF;
 IF p_action='notification-share.save' THEN
   RETURN platform_private.native_root_frontdesk_share(actor,t.id,issued,p_input->>'recipientSlug',
     (p_input->>'active')::boolean,(p_input->>'requestId')::uuid,p_input->>'payloadHash');
 END IF;
 IF p_action IN ('staff.save','staff.batch','staff.delete','preferences.save','rejection-settings.save') THEN
   RETURN platform_private.native_root_frontdesk_transaction(actor,t.id,issued,p_action,p_input);
 ELSIF p_action='line.replay' THEN
   result:=platform_private.root_frontdesk_line_replay(actor,t.id,issued,
    (p_input->>'requestId')::uuid,p_input->>'payloadHash','settings.save');
   IF result IS NULL THEN RETURN NULL; END IF;
 ELSIF p_action='line.save' THEN
   PERFORM platform_private.root_frontdesk_line_transaction(actor,t.id,issued,'settings.save',p_input);
 ELSIF p_action='line.default.save' THEN
   PERFORM platform_private.root_frontdesk_default_transaction(actor,t.id,issued,(p_input->>'expectedVersion')::integer,
    (p_input->>'requestId')::uuid,p_input->>'payloadHash',p_input->>'loginChannelId',p_input->>'liffId',(p_input->>'enabled')::boolean);
 ELSIF p_action='line.borrowed.save' THEN
   PERFORM platform_private.root_frontdesk_borrowed_transaction(actor,t.id,issued,(p_input->>'expectedVersion')::integer,
    (p_input->>'requestId')::uuid,p_input->>'payloadHash',p_input->>'loginChannelId',p_input->>'liffId',(p_input->>'enabled')::boolean,
    (p_input->>'sourceTenantId')::uuid);
 END IF;
 SELECT * INTO STRICT t FROM platform_private.tenants WHERE id=t.id;
 RETURN platform_private.native_root_frontdesk_projection(t);
END $fn$;
REVOKE ALL ON FUNCTION public.platform_root_native_frontdesk_settings(text,text,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_root_native_frontdesk_settings(text,text,text,jsonb) TO service_role;
NOTIFY pgrst,'reload schema';

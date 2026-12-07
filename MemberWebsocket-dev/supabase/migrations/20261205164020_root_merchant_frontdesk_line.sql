-- Root-only LINE settings projection. No outbox history, staff or credentials.
CREATE FUNCTION platform_private.root_merchant_frontdesk_line_projection(t platform_private.tenants)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path='' AS $fn$
DECLARE cfg jsonb; r jsonb; d platform_private.default_frontdesk_notification; s platform_private.frontdesk_notification_source; offered jsonb;
BEGIN
 cfg:=coalesce(t.module_line#>'{booking,frontdesk}','{}'::jsonb);
 r:=platform_private.frontdesk_effective_notification(t);
 SELECT * INTO d FROM platform_private.default_frontdesk_notification WHERE singleton;
 SELECT * INTO s FROM platform_private.frontdesk_notification_source WHERE tenant_id=t.id;
 SELECT coalesce(jsonb_agg(jsonb_build_object('sourceTenantId',g.source_tenant_id,'sourceName',b.data->'sourceName') ORDER BY b.data->>'sourceName'),'[]')
 INTO offered FROM platform_private.frontdesk_notification_shares g
 CROSS JOIN LATERAL (SELECT platform_private.frontdesk_borrowable_route(g.source_tenant_id,t.id) AS data) b
 WHERE g.recipient_tenant_id=t.id AND g.active AND b.data IS NOT NULL;
 RETURN jsonb_build_object('tenantId',t.id,'business',t.slug,'version',t.version,
  'frontdesk',jsonb_build_object('loginChannelId',cfg->>'loginChannelId','liffId',cfg->>'liffId',
    'messagingChannelId',cfg->>'messagingChannelId','enabled',cfg->'enabled','sharedNotificationOnly',cfg->'sharedNotificationOnly'),
  'notificationSource',jsonb_build_object('mode',coalesce(s.mode,r->>'mode','custom'),
    'defaultAvailable',coalesce(d.enabled,false),'isMerchantSharedSource',platform_private.is_merchant_frontdesk_shared_source(t.id),
    'borrowedSourceTenantId',CASE WHEN s.mode='borrowed' THEN s.source_tenant_id END,'offeredShares',offered));
END $fn$;
REVOKE ALL ON FUNCTION platform_private.root_merchant_frontdesk_line_projection(platform_private.tenants)
 FROM PUBLIC,anon,authenticated,service_role;

-- Derive the exact settings transactions without altering merchant auth.
-- Only the dedicated root definer below can call the private copies.
DO $install$
DECLARE item record; body text; prefix text; end_projection integer; start_projection integer; projection text;
 gate constant text:='t:=platform_private.require_frontdesk_settings_access(p_actor,p_tenant_id,p_issued_at);';
 operator constant text:='perform platform_private.require_operator_action(p_actor,p_tenant_id,p_issued_at,''frontdesk.manage'');';
 operator_admin constant text:='perform platform_private.require_operator_action(p_actor,p_tenant_id,p_issued_at,case when p_action<>''get'' then ''frontdesk.manage'' end);';
BEGIN
 FOR item IN SELECT * FROM (VALUES
  ('platform_frontdesk_admin','text,uuid,timestamptz,text,jsonb','root_frontdesk_line_transaction'),
  ('platform_frontdesk_default_opt_in','text,uuid,timestamptz,integer,uuid,text,text,text,boolean','root_frontdesk_default_transaction'),
  ('platform_frontdesk_borrowed_opt_in','text,uuid,timestamptz,integer,uuid,text,text,text,boolean,uuid','root_frontdesk_borrowed_transaction'),
  ('platform_frontdesk_replay','text,uuid,timestamptz,uuid,text,text','root_frontdesk_line_replay')
 ) AS mapping(old_name,arg_types,new_name)
 LOOP
  SELECT pg_get_functiondef(('public.'||item.old_name||'('||item.arg_types||')')::regprocedure) INTO STRICT body;
  prefix:='CREATE OR REPLACE FUNCTION public.'||item.old_name||'(';
  IF NOT starts_with(body,prefix) THEN RAISE EXCEPTION 'ROOT_FRONTDESK_LINE_CONTRACT_CHANGED: %',item.old_name; END IF;
  body:='CREATE FUNCTION platform_private.'||item.new_name||'('||substr(body,length(prefix)+1);
  IF item.old_name='platform_frontdesk_replay' THEN
   IF position('perform platform_private.require_frontdesk_settings_access(p_actor,p_tenant_id,p_issued_at);' IN body)=0
    OR position(operator IN body)=0 THEN RAISE EXCEPTION 'ROOT_FRONTDESK_REPLAY_CONTRACT_CHANGED'; END IF;
   body:=replace(body,'perform platform_private.require_frontdesk_settings_access(p_actor,p_tenant_id,p_issued_at);','NULL;');
   body:=replace(body,operator,'NULL;');
  ELSE
   IF length(body)-length(replace(body,gate,''))<>length(gate)
   THEN RAISE EXCEPTION 'ROOT_FRONTDESK_LINE_AUTH_CONTRACT_CHANGED: %',item.old_name; END IF;
   body:=replace(body,gate,'select * into strict t from platform_private.tenants where id=p_tenant_id for update;');
   IF item.old_name='platform_frontdesk_admin' THEN
    IF position(operator_admin IN body)=0 OR position('if p_action not in (''get'',''settings.save'',' IN body)=0
    THEN RAISE EXCEPTION 'ROOT_FRONTDESK_ACTION_CONTRACT_CHANGED'; END IF;
    body:=replace(body,operator_admin,'if p_action IS NULL or p_action NOT IN (''get'',''settings.save'') then raise exception ''PLATFORM_INVALID_INPUT''; end if;');
    start_projection:=position(' v:=jsonb_build_object(''version'',t.version,''notificationSource'',public.platform_frontdesk_notification_details' IN body);
    IF start_projection=0 THEN RAISE EXCEPTION 'ROOT_FRONTDESK_PROJECTION_CONTRACT_CHANGED'; END IF;
    end_projection:=position(';' IN substr(body,start_projection));
    projection:=substr(body,start_projection,end_projection);
    IF position('frontdesk_staff_source_json' IN projection)=0 THEN RAISE EXCEPTION 'ROOT_FRONTDESK_PROJECTION_CONTRACT_CHANGED'; END IF;
    body:=replace(body,projection,' v:=platform_private.root_merchant_frontdesk_line_projection(t);');
   ELSE
    IF position(operator IN body)=0 OR position('public.platform_frontdesk_admin(p_actor,p_tenant_id,p_issued_at,''get'',''{}'')' IN body)=0
    THEN RAISE EXCEPTION 'ROOT_FRONTDESK_OPT_IN_CONTRACT_CHANGED: %',item.old_name; END IF;
    body:=replace(body,operator,'NULL;');
    body:=replace(body,'public.platform_frontdesk_admin(p_actor,p_tenant_id,p_issued_at,''get'',''{}'')',
     'platform_private.root_frontdesk_line_transaction(p_actor,p_tenant_id,p_issued_at,''get'',''{}'')');
   END IF;
  END IF;
  EXECUTE body;
  EXECUTE 'REVOKE ALL ON FUNCTION platform_private.'||item.new_name||'('||item.arg_types||') FROM PUBLIC,anon,authenticated,service_role';
 END LOOP;
END $install$;

CREATE FUNCTION public.platform_root_merchant_frontdesk_line(
 p_actor text,p_slug text,p_issued_at timestamptz,p_command text,p_input jsonb DEFAULT '{}'::jsonb
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE t platform_private.tenants; replay jsonb;
BEGIN
 IF p_command IS NULL OR p_command NOT IN ('get','settings.save','replay','default.save','borrowed.save')
   OR jsonb_typeof(p_input) IS DISTINCT FROM 'object'
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 IF p_command NOT IN ('get','replay') THEN PERFORM platform_private.booking_price_authority_lock(); END IF;
 t:=platform_private.require_root_merchant_settings_target(p_actor,p_slug,p_issued_at);
 IF t.features->'booking' IS DISTINCT FROM 'true'::jsonb OR t.features->'frontdesk' IS DISTINCT FROM 'true'::jsonb
 THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;
 IF p_command='settings.save' THEN
   PERFORM platform_private.root_frontdesk_line_transaction(p_actor,t.id,p_issued_at,'settings.save',p_input);
 ELSIF p_command='replay' THEN
   replay:=platform_private.root_frontdesk_line_replay(p_actor,t.id,p_issued_at,
    (p_input->>'requestId')::uuid,p_input->>'payloadHash','settings.save');
   IF replay IS NULL THEN RETURN NULL; END IF;
 ELSIF p_command='default.save' THEN
   PERFORM platform_private.root_frontdesk_default_transaction(p_actor,t.id,p_issued_at,(p_input->>'expectedVersion')::integer,
    (p_input->>'requestId')::uuid,p_input->>'payloadHash',p_input->>'loginChannelId',p_input->>'liffId',(p_input->>'enabled')::boolean);
 ELSIF p_command='borrowed.save' THEN
   PERFORM platform_private.root_frontdesk_borrowed_transaction(p_actor,t.id,p_issued_at,(p_input->>'expectedVersion')::integer,
    (p_input->>'requestId')::uuid,p_input->>'payloadHash',p_input->>'loginChannelId',p_input->>'liffId',(p_input->>'enabled')::boolean,
    (p_input->>'sourceTenantId')::uuid);
 END IF;
 IF p_command NOT IN ('get','replay') THEN SELECT * INTO STRICT t FROM platform_private.tenants WHERE id=t.id; END IF;
 RETURN platform_private.root_merchant_frontdesk_line_projection(t);
END $fn$;
REVOKE ALL ON FUNCTION public.platform_root_merchant_frontdesk_line(text,text,timestamptz,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_root_merchant_frontdesk_line(text,text,timestamptz,text,jsonb) TO service_role;
NOTIFY pgrst,'reload schema';

-- Reuse the existing module LINE transactions with a separate root-only
-- entry point. Their merchant permission predicates are NOT changed.
DO $install$
DECLARE item record; body text; prefix text; root_guard constant text :=
 'if public.platform_is_root_super_admin(p_actor) IS DISTINCT FROM true then raise exception ''PLATFORM_ADMIN_REQUIRED''; end if;';
BEGIN
 FOR item IN SELECT * FROM (VALUES
  ('platform_save_module_line_for_merchant','text,uuid,timestamptz,text,integer,uuid,text,jsonb,jsonb',
   'root_merchant_module_line_transaction',
   'perform platform_private.require_merchant_setting_access(p_actor,p_tenant_id,p_issued_at,''memberLineSettings'');'),
  ('platform_save_notification_route_for_merchant','text,uuid,timestamptz,text,text,text,integer,uuid,text,text,jsonb',
   'root_merchant_notification_transaction',
   'if p_purpose=''member'' then perform platform_private.require_merchant_setting_access(p_actor,p_tenant_id,p_issued_at,''memberLineSettings''); else perform platform_private.require_merchant_access(p_actor,p_tenant_id,p_issued_at); end if;')
 ) AS mapping(old_name,arg_types,new_name,guard)
 LOOP
  SELECT pg_get_functiondef(('public.'||item.old_name||'('||item.arg_types||')')::regprocedure) INTO STRICT body;
  prefix:='CREATE OR REPLACE FUNCTION public.'||item.old_name||'(';
  IF NOT starts_with(body,prefix) OR length(body)-length(replace(body,item.guard,''))<>length(item.guard)
    OR position('platform_private.booking_price_authority_lock()' IN body)=0
    OR position('where id=p_tenant_id for update' IN body)=0
    OR position('p_expected_version' IN body)=0
  THEN RAISE EXCEPTION 'ROOT_MERCHANT_MODULE_LINE_CONTRACT_CHANGED: %',item.old_name; END IF;
  body:='CREATE FUNCTION platform_private.'||item.new_name||'('||substr(body,length(prefix)+1);
  EXECUTE replace(body,item.guard,root_guard);
  EXECUTE 'REVOKE ALL ON FUNCTION platform_private.'||item.new_name||'('||item.arg_types||') FROM PUBLIC,anon,authenticated,service_role';
 END LOOP;
END $install$;

CREATE FUNCTION platform_private.root_merchant_module_line_projection(t platform_private.tenants,p_feature text)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path='' AS $fn$
DECLARE m jsonb; l jsonb; n jsonb; k text;
BEGIN
 IF p_feature IS NULL OR p_feature NOT IN ('membership','points','events','calendar','booking')
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 IF t.features->p_feature IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;
 m:=t.module_line->p_feature;
 l:=coalesce(m->'line',t.line_config,'{}'::jsonb);
 n:=m#>'{notifications,member}';
 k:=CASE p_feature WHEN 'membership' THEN 'memberLiffId' WHEN 'points' THEN 'pointsLiffId'
  WHEN 'events' THEN 'eventLiffId' WHEN 'calendar' THEN 'calendarLiffId' ELSE 'bookingLiffId' END;
 RETURN jsonb_build_object('tenantId',t.id,'business',t.slug,'feature',p_feature,'version',t.version,
  'allowMemberNotification',p_feature<>'calendar','adminChannelId',t.line_config->>'adminChannelId','adminLiffId',t.line_config->>'adminLiffId',
  'memberChannelId',l->>'memberChannelId','memberLiffId',l->>k,'messagingChannelId',l->>'messagingChannelId',
  'credentialsConfigured',CASE WHEN m IS NULL THEN t.credentials_configured ELSE coalesce(m->'credentialsConfigured'='true'::jsonb,false) END,
  'moduleConfigured',m IS NOT NULL,'ownerName',t.name,
  'notification',jsonb_build_object('mode',n->>'mode','channelId',n->>'channelId','verifiedAt',n->>'verifiedAt'));
END $fn$;
REVOKE ALL ON FUNCTION platform_private.root_merchant_module_line_projection(platform_private.tenants,text)
 FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.platform_root_merchant_module_line(
 p_actor text,p_slug text,p_issued_at timestamptz,p_feature text,p_command text,
 p_expected_version integer DEFAULT NULL,p_request_id uuid DEFAULT NULL,p_payload_hash text DEFAULT NULL,
 p_line jsonb DEFAULT NULL,p_mode text DEFAULT NULL,p_channel_id text DEFAULT NULL,p_envelope jsonb DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE t platform_private.tenants; result jsonb;
BEGIN
 IF p_command IS NULL OR p_command NOT IN ('get','line.save','notification.save')
  OR (p_command<>'get' AND (p_expected_version IS NULL OR p_expected_version<1
    OR p_request_id IS NULL OR coalesce(p_payload_hash,'') !~ '^[a-f0-9]{64}$'))
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 -- Same order as the native LINE writers. All authorities are verified inside
 -- the transaction before committing; never trust an earlier UI read.
 IF p_command<>'get' THEN
  PERFORM platform_private.booking_price_authority_lock();
  PERFORM pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));
 END IF;
 t:=platform_private.require_root_merchant_settings_target(p_actor,p_slug,p_issued_at);
 IF NOT EXISTS(SELECT 1 FROM platform_private.applications a
   WHERE a.tenant_id=t.id AND a.applicant_line_user_id=t.owner_line_user_id AND a.status='approved')
 THEN RAISE EXCEPTION 'PLATFORM_APPLICATION_NOT_APPROVED'; END IF;
 result:=platform_private.root_merchant_module_line_projection(t,p_feature);
 IF p_command='line.save' THEN
  PERFORM platform_private.root_merchant_module_line_transaction(p_actor,t.id,p_issued_at,p_feature,
    p_expected_version,p_request_id,p_payload_hash,p_line,p_envelope);
 ELSIF p_command='notification.save' THEN
  -- The booking administrator channel is managed by the independent existing
  -- root admin LINE/recipient page. Never retarget it through this form.
  IF p_mode IS NULL OR p_mode NOT IN ('custom','inherit','disabled')
   OR (p_mode='custom' AND (p_envelope IS NULL OR NOT coalesce(p_channel_id~'^[0-9]{5,30}$',false)))
  THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
  PERFORM platform_private.root_merchant_notification_transaction(p_actor,t.id,p_issued_at,p_feature,'member',
    p_mode,p_expected_version,p_request_id,p_payload_hash,p_channel_id,p_envelope);
 END IF;
 IF p_command<>'get' THEN
  SELECT * INTO STRICT t FROM platform_private.tenants WHERE id=t.id;
  result:=platform_private.root_merchant_module_line_projection(t,p_feature);
 END IF;
 RETURN result;
END $fn$;
REVOKE ALL ON FUNCTION public.platform_root_merchant_module_line(text,text,timestamptz,text,text,integer,uuid,text,jsonb,text,text,jsonb)
 FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_root_merchant_module_line(text,text,timestamptz,text,text,integer,uuid,text,jsonb,text,text,jsonb)
 TO service_role;
NOTIFY pgrst,'reload schema';

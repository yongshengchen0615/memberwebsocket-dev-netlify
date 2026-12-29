-- Fixed offer configuration reuses the original form, but saving a schedule
-- never runs the live issuance/notification job from a workbench request.
CREATE FUNCTION public.platform_root_native_fixed_offer_settings(
 p_slug text,p_session_hash text,p_action text,p_input jsonb DEFAULT '{}'::jsonb
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE a jsonb; t platform_private.tenants; actor text; issued timestamptz; profile text;
 id text; expected timestamptz; result jsonb:='{}'; data jsonb; settings jsonb; previous jsonb;
BEGIN
 IF p_action IS NULL OR p_action NOT IN ('admin.fixed-tickets.list','admin.fixed-tickets.save','admin.fixed-tickets.delete')
    OR jsonb_typeof(p_input) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 a:=public.platform_root_merchant_workbench_session(p_slug,'admin',p_session_hash);
 SELECT * INTO STRICT t FROM platform_private.tenants tenant WHERE tenant.id=(a->>'tenantId')::uuid;
 profile:=t.runtime_schema;
 IF p_action<>'admin.fixed-tickets.list' THEN
  PERFORM platform_private.booking_price_authority_lock();
  a:=platform_private.lock_root_native_workbench_session_target(p_slug,'admin',p_session_hash,t.id,profile);
  SELECT * INTO STRICT t FROM platform_private.tenants tenant WHERE tenant.id=t.id;
 END IF;
 actor:=a->>'actor'; issued:=(a->>'issuedAt')::timestamptz;
 IF t.features->'events' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;
 id:=p_input->>'id'; expected:=(p_input->>'expectedUpdatedAt')::timestamptz;
 IF (id IS NULL) IS DISTINCT FROM (expected IS NULL) OR (id IS NOT NULL AND id!~'^[A-Za-z0-9_-]{1,120}$')
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 IF p_action<>'admin.fixed-tickets.list' AND id IS NOT NULL THEN
  EXECUTE format('SELECT to_jsonb(f) FROM %I.fixed_ticket_templates f WHERE fixed_ticket_id=$1 AND deleted_at IS NULL FOR UPDATE',profile)
    INTO previous USING id;
  IF previous IS NULL THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
 END IF;
 IF p_action='admin.fixed-tickets.save' THEN
   settings:=p_input->'settings';
   IF jsonb_typeof(settings) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
   IF t.features->'calendar' IS DISTINCT FROM 'true'::jsonb THEN
     settings:=jsonb_set(settings,'{calendarEnabled}',coalesce(previous->'calendar_enabled','false'));
   END IF;
   IF t.entitlements->'membershipTierEnabled'='false'::jsonb THEN
     settings:=jsonb_set(settings,'{allowedTierKeys}',coalesce(previous->'allowed_tier_keys','["general","silver","gold","platinum"]'));
   END IF;
   data:=public.platform_root_merchant_fixed_ticket_settings(actor,p_slug,issued,id,expected,
      (p_input->>'requestId')::uuid,p_input->>'payloadHash',settings);
   result:=jsonb_build_object('savedId',data->'id');
 ELSIF p_action='admin.fixed-tickets.delete' THEN
   IF previous IS NULL OR (previous->>'updated_at')::timestamptz IS DISTINCT FROM expected
      THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
   EXECUTE format('UPDATE %I.fixed_ticket_templates SET status=''archived'',deleted_at=clock_timestamp(),
       updated_at=clock_timestamp(),updated_by=$1 WHERE fixed_ticket_id=$2',profile) USING actor,id;
   INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
    VALUES(actor,t.id,'ROOT_NATIVE_FIXED_OFFER_REMOVED',jsonb_build_object('fixedTicketId',id));
   result:=jsonb_build_object('deleted',true,'fixedTicketId',id);
 END IF;
 IF p_action<>'admin.fixed-tickets.list' THEN
   EXECUTE format('INSERT INTO %I.realtime_events(scope,event_type) VALUES
     (''event'',$1),(''calendar'',$1),(''admin'',$1)',profile) USING p_action;
 END IF;
 data:=public.platform_root_merchant_fixed_ticket_settings(actor,p_slug,issued);
 RETURN result||jsonb_build_object('templates',data->'templates');
END $fn$;
REVOKE ALL ON FUNCTION public.platform_root_native_fixed_offer_settings(text,text,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_root_native_fixed_offer_settings(text,text,text,jsonb) TO service_role;
NOTIFY pgrst,'reload schema';

-- Draft copies contain definition fields only, with no link to an issued
-- ticket, automatic calendar entry or reminder run.
CREATE FUNCTION public.platform_root_native_offer_copy(
 p_slug text,p_session_hash text,p_kind text,p_id text,p_title text,p_request_id uuid,p_payload_hash text
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE a jsonb; t platform_private.tenants; actor text; profile text; copied_id text; ticket_kind text;
 hash text; previous platform_private.requests; result jsonb;
BEGIN
 IF p_kind IS NULL OR p_kind NOT IN ('event','fixed') OR p_id IS NULL OR p_id!~'^[A-Za-z0-9_-]{1,120}$'
    OR char_length(btrim(coalesce(p_title,''))) NOT BETWEEN 1 AND 100 OR p_request_id IS NULL
    OR coalesce(p_payload_hash,'')!~'^[a-f0-9]{64}$' THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 a:=public.platform_root_merchant_workbench_session(p_slug,'admin',p_session_hash);
 SELECT * INTO STRICT t FROM platform_private.tenants tenant WHERE tenant.id=(a->>'tenantId')::uuid;
 profile:=t.runtime_schema;
 PERFORM platform_private.booking_price_authority_lock();
 a:=platform_private.lock_root_native_workbench_session_target(p_slug,'admin',p_session_hash,t.id,profile);
 SELECT * INTO STRICT t FROM platform_private.tenants tenant WHERE tenant.id=t.id;
 actor:=a->>'actor';
 IF t.features->'events' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));
 hash:=encode(sha256(convert_to(t.id::text||':'||p_payload_hash,'UTF8')),'hex');
 SELECT * INTO previous FROM platform_private.requests WHERE request_id=p_request_id;
 IF FOUND THEN
  IF previous.actor IS DISTINCT FROM actor OR previous.operation IS DISTINCT FROM 'native_root_offer_copy'
      OR previous.payload_hash IS DISTINCT FROM hash THEN RAISE EXCEPTION 'PLATFORM_REQUEST_CONFLICT'; END IF;
  RETURN previous.result;
 END IF;
 IF p_kind='event' THEN
  EXECUTE format('SELECT ticket_type FROM %I.event_tickets
     WHERE event_ticket_id=$1 AND deleted_at IS NULL AND fixed_ticket_template_id IS NULL
      AND referral_source_event_ticket_id IS NULL FOR SHARE',profile) INTO ticket_kind USING p_id;
 ELSE
  EXECUTE format('SELECT CASE schedule_type WHEN ''birthday_month'' THEN ''birthday'' ELSE ''fixed'' END
     FROM %I.fixed_ticket_templates WHERE fixed_ticket_id=$1 AND deleted_at IS NULL FOR SHARE',profile)
    INTO ticket_kind USING p_id;
 END IF;
 IF ticket_kind IS NULL THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
 IF NOT platform_private.activity_ticket_type_enabled(profile,ticket_kind) THEN RAISE EXCEPTION 'EVENT_TICKET_TYPE_DISABLED'; END IF;
 IF p_kind='event' THEN
  EXECUTE format($sql$
   INSERT INTO %1$I.event_tickets(event_ticket_id,title,ticket_type,description,usage_method,usage_instructions,prizes,status,
    starts_on,ends_on,validity_mode,validity_days,quota,requires_location,redemption_locations,allowed_tier_keys,accent,
    visibility_policy,required_service_ids,required_service_match_mode,required_service_groups,min_booking_amount_mode,
    min_booking_amount,min_booking_service_ids,min_booking_party_size,max_booking_party_size,activity_url,activity_link_name,
    created_by,updated_by)
   SELECT %1$I.new_public_id('EVT'),$2,ticket_type,description,usage_method,usage_instructions,prizes,'draft',
    starts_on,ends_on,validity_mode,validity_days,quota,requires_location,redemption_locations,allowed_tier_keys,accent,
    visibility_policy,required_service_ids,required_service_match_mode,required_service_groups,min_booking_amount_mode,
    min_booking_amount,min_booking_service_ids,min_booking_party_size,max_booking_party_size,activity_url,activity_link_name,$3,$3
   FROM %1$I.event_tickets WHERE event_ticket_id=$1 RETURNING event_ticket_id
  $sql$,profile) INTO copied_id USING p_id,btrim(p_title),actor;
 ELSE
  EXECUTE format($sql$
   INSERT INTO %1$I.fixed_ticket_templates(fixed_ticket_id,title,description,usage_method,usage_instructions,status,
    schedule_type,schedule_month,schedule_day,schedule_weekday,expiry_mode,expiry_date,expiry_days,quota,accent,
    allowed_tier_keys,requires_location,redemption_locations,notify_line,notify_time,calendar_enabled,created_by,updated_by)
   SELECT %1$I.new_public_id('FT'),$2,title_src.description,title_src.usage_method,title_src.usage_instructions,'draft',
    schedule_type,schedule_month,schedule_day,schedule_weekday,expiry_mode,expiry_date,expiry_days,quota,accent,
    allowed_tier_keys,requires_location,redemption_locations,false,notify_time,false,$3,$3
   FROM %1$I.fixed_ticket_templates title_src WHERE fixed_ticket_id=$1 RETURNING fixed_ticket_id
  $sql$,profile) INTO copied_id USING p_id,btrim(p_title),actor;
 END IF;
 IF copied_id IS NULL THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
 result:=jsonb_build_object('kind',p_kind,'publicId',copied_id,'status','draft');
 INSERT INTO platform_private.requests(request_id,actor,operation,payload_hash,result)
   VALUES(p_request_id,actor,'native_root_offer_copy',hash,result);
 INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
   VALUES(actor,t.id,'ROOT_NATIVE_OFFER_DRAFT_COPIED',jsonb_build_object('kind',p_kind,'sourceId',p_id,'createdId',copied_id));
 EXECUTE format('INSERT INTO %I.realtime_events(scope,event_type) VALUES (''event'',''admin.settings.copy''),(''admin'',''admin.settings.copy'')',profile);
 RETURN result;
END $fn$;
REVOKE ALL ON FUNCTION public.platform_root_native_offer_copy(text,text,text,text,text,uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_root_native_offer_copy(text,text,text,text,text,uuid,text) TO service_role;
NOTIFY pgrst,'reload schema';

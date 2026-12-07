-- A ticket's calendar setting is part of the same save transaction. Match
-- native-linked items or the exact link signature made by the older editor.
CREATE FUNCTION platform_private.sync_root_native_ticket_calendar(
 p_profile text,p_actor text,p_ticket_id text,p_enabled boolean,p_origin text
) RETURNS void LANGUAGE plpgsql VOLATILE SET search_path='' AS $fn$
DECLARE ticket jsonb; mirrors uuid[]; row_id uuid; link text;
BEGIN
 IF p_ticket_id IS NULL OR p_ticket_id!~'^[A-Za-z0-9_-]{1,120}$' THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 EXECUTE format('SELECT to_jsonb(t) FROM %I.event_tickets t WHERE event_ticket_id=$1
   AND referral_source_event_ticket_id IS NULL AND fixed_ticket_template_id IS NULL FOR UPDATE',p_profile)
  INTO ticket USING p_ticket_id;
 IF ticket IS NULL THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
 EXECUTE format($sql$
  SELECT array_agg(id ORDER BY (source_event_ticket_id=$1) DESC NULLS LAST,created_at,id) FROM (
    SELECT id,source_event_ticket_id,created_at FROM %I.calendar_items
    WHERE item_type='event' AND (source_event_ticket_id=$1 OR
       (source_event_ticket_id IS NULL AND link_url~$2)) FOR UPDATE
  ) rows
 $sql$,p_profile) INTO mirrors USING (ticket->>'id')::uuid,
    '^https?://[^/]+/event/[?]source=event-ticket-calendar&eventTicketId='||p_ticket_id||'$';
 IF NOT p_enabled THEN
  IF cardinality(mirrors)>0 THEN
   EXECUTE format('DELETE FROM %I.calendar_items WHERE id=ANY($1)',p_profile) USING mirrors;
  END IF;
  RETURN;
 END IF;
 IF p_origin IS NULL OR p_origin!~'^https?://[A-Za-z0-9.-]+(:[0-9]{1,5})?$' OR ticket->>'starts_on' IS NULL
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 link:=p_origin||'/event/?source=event-ticket-calendar&eventTicketId='||p_ticket_id;
 row_id:=mirrors[1];
 IF row_id IS NULL THEN
  EXECUTE format($sql$
   INSERT INTO %1$I.calendar_items(calendar_item_id,title,item_type,description,starts_on,ends_on,status,accent,
    allowed_tier_keys,visibility_policy,link_label,link_url,source_event_ticket_id,created_by,updated_by)
   VALUES(%1$I.new_public_id('CAL'),$1->>'title','event',$1->>'description',($1->>'starts_on')::date,
    ($1->>'ends_on')::date,$1->>'status','tier:lowest',ARRAY(SELECT jsonb_array_elements_text($1->'allowed_tier_keys')),
    $1->>'visibility_policy','查看活動票券',$2,($1->>'id')::uuid,$3,$3)
  $sql$,p_profile) USING ticket,link,p_actor;
 ELSE
  EXECUTE format($sql$
   UPDATE %I.calendar_items SET title=$1->>'title',description=$1->>'description',starts_on=($1->>'starts_on')::date,
    ends_on=($1->>'ends_on')::date,status=$1->>'status',accent='tier:lowest',visibility_policy=$1->>'visibility_policy',
    allowed_tier_keys=ARRAY(SELECT jsonb_array_elements_text($1->'allowed_tier_keys')),
    source_event_ticket_id=($1->>'id')::uuid,link_label='查看活動票券',link_url=$2,
    updated_by=$3,updated_at=clock_timestamp() WHERE id=$4
  $sql$,p_profile) USING ticket,link,p_actor,row_id;
  IF cardinality(mirrors)>1 THEN
   EXECUTE format('DELETE FROM %I.calendar_items WHERE id=ANY($1) AND id<>$2',p_profile) USING mirrors,row_id;
  END IF;
 END IF;
END $fn$;
REVOKE ALL ON FUNCTION platform_private.sync_root_native_ticket_calendar(text,text,text,boolean,text)
 FROM PUBLIC,anon,authenticated,service_role;

-- Original workbench offer editors. The existing settings writers continue to
-- enforce the ticket, scheduling, tier, service, quota and audit invariants.
CREATE FUNCTION public.platform_root_native_admin_offers(
 p_slug text,p_session_hash text,p_action text,p_input jsonb DEFAULT '{}'::jsonb
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE a jsonb; t platform_private.tenants; actor text; issued timestamptz; profile text;
 id text; expected timestamptz; event_module boolean; changed jsonb:='{}'; result jsonb;
 offers jsonb; services jsonb:='[]'; tiers jsonb:='[]'; previous jsonb; foreign_id uuid; claim_count bigint;
 rules jsonb; definition jsonb; repeated boolean;
BEGIN
 IF p_action IS NULL OR p_action NOT IN ('admin.event-tickets.list','admin.event-tickets.save','admin.event-tickets.delete',
    'admin.calendar-items.list','admin.calendar-items.save','admin.calendar-items.delete')
    OR jsonb_typeof(p_input) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 a:=public.platform_root_merchant_workbench_session(p_slug,'admin',p_session_hash);
 SELECT * INTO STRICT t FROM platform_private.tenants tenant WHERE tenant.id=(a->>'tenantId')::uuid;
 profile:=t.runtime_schema;
 IF p_action NOT IN ('admin.event-tickets.list','admin.calendar-items.list') THEN
  PERFORM platform_private.booking_price_authority_lock();
  a:=platform_private.lock_root_native_workbench_session_target(p_slug,'admin',p_session_hash,t.id,profile);
  SELECT * INTO STRICT t FROM platform_private.tenants tenant WHERE tenant.id=t.id;
 END IF;
 actor:=a->>'actor'; issued:=(a->>'issuedAt')::timestamptz;
 event_module:=p_action IN ('admin.event-tickets.list','admin.event-tickets.save','admin.event-tickets.delete');
 IF t.features->(CASE WHEN event_module THEN 'events' ELSE 'calendar' END) IS DISTINCT FROM 'true'::jsonb
 THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;
 id:=p_input->>'id'; expected:=(p_input->>'expectedUpdatedAt')::timestamptz;
 IF (id IS NULL) IS DISTINCT FROM (expected IS NULL) OR (id IS NOT NULL AND id!~'^[A-Za-z0-9_-]{1,120}$')
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 IF p_action IN ('admin.event-tickets.save','admin.event-tickets.delete') AND id IS NOT NULL THEN
  EXECUTE format('SELECT to_jsonb(e) FROM %I.event_tickets e WHERE event_ticket_id=$1
    AND deleted_at IS NULL AND referral_source_event_ticket_id IS NULL AND fixed_ticket_template_id IS NULL FOR UPDATE',profile)
    INTO previous USING id;
  IF previous IS NULL THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
 ELSIF p_action IN ('admin.calendar-items.save','admin.calendar-items.delete') AND id IS NOT NULL THEN
  EXECUTE format('SELECT to_jsonb(e) FROM %I.calendar_items e WHERE calendar_item_id=$1
    AND item_type=''event'' AND source_event_ticket_id IS NULL
    AND coalesce(link_url,'''')!~''[?&]source=event-ticket-calendar(&|$)'' FOR UPDATE',profile)
    INTO previous USING id;
  IF previous IS NULL THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
 END IF;
 IF p_action IN ('admin.event-tickets.save','admin.calendar-items.save') THEN
  definition:=p_input->'offer';
  IF jsonb_typeof(definition) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
  rules:=definition->'rules';
  -- Hidden entitlement-dependent fields remain byte-for-byte unchanged on
  -- existing definitions. Defaults for new definitions come from the same
  -- canonical validator, not a stale hidden browser control.
  IF t.entitlements->'membershipTierEnabled'='false'::jsonb THEN
   rules:=(rules-ARRAY['allowedTierKeys','visibilityPolicy'])
    || (platform_private.root_offer_rule_fields(previous)-ARRAY['requiredServiceIds','requiredServiceMatchMode',
         'requiredServiceGroups','minBookingAmountMode','minBookingAmount','minBookingServiceIds',
         'minBookingPartySize','maxBookingPartySize']);
  END IF;
  IF t.features->'booking' IS DISTINCT FROM 'true'::jsonb THEN
   rules:=(platform_private.root_offer_rule_fields(previous)-ARRAY['allowedTierKeys','visibilityPolicy'])
     || jsonb_build_object('allowedTierKeys',rules->'allowedTierKeys','visibilityPolicy',rules->'visibilityPolicy');
  END IF;
  definition:=jsonb_set(definition,'{rules}',rules);
  IF event_module THEN
   IF p_input ? 'calendarEnabled' AND (jsonb_typeof(p_input->'calendarEnabled') IS DISTINCT FROM 'boolean'
       OR t.features->'calendar' IS DISTINCT FROM 'true'::jsonb)
   THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;
   PERFORM pg_advisory_xact_lock(hashtextextended(((p_input->>'requestId')::uuid)::text,0));
   SELECT EXISTS(SELECT 1 FROM platform_private.requests WHERE request_id=(p_input->>'requestId')::uuid)
      INTO repeated;
   result:=public.platform_root_merchant_event_tickets(actor,p_slug,issued,id,expected,
     (p_input->>'requestId')::uuid,p_input->>'payloadHash',definition);
   IF p_input ? 'calendarEnabled' AND NOT repeated THEN
    PERFORM platform_private.sync_root_native_ticket_calendar(profile,actor,result->>'id',
       (p_input->>'calendarEnabled')::boolean,p_input->>'origin');
    EXECUTE format('INSERT INTO %I.realtime_events(scope,event_type) VALUES (''calendar'',''admin.event-tickets.save'')',profile);
   END IF;
  ELSE
   IF coalesce(definition->>'linkUrl','')~'[?&]source=event-ticket-calendar(&|$)'
   THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
   result:=public.platform_root_merchant_member_activities(actor,p_slug,issued,id,expected,
     (p_input->>'requestId')::uuid,p_input->>'payloadHash',definition);
  END IF;
  changed:=jsonb_build_object('savedId',result->'id');
 ELSIF p_action IN ('admin.event-tickets.delete','admin.calendar-items.delete') THEN
  IF previous IS NULL OR (previous->>'updated_at')::timestamptz IS DISTINCT FROM expected
  THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
  IF event_module THEN
   foreign_id:=(previous->>'id')::uuid;
   -- Mirror the existing deselection behavior; issued claims and their
   -- snapshots remain intact.
   EXECUTE format('UPDATE %I.event_tickets SET status=''archived'',deleted_at=clock_timestamp(),
       updated_at=clock_timestamp(),updated_by=$1 WHERE id=$2',profile) USING actor,foreign_id;
   EXECUTE format('SELECT count(*) FROM %I.event_ticket_claims WHERE event_ticket_id=$1',profile)
     INTO claim_count USING foreign_id;
   IF t.features->'calendar'='true'::jsonb THEN
    PERFORM platform_private.sync_root_native_ticket_calendar(profile,actor,id,false,NULL);
    EXECUTE format('INSERT INTO %I.realtime_events(scope,event_type) VALUES (''calendar'',''admin.event-tickets.delete'')',profile);
   END IF;
   result:=jsonb_build_object('deleted',true,'eventTicketId',id,'preservedClaimCount',claim_count);
  ELSE
   EXECUTE format('SELECT %I.apply_calendar_batch($1,$2)',profile) USING actor,
      jsonb_build_array(jsonb_build_object('action','delete','calendarItemId',id,'expectedUpdatedAt',expected));
   result:=jsonb_build_object('deleted',true,'calendarItemId',id);
  END IF;
  INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
    VALUES(actor,t.id,'ROOT_NATIVE_OFFER_REMOVED',jsonb_build_object('action',p_action,'id',id));
  EXECUTE format('INSERT INTO %I.realtime_events(scope,event_type) VALUES ($1,$2),(''admin'',$2)',profile)
    USING CASE WHEN event_module THEN 'event' ELSE 'calendar' END,p_action;
  RETURN result;
 END IF;
 IF event_module THEN
  -- Only top-level manual ticket definitions are settings; generated
  -- referral/fixed instances and individual claim rows are not returned.
  EXECUTE format($sql$
   WITH definitions AS (
    SELECT id,event_ticket_id,title,ticket_type,description,usage_method,usage_instructions,prizes,status,
     starts_on,ends_on,validity_mode,validity_days,quota,requires_location,redemption_locations,allowed_tier_keys,
     visibility_policy,required_service_ids,required_service_match_mode,required_service_groups,min_booking_amount_mode,
     min_booking_amount,min_booking_service_ids,min_booking_party_size,max_booking_party_size,created_at,updated_at
    FROM %1$I.event_tickets WHERE deleted_at IS NULL AND referral_source_event_ticket_id IS NULL
      AND fixed_ticket_template_id IS NULL AND ($1 IS NULL OR event_ticket_id=$1)
   ), ids AS (SELECT coalesce(array_agg(id),'{}'::uuid[]) value FROM definitions)
   SELECT coalesce(jsonb_agg((to_jsonb(d)-'id')||jsonb_build_object(
    'claimed_count',coalesce(c.claimed_count,0),'used_count',coalesce(u.used_count,0))
    ORDER BY d.created_at DESC,d.event_ticket_id),'[]')
   FROM definitions d LEFT JOIN %1$I.event_ticket_claim_counts((SELECT value FROM ids)) c ON c.event_ticket_id=d.id
    LEFT JOIN %1$I.event_ticket_used_counts((SELECT value FROM ids)) u ON u.event_ticket_id=d.id
  $sql$,profile) INTO offers USING changed->>'savedId';
 ELSE
  EXECUTE format($sql$
   SELECT coalesce(jsonb_agg(to_jsonb(i) ORDER BY i.starts_on,i.created_at,i.calendar_item_id),'[]') FROM (
    SELECT calendar_item_id,title,item_type,description,starts_on,ends_on,status,accent,allowed_tier_keys,visibility_policy,
      link_label,link_url,required_service_ids,required_service_match_mode,required_service_groups,min_booking_amount_mode,
      min_booking_amount,min_booking_service_ids,min_booking_party_size,max_booking_party_size,created_at,updated_at
    FROM %I.calendar_items WHERE item_type='event'
      AND ($1 IS NULL OR calendar_item_id=$1)
   ) i
  $sql$,profile) INTO offers USING changed->>'savedId';
 END IF;
 IF t.features->'booking'='true'::jsonb AND changed='{}' THEN
  EXECUTE format($sql$
    SELECT coalesce(jsonb_agg(jsonb_build_object('serviceId',id,'title',title,'serviceType',service_type,'isActive',is_active)
       ORDER BY created_at,id),'[]') FROM %I.booking_services WHERE deleted_at IS NULL
       AND id<>'00000000-0000-4000-8000-000000000010'::uuid
  $sql$,profile) INTO services;
 END IF;
 IF t.features->'membership'='true'::jsonb AND t.entitlements->'membershipTierEnabled' IS DISTINCT FROM 'false'::jsonb THEN
  EXECUTE format($sql$
    SELECT coalesce(jsonb_agg(jsonb_build_object('tierKey',tier_key,'styleKey',style_key) ORDER BY tier_key),'[]')
    FROM %I.membership_tier_settings
  $sql$,profile) INTO tiers;
 END IF;
 RETURN changed||jsonb_build_object('offers',offers,'bookingServices',services,'tiers',tiers,
    'tiersEnabled',t.entitlements->'membershipTierEnabled' IS DISTINCT FROM 'false'::jsonb);
END $fn$;
REVOKE ALL ON FUNCTION public.platform_root_native_admin_offers(text,text,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_root_native_admin_offers(text,text,text,jsonb) TO service_role;
NOTIFY pgrst,'reload schema';

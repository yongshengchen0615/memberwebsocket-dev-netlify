-- Same-tenant "copy settings" while tickets are closed. Create only a private
-- draft; read only definitions, never issuance, usage or member records.
CREATE FUNCTION public.platform_root_native_offer_draft_copy(
 p_slug text,p_session_hash text,p_kind text,p_id text,p_title text,p_source_version timestamptz,p_request_id uuid,p_payload_hash text
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $copy$
DECLARE a jsonb; t platform_private.tenants; tid uuid; s jsonb; offer jsonb; copied jsonb; new_id text;
 h text; prior platform_private.requests; result jsonb; business_profile text; pinned boolean; draft_link jsonb; base_version timestamptz; inherited_link jsonb;
BEGIN
 IF p_kind IS NULL OR p_kind NOT IN ('event','fixed') OR p_id IS NULL OR p_id!~'^[A-Za-z0-9_-]{1,120}$'
    OR char_length(btrim(coalesce(p_title,''))) NOT BETWEEN 1 AND 100
    OR p_source_version IS NULL OR NOT isfinite(p_source_version)
    OR p_request_id IS NULL OR coalesce(p_payload_hash,'')!~'^[a-f0-9]{64}$'
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 a:=public.platform_root_merchant_workbench_session(p_slug,'admin',p_session_hash);
 tid:=(a->>'tenantId')::uuid;
 SELECT * INTO STRICT t FROM platform_private.tenants WHERE id=tid;
 business_profile:=t.runtime_schema;
 PERFORM platform_private.booking_price_authority_lock();
 a:=platform_private.lock_root_native_workbench_session_target(p_slug,'admin',p_session_hash,tid,business_profile);
 SELECT * INTO STRICT t FROM platform_private.tenants WHERE id=tid;
 IF t.features->'events'='true'::jsonb THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));
 h:=encode(sha256(convert_to(t.id::text||':'||p_payload_hash,'UTF8')),'hex');
 SELECT * INTO prior FROM platform_private.requests WHERE request_id=p_request_id;
 IF FOUND THEN
  IF prior.actor IS DISTINCT FROM a->>'actor' OR prior.operation<>'native_root_closed_offer_copy'
     OR prior.payload_hash IS DISTINCT FROM h THEN RAISE EXCEPTION 'PLATFORM_REQUEST_CONFLICT'; END IF;
  RETURN prior.result;
 END IF;
 IF p_kind='event' THEN
  SELECT d.projected,d.definition->'link',d.base_version INTO s,draft_link,base_version FROM platform_private.root_new_event_ticket_drafts d WHERE d.tenant_id=tid AND d.event_ticket_id=p_id;
  pinned:=FOUND;
  IF NOT pinned THEN
   EXECUTE format('SELECT updated_at=$2 FROM %I.event_tickets WHERE event_ticket_id=$1 AND deleted_at IS NULL
    AND fixed_ticket_template_id IS NULL AND referral_source_event_ticket_id IS NULL FOR SHARE',business_profile)
    INTO pinned USING p_id,p_source_version;
   IF pinned IS TRUE THEN
    SELECT value INTO STRICT s FROM platform_private.root_closed_event_ticket_settings(business_profile,p_id) value;
   END IF;
  END IF;
  IF s IS NULL OR (s->>'updated_at')::timestamptz IS DISTINCT FROM p_source_version THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
  IF base_version IS NOT NULL AND draft_link IS NULL THEN
   EXECUTE format('SELECT jsonb_build_object(''activity_url'',activity_url,''activity_link_name'',activity_link_name)
    FROM %I.event_tickets WHERE event_ticket_id=$1 AND updated_at=$2 AND deleted_at IS NULL
    AND fixed_ticket_template_id IS NULL AND referral_source_event_ticket_id IS NULL FOR SHARE',business_profile)
    INTO inherited_link USING p_id,base_version;
   IF inherited_link IS NULL THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
   s:=s||inherited_link;
  END IF;
  offer:=jsonb_build_object('definition',jsonb_build_object(
    'title',btrim(p_title),'description',s->'description','usageMethod',s->'usage_method','usageInstructions',s->'usage_instructions',
    'ticketType',s->'ticket_type','prizes',s->'prizes','status','draft',
    'requiresLocation',s->'requires_location','redemptionLocations',s->'redemption_locations'),
   'rules',platform_private.root_offer_rule_fields(s),
   'startsOn',s->'starts_on','endsOn',s->'ends_on','validityMode',s->'validity_mode','validityDays',s->'validity_days','quota',s->'quota');
  IF draft_link IS NOT NULL THEN
   offer:=offer||jsonb_build_object('link',draft_link||'{"expectedUrl":"","expectedLabel":""}'::jsonb);
  ELSIF coalesce(s->>'activity_url','')<>'' THEN
   offer:=offer||jsonb_build_object('link',jsonb_build_object('url',s->>'activity_url','label',coalesce(s->>'activity_link_name',''),
    'expectedUrl','','expectedLabel',''));
  END IF;
  PERFORM platform_private.validate_root_offer_rules(t,offer->'rules',NULL);
  copied:=platform_private.root_closed_new_event_ticket(t,a,'admin.event-tickets.save',
    jsonb_build_object('offer',offer,'calendarEnabled',false,'requestId',gen_random_uuid(),'payloadHash',p_payload_hash));
  new_id:=copied#>>'{offers,0,event_ticket_id}';
 ELSE
  SELECT d.projection INTO s FROM platform_private.root_fixed_ticket_drafts d WHERE d.tenant_id=tid AND d.draft_id=p_id;
  pinned:=FOUND;
  IF NOT pinned THEN
   EXECUTE format('SELECT updated_at=$2 FROM %I.fixed_ticket_templates WHERE fixed_ticket_id=$1 AND deleted_at IS NULL FOR SHARE',business_profile)
    INTO pinned USING p_id,p_source_version;
   IF pinned IS TRUE THEN
    SELECT value INTO STRICT s FROM platform_private.root_closed_fixed_ticket_templates(business_profile,tid,p_id) value;
   END IF;
  END IF;
  IF s IS NULL OR (s->>'updatedAt')::timestamptz IS DISTINCT FROM p_source_version THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
  IF t.entitlements->'membershipTierEnabled'='false'::jsonb
   AND s->'allowedTierKeys' IS DISTINCT FROM '["general","silver","gold","platinum"]'::jsonb
  THEN RAISE EXCEPTION 'MEMBERSHIP_TIER_DISABLED'; END IF;
  offer:=(s-ARRAY['id','updatedAt','existingDefinition','hasPendingDefinition'])||
   jsonb_build_object('definition',(s->'definition')||jsonb_build_object('title',btrim(p_title),'status','draft'),
    'calendarEnabled',false,'notifyLine',false);
  copied:=platform_private.root_closed_fixed_ticket(t,a,'admin.fixed-tickets.save',
    jsonb_build_object('settings',offer,'requestId',gen_random_uuid(),'payloadHash',p_payload_hash));
  new_id:=copied->>'savedId';
 END IF;
 IF new_id IS NULL THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
 result:=jsonb_build_object('kind',p_kind,'publicId',new_id,'status','draft','pendingActivation',true);
 INSERT INTO platform_private.requests(request_id,actor,operation,payload_hash,result)
   VALUES(p_request_id,a->>'actor','native_root_closed_offer_copy',h,result);
 INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
   VALUES(a->>'actor',tid,'ROOT_NATIVE_CLOSED_OFFER_DRAFT_COPIED',jsonb_build_object('kind',p_kind,'sourceId',p_id,'createdId',new_id));
 RETURN result;
END $copy$;
REVOKE ALL ON FUNCTION public.platform_root_native_offer_draft_copy(text,text,text,text,text,timestamptz,uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_root_native_offer_draft_copy(text,text,text,text,text,timestamptz,uuid,text) TO service_role;
NOTIFY pgrst,'reload schema';

-- A direct award is a physical claim, not a change to the campaign.
-- The default preserves historical, automatic and normally transferred claims.
CREATE FUNCTION platform_private.install_direct_event_ticket_claim_source(s text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $install$
DECLARE
 rule record; f regprocedure; source text; patched text; anchor text; mark text;
 original text; canonical text; matches integer;
BEGIN
 IF s IS NULL OR (s<>'public' AND (s !~ '^business_[0-9a-f]{32}$'
    OR NOT EXISTS(SELECT 1 FROM platform_private.tenants WHERE runtime_schema=s)))
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_BUSINESS_SCHEMA'; END IF;
 EXECUTE format('ALTER TABLE %I.event_ticket_claims ADD COLUMN IF NOT EXISTS administrator_issued boolean NOT NULL DEFAULT false',s);
 -- Change only the tier predicate of each exact redemption entry point. Other
 -- claim and campaign restrictions stay outside the exception.
 FOR rule IN SELECT * FROM (VALUES
   ('redeem_event_ticket(text,text,jsonb)','v_tier = any(v_event.allowed_tier_keys)','%1$I.tier_allows(v_tier,v_event.allowed_tier_keys)','v_claim.administrator_issued'),
   ('redeem_event_tickets_for_booking_request(text,text[],text,jsonb,uuid)','v_tier = any(v_event.allowed_tier_keys)','%1$I.tier_allows(v_tier,v_event.allowed_tier_keys)','v_claim.administrator_issued'),
   ('redeem_event_tickets_with_location(text,text[],text,jsonb)','v_tier = any(v_event.allowed_tier_keys)','%1$I.tier_allows(v_tier,v_event.allowed_tier_keys)','v_claim.administrator_issued'),
   ('replace_booking_benefit_selections_request(uuid,uuid,jsonb)','v_tier = any(v_event.allowed_tier_keys)','%1$I.tier_allows(v_tier,v_event.allowed_tier_keys)',
     'EXISTS (SELECT 1 FROM %1$I.event_ticket_claims admin_award WHERE admin_award.claim_id=v_ref AND admin_award.member_id=p_member_id AND admin_award.administrator_issued)'),
   ('validate_snapshot_ticket_selection(uuid,uuid,jsonb,text)','%1$I.current_tier_key(p_member)=any(e.allowed_tier_keys)','%1$I.tier_allows(%1$I.current_tier_key(p_member),e.allowed_tier_keys)','c.administrator_issued'),
   ('count_today_usable_event_tickets(text)','v_tier=any(e.allowed_tier_keys)','%1$I.tier_allows(v_tier,e.allowed_tier_keys)','c.administrator_issued')
 ) AS rules(signature, baseline, current, claim_marker)
 LOOP
   f:=to_regprocedure(format('%I.%s',s,rule.signature));
   IF f IS NULL THEN RAISE EXCEPTION 'DIRECT_EVENT_TICKET_POLICY_MISSING: %.%',s,rule.signature; END IF;
   source:=pg_get_functiondef(f);
   original:=format(rule.baseline,s);
   canonical:=format(rule.current,s);
   mark:=format(rule.claim_marker,s);
   anchor:=CASE WHEN strpos(source,canonical)>0 THEN canonical ELSE original END;
   patched:=format('(%s OR %s)',anchor,mark);
   IF strpos(source,patched)>0 THEN CONTINUE; END IF;
   matches:=(length(source)-length(replace(source,anchor,'')))/length(anchor);
   IF matches<>1 THEN RAISE EXCEPTION 'DIRECT_EVENT_TICKET_POLICY_MISMATCH: %.%',s,rule.signature; END IF;
   EXECUTE replace(source,anchor,patched);
 END LOOP;
END $install$;
REVOKE ALL ON FUNCTION platform_private.install_direct_event_ticket_claim_source(text) FROM PUBLIC,anon,authenticated,service_role;

DO $existing$
DECLARE s text;
BEGIN
 PERFORM platform_private.install_direct_event_ticket_claim_source('public');
 FOR s IN SELECT runtime_schema FROM platform_private.tenants WHERE runtime_schema IS NOT NULL
 LOOP PERFORM platform_private.install_direct_event_ticket_claim_source(s); END LOOP;
END $existing$;

ALTER FUNCTION public.platform_provision_business(uuid) RENAME TO platform_provision_business_before_root_direct_event_ticket;
REVOKE ALL ON FUNCTION public.platform_provision_business_before_root_direct_event_ticket(uuid) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.platform_provision_business(p_tenant_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $provision$
DECLARE s text;
BEGIN
 PERFORM public.platform_provision_business_before_root_direct_event_ticket(p_tenant_id);
 SELECT runtime_schema INTO STRICT s FROM platform_private.tenants WHERE id=p_tenant_id;
 PERFORM platform_private.install_direct_event_ticket_claim_source(s);
END $provision$;
REVOKE ALL ON FUNCTION public.platform_provision_business(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_provision_business(uuid) TO service_role;

CREATE FUNCTION public.platform_root_native_member_event_ticket_catalog(p_slug text,p_session_hash text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $catalog$
DECLARE
 a jsonb; t platform_private.tenants; result jsonb;
 today date := (clock_timestamp() AT TIME ZONE 'Asia/Taipei')::date;
BEGIN
 a:=public.platform_root_merchant_workbench_session(p_slug,'admin',p_session_hash);
 SELECT * INTO STRICT t FROM platform_private.tenants WHERE id=(a->>'tenantId')::uuid;
 a:=platform_private.lock_root_native_workbench_session_target(p_slug,'admin',p_session_hash,t.id,t.runtime_schema);
 SELECT x.* INTO STRICT t FROM platform_private.tenants x WHERE x.id=t.id;
 IF (t.features @> '{"membership":true,"events":true}'::jsonb) IS DISTINCT FROM true
 THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;
 EXECUTE format($list$
   SELECT jsonb_build_object('tickets',coalesce(jsonb_agg(
     jsonb_build_object('eventId',e.id,'title',e.title,'type',e.kind,'endsOn',e.ends_on)
     ORDER BY e.title,e.id),'[]'::jsonb))
   FROM (
     SELECT x.id,x.title,x.ends_on, CASE
       WHEN x.fixed_ticket_template_id IS NULL THEN x.ticket_type
       WHEN f.schedule_type='birthday_month' THEN 'birthday' ELSE 'fixed' END AS kind
     FROM %1$I.event_tickets x LEFT JOIN %1$I.fixed_ticket_templates f ON f.id=x.fixed_ticket_template_id
     WHERE x.status='active' AND x.deleted_at IS NULL
       AND (x.starts_on IS NULL OR x.starts_on<=$1) AND (x.ends_on IS NULL OR x.ends_on>=$1)
   ) e
   WHERE platform_private.activity_ticket_type_enabled($2,e.kind)
 $list$,t.runtime_schema) INTO result USING today,t.runtime_schema;
 IF (a->>'sessionExpiresAt')::timestamptz<=clock_timestamp() THEN RAISE EXCEPTION 'WORKBENCH_SESSION_INVALID'; END IF;
 RETURN result;
END $catalog$;
REVOKE ALL ON FUNCTION public.platform_root_native_member_event_ticket_catalog(text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_root_native_member_event_ticket_catalog(text,text) TO service_role;

CREATE FUNCTION public.platform_root_native_member_direct_event_ticket(
 p_slug text,p_session_hash text,p_line_user_id text,p_event_id uuid,p_request_id uuid
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $issue$
DECLARE
 a jsonb; t platform_private.tenants; prior platform_private.requests;
 actor_id text; payload_hash text; target record; event record; schedule_kind text; kind text;
 claim_ref text; saved jsonb; today date := (clock_timestamp() AT TIME ZONE 'Asia/Taipei')::date;
BEGIN
 IF p_line_user_id IS NULL OR p_line_user_id !~ '^U[0-9a-f]{32}$' OR p_event_id IS NULL OR p_request_id IS NULL
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 a:=public.platform_root_merchant_workbench_session(p_slug,'admin',p_session_hash);
 SELECT * INTO STRICT t FROM platform_private.tenants WHERE id=(a->>'tenantId')::uuid;
 a:=platform_private.lock_root_native_workbench_session_target(p_slug,'admin',p_session_hash,t.id,t.runtime_schema);
 SELECT x.* INTO STRICT t FROM platform_private.tenants x WHERE x.id=t.id;
 IF t.features->'membership' IS DISTINCT FROM 'true'::jsonb OR t.features->'events' IS DISTINCT FROM 'true'::jsonb
 THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;
 actor_id:=a->>'actor';
 PERFORM pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));
 payload_hash:=encode(sha256(convert_to(jsonb_build_array(t.id,p_line_user_id,p_event_id)::text,'UTF8')),'hex');
 SELECT * INTO prior FROM platform_private.requests WHERE request_id=p_request_id;
 IF (a->>'sessionExpiresAt')::timestamptz<=clock_timestamp() THEN RAISE EXCEPTION 'WORKBENCH_SESSION_INVALID'; END IF;
 IF FOUND THEN
   IF prior.actor IS DISTINCT FROM actor_id OR prior.operation IS DISTINCT FROM 'root_native_member_direct_event_ticket'
      OR prior.payload_hash IS DISTINCT FROM payload_hash THEN RAISE EXCEPTION 'PLATFORM_REQUEST_CONFLICT'; END IF;
   RETURN prior.result;
 END IF;
 -- Match redemption's member-first lock order.
 EXECUTE format('SELECT id,status,membership_status,is_test_account FROM %I.members WHERE line_user_id=$1 FOR UPDATE',t.runtime_schema)
   INTO target USING p_line_user_id;
 IF target.id IS NULL OR target.status<>'active' OR target.membership_status<>'active' OR target.is_test_account IS TRUE
 THEN RAISE EXCEPTION 'PLATFORM_MEMBER_NOT_FOUND'; END IF;
 EXECUTE format('SELECT * FROM %I.event_tickets WHERE id=$1 FOR UPDATE',t.runtime_schema)
  INTO event USING p_event_id;
 IF event.id IS NULL THEN RAISE EXCEPTION 'PLATFORM_DIRECT_EVENT_TICKET_NOT_FOUND'; END IF;
 IF event.status<>'active' OR event.deleted_at IS NOT NULL
    OR today<event.starts_on OR today>event.ends_on THEN RAISE EXCEPTION 'PLATFORM_DIRECT_EVENT_TICKET_CLOSED'; END IF;
 kind:=event.ticket_type;
 IF event.fixed_ticket_template_id IS NOT NULL THEN
   EXECUTE format('SELECT schedule_type FROM %I.fixed_ticket_templates WHERE id=$1',t.runtime_schema)
    INTO schedule_kind USING event.fixed_ticket_template_id;
   kind:=CASE WHEN schedule_kind='birthday_month' THEN 'birthday' ELSE 'fixed' END;
 END IF;
 IF NOT platform_private.activity_ticket_type_enabled(t.runtime_schema,kind)
 THEN RAISE EXCEPTION 'EVENT_TICKET_TYPE_DISABLED'; END IF;
 IF (a->>'sessionExpiresAt')::timestamptz<=clock_timestamp() THEN RAISE EXCEPTION 'WORKBENCH_SESSION_INVALID'; END IF;
 -- The existing expiry trigger computes a relative deadline for this award.
 EXECUTE format($write$INSERT INTO %1$I.event_ticket_claims(
   claim_id,event_ticket_id,member_id,ticket_type,ticket_title,ticket_description,usage_method,usage_instructions,prizes,administrator_issued)
   VALUES(%1$I.new_public_id('EC'),$1,$2,$3,$4,$5,$6,$7,$8,true) RETURNING claim_id$write$,t.runtime_schema)
   INTO claim_ref USING event.id,target.id,event.ticket_type,event.title,event.description,event.usage_method,event.usage_instructions,event.prizes;
 EXECUTE format($audit$INSERT INTO %1$I.audit_logs(audit_id,actor_line_user_id,actor_role,action,target_type,target_id,result,detail)
   VALUES(%1$I.new_public_id('AUD'),$1,'platform-root','admin.member-event-tickets.issue','event_ticket_claim',$2,'success',
     jsonb_build_object('memberId',$3,'eventId',$4,'source','administrator'))$audit$,t.runtime_schema)
   USING actor_id,claim_ref,target.id,event.id;
 INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
   VALUES(actor_id,t.id,'ROOT_NATIVE_MEMBER_DIRECT_EVENT_TICKET',jsonb_build_object('claimId',claim_ref,'eventId',event.id));
 saved:=jsonb_build_object('claimId',claim_ref,'sourceLabel','管理員發放');
 INSERT INTO platform_private.requests(request_id,actor,operation,payload_hash,result)
   VALUES(p_request_id,actor_id,'root_native_member_direct_event_ticket',payload_hash,saved);
 RETURN saved;
END $issue$;
REVOKE ALL ON FUNCTION public.platform_root_native_member_direct_event_ticket(text,text,text,uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_root_native_member_direct_event_ticket(text,text,text,uuid,uuid) TO service_role;
NOTIFY pgrst,'reload schema';

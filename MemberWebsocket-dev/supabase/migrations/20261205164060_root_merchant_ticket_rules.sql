-- Only the same per-merchant global rules exposed in the normal settings
-- tabs. The command cannot read, issue or redeem a ticket.
CREATE FUNCTION public.platform_root_merchant_ticket_rules(
 p_actor text,p_slug text,p_issued_at timestamptz,p_rule text,
 p_expected_updated_at timestamptz DEFAULT NULL,p_value jsonb DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE t platform_private.tenants; tbl text; col text; r jsonb; kind text; evt text; scopes text[];
BEGIN
 IF p_rule IS NULL OR p_rule NOT IN ('pointcard-limit','event-ticket-limit','visibility')
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 t:=platform_private.require_root_merchant_settings_target(p_actor,p_slug,p_issued_at);
 IF (p_rule IN ('pointcard-limit','visibility') AND t.features->'points' IS DISTINCT FROM 'true'::jsonb)
  OR (p_rule IN ('event-ticket-limit','visibility') AND t.features->'events' IS DISTINCT FROM 'true'::jsonb)
 THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;
 IF p_rule='visibility' AND t.entitlements->'membershipTierEnabled'='false'::jsonb THEN RAISE EXCEPTION 'MEMBERSHIP_TIER_DISABLED'; END IF;
 IF p_rule='pointcard-limit' THEN
  tbl:='point_card_settings';col:='max_tickets_per_redemption';evt:='admin.pointcard.settings.save';scopes:=ARRAY[]::text[];
 ELSIF p_rule='event-ticket-limit' THEN
  tbl:='event_ticket_settings';col:='max_tickets_per_day';evt:='admin.event-ticket.settings.save';scopes:=ARRAY['event','admin'];
 ELSE
  tbl:='event_ticket_settings';col:='visibility_policy';evt:='admin.ticket-visibility.save';scopes:=ARRAY['event','booking','calendar','admin'];
 END IF;
 IF p_value IS NOT NULL THEN
  IF p_expected_updated_at IS NULL OR
    (p_rule='visibility' AND (jsonb_typeof(p_value) IS DISTINCT FROM 'string'
     OR (p_value#>>'{}') NOT IN ('eligible_only','higher_preview')))
    OR (p_rule<>'visibility' AND (jsonb_typeof(p_value) IS DISTINCT FROM 'number'
     OR (p_value#>>'{}') !~ '^(0|[1-9]|[1-4][0-9]|50)$'))
  THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
  kind:=CASE WHEN p_rule='visibility' THEN 'text' ELSE 'integer' END;
  EXECUTE format('update %I.%I set %I=($1#>>''{}'')::%s,updated_by=$2,updated_at=clock_timestamp()
   where id=1 and updated_at=$3 returning jsonb_build_object(''value'',%I,''updatedAt'',updated_at)',
   t.runtime_schema,tbl,col,kind,col) INTO r USING p_value,p_actor,p_expected_updated_at;
  IF r IS NULL THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
  IF cardinality(scopes)>0 THEN
   EXECUTE format('insert into %I.realtime_events(scope,event_type) select unnest($1),$2',t.runtime_schema) USING scopes,evt;
  END IF;
  INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
   VALUES(p_actor,t.id,'ROOT_MERCHANT_TICKET_RULE_UPDATED',jsonb_build_object('rule',p_rule,'policy',p_value));
 ELSE
  EXECUTE format('select jsonb_build_object(''value'',%I,''updatedAt'',updated_at) from %I.%I where id=1',
   col,t.runtime_schema,tbl) INTO r;
 END IF;
 IF r IS NULL THEN RAISE EXCEPTION 'BUSINESS_FORBIDDEN'; END IF;
 RETURN r||jsonb_build_object('business',t.slug,'rule',p_rule);
END $fn$;
REVOKE ALL ON FUNCTION public.platform_root_merchant_ticket_rules(text,text,timestamptz,text,timestamptz,jsonb)
 FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_root_merchant_ticket_rules(text,text,timestamptz,text,timestamptz,jsonb)
 TO service_role;
NOTIFY pgrst,'reload schema';

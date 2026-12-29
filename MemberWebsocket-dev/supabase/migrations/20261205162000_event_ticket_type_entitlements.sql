-- The optional list keeps legacy rows and older clients compatible. An explicit
-- empty array re-enables the optional types; an omitted key preserves policy.
CREATE OR REPLACE FUNCTION platform_private.valid_entitlements(p jsonb)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path='' AS $$
DECLARE k text; n integer; disabled jsonb;
BEGIN
 IF p IS NULL OR jsonb_typeof(p)<>'object' THEN RETURN false; END IF;
 IF p ? 'disabledEventTicketTypes' THEN
  disabled:=p->'disabledEventTicketTypes';
  IF jsonb_typeof(disabled)<>'array' OR jsonb_array_length(disabled)>5 THEN RETURN false; END IF;
  IF EXISTS(SELECT FROM jsonb_array_elements(disabled) item
    WHERE item NOT IN ('"lottery"'::jsonb,'"referral"'::jsonb,'"membership_join"'::jsonb,'"fixed"'::jsonb,'"birthday"'::jsonb))
    OR (SELECT count(DISTINCT item) FROM jsonb_array_elements(disabled) item)<>jsonb_array_length(disabled)
  THEN RETURN false; END IF;
  p:=p-'disabledEventTicketTypes';
 END IF;
 IF NOT (p ?& ARRAY['membershipTiers','membershipTierEnabled','pointCardLimit','pointLotteryEnabled',
                      'eventTicketLimit','monthlyActivityLimit','technicianLimit'])
 THEN RETURN false; END IF;
 SELECT count(*) INTO n FROM jsonb_object_keys(p);
 IF n<>7 OR jsonb_typeof(p->'membershipTiers')<>'array'
    OR p->'membershipTiers' <> '["general","silver","gold","platinum"]'::jsonb
    OR jsonb_typeof(p->'membershipTierEnabled')<>'boolean'
    OR jsonb_typeof(p->'pointLotteryEnabled')<>'boolean'
 THEN RETURN false; END IF;
 FOREACH k IN ARRAY ARRAY['pointCardLimit','eventTicketLimit','monthlyActivityLimit','technicianLimit'] LOOP
   IF p->k <> 'null'::jsonb AND (jsonb_typeof(p->k)<>'number' OR
      (p->>k) !~ '^(0|[1-9][0-9]{0,4})$')
   THEN RETURN false; END IF;
 END LOOP;
 RETURN true;
EXCEPTION WHEN others THEN RETURN false;
END $$;

-- Preserve the already-deployed root checks, tenant CAS, request ledger,
-- unrelated entitlement fields and shared-frontdesk behavior.
DO $patch$
DECLARE src text;
 marker constant text:='SET features=v_grants,entitlements=p_entitlements,';
 audit_marker constant text:=$sql$'features',v_grants,'entitlements',p_entitlements$sql$;
 replacement constant text:=$sql$SET features=v_grants,entitlements=CASE
    WHEN NOT (p_entitlements ? 'disabledEventTicketTypes') AND current_tenant.entitlements ? 'disabledEventTicketTypes'
    THEN p_entitlements || jsonb_build_object('disabledEventTicketTypes',current_tenant.entitlements->'disabledEventTicketTypes')
    ELSE p_entitlements END,$sql$;
BEGIN
 SELECT pg_get_functiondef('public.platform_update_tenant_feature_entitlements(text,uuid,integer,jsonb,jsonb,uuid,text)'::regprocedure) INTO STRICT src;
 IF position(marker IN src)=0 OR position(audit_marker IN src)=0 THEN RAISE EXCEPTION 'EVENT_TICKET_ENTITLEMENTS_WRITER_CONTRACT'; END IF;
 EXECUTE replace(replace(src,marker,replacement),audit_marker,
   $sql$'features',v_grants,'entitlements',current_tenant.entitlements$sql$);
END $patch$;

COMMENT ON COLUMN platform_private.tenants.entitlements IS
 'Root-managed quota and feature switches. disabledEventTicketTypes is optional for legacy clients; new records default to all ticket types enabled.';

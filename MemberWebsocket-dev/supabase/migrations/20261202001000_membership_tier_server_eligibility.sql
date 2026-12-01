-- Disable rank qualification without changing ticket definitions or historical member tiers.
-- The canonical merchant tier_allows helper is shared by redemption, issuance and activity rules.
CREATE OR REPLACE FUNCTION platform_private.install_tenant_tier_toggle(p_schema text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF p_schema IS NULL OR p_schema !~ '^business_[a-f0-9]{32}$'
   OR NOT EXISTS(SELECT 1 FROM platform_private.tenants WHERE runtime_schema=p_schema)
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_BUSINESS_SCHEMA'; END IF;
 IF to_regprocedure(format('%I.tier_allows(text,text[])',p_schema)) IS NULL
 THEN RAISE EXCEPTION 'PLATFORM_MISSING_TIER_HELPER'; END IF;
 EXECUTE format($DDL$
   CREATE OR REPLACE FUNCTION %1$I.tier_allows(p_current text,p_allowed text[])
   RETURNS boolean LANGUAGE sql STABLE SET search_path TO '' AS $FN$
    SELECT
      coalesce((SELECT (t.entitlements->>'membershipTierEnabled')::boolean
                FROM platform_private.tenants t WHERE t.runtime_schema=%2$L),true)=false
      OR coalesce(
        array_position(array['general','silver','gold','platinum'],p_current)
          >= (SELECT min(array_position(array['general','silver','gold','platinum'],t))
              FROM unnest(p_allowed) t
              WHERE t=any(array['general','silver','gold','platinum'])),
        false)
   $FN$
 $DDL$,p_schema,p_schema);
END $$;
REVOKE ALL ON FUNCTION platform_private.install_tenant_tier_toggle(text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION platform_private.install_tenant_tier_toggle(text) TO service_role;

DO $$
DECLARE item record;
BEGIN
 FOR item IN SELECT runtime_schema FROM platform_private.tenants
    WHERE runtime_schema ~ '^business_[a-f0-9]{32}$'
 LOOP PERFORM platform_private.install_tenant_tier_toggle(item.runtime_schema); END LOOP;
END $$;

-- Future tenant provisioning retains the existing booking compatibility and quota installers.
CREATE OR REPLACE FUNCTION public.platform_provision_business(p_tenant_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $FN$
DECLARE s text;
BEGIN
 PERFORM public.platform_provision_business_before_type_rename(p_tenant_id);
 SELECT runtime_schema INTO STRICT s FROM platform_private.tenants WHERE id=p_tenant_id;
 PERFORM platform_private.install_booking_type_rename_compat(s);
 PERFORM platform_private.install_booking_price_quote_precedence(s);
 PERFORM platform_private.install_tenant_entitlements(s);
 PERFORM platform_private.install_tenant_tier_toggle(s);
END $FN$;

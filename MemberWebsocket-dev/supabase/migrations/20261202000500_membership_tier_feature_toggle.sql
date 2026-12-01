-- Merchant-wide membership tier feature toggle; preserve quotas and historical rewards.
-- Existing tier subsets are retired: tiers are either all enabled or entirely disabled.
ALTER TABLE platform_private.tenants DROP CONSTRAINT IF EXISTS platform_tenant_entitlements_valid;
UPDATE platform_private.tenants
SET entitlements = jsonb_set(
  jsonb_set(entitlements, '{membershipTiers}', '["general","silver","gold","platinum"]'::jsonb),
  '{membershipTierEnabled}', 'true'::jsonb
)
WHERE NOT (entitlements ? 'membershipTierEnabled') OR
      entitlements->'membershipTiers' <> '["general","silver","gold","platinum"]'::jsonb;
ALTER TABLE platform_private.tenants ALTER COLUMN entitlements
 SET DEFAULT '{"membershipTiers":["general","silver","gold","platinum"],"membershipTierEnabled":true,"pointCardLimit":null,"pointLotteryEnabled":true,"eventTicketLimit":null,"monthlyActivityLimit":null,"technicianLimit":null}'::jsonb;
CREATE OR REPLACE FUNCTION platform_private.valid_entitlements(p jsonb)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path='' AS $$
DECLARE k text; n integer;
BEGIN
 IF p IS NULL OR jsonb_typeof(p)<>'object' OR
    NOT (p ?& ARRAY['membershipTiers','membershipTierEnabled','pointCardLimit','pointLotteryEnabled',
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
ALTER TABLE platform_private.tenants ADD CONSTRAINT platform_tenant_entitlements_valid
 CHECK(platform_private.valid_entitlements(entitlements));
COMMENT ON COLUMN platform_private.tenants.entitlements IS
 'Root-managed per-business feature quotas and membershipTierEnabled; 0 denies new definitions, null unlimited.';

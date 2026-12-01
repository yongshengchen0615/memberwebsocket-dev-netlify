-- Merchant feature switches stay in features; entitlement limits are separate.
-- Null limit means unlimited for existing tenants. No historical member data changes.
BEGIN;

CREATE OR REPLACE FUNCTION platform_private.valid_entitlements(p jsonb)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path='' AS $$
DECLARE k text; tier_count integer; distinct_count integer;
BEGIN
 IF p IS NULL OR jsonb_typeof(p)<>'object' OR
    NOT (p ?& ARRAY['membershipTiers','pointCardLimit','pointLotteryEnabled',
                      'eventTicketLimit','monthlyActivityLimit','technicianLimit'])
 THEN RETURN false; END IF;
 SELECT count(*) INTO tier_count FROM jsonb_object_keys(p);
 IF tier_count<>6 OR jsonb_typeof(p->'membershipTiers')<>'array'
    OR jsonb_array_length(p->'membershipTiers')<1
    OR NOT (p->'membershipTiers' ? 'general')
    OR jsonb_typeof(p->'pointLotteryEnabled')<>'boolean'
 THEN RETURN false; END IF;
 SELECT count(*),count(DISTINCT value) INTO tier_count,distinct_count
 FROM jsonb_array_elements_text(p->'membershipTiers') AS allowed(value);
 IF tier_count<>distinct_count OR
   EXISTS(SELECT 1 FROM jsonb_array_elements_text(p->'membershipTiers') AS allowed(value)
         WHERE allowed.value NOT IN ('general','silver','gold','platinum'))
 THEN RETURN false; END IF;
 FOREACH k IN ARRAY ARRAY['pointCardLimit','eventTicketLimit','monthlyActivityLimit','technicianLimit'] LOOP
   IF p->k <> 'null'::jsonb AND (
      jsonb_typeof(p->k)<>'number' OR
      (p->>k) !~ '^(0|[1-9][0-9]{0,4})$'
   ) THEN RETURN false; END IF;
 END LOOP;
 RETURN true;
EXCEPTION WHEN others THEN RETURN false;
END $$;
REVOKE ALL ON FUNCTION platform_private.valid_entitlements(jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION platform_private.valid_entitlements(jsonb) TO service_role;

ALTER TABLE platform_private.tenants ADD COLUMN IF NOT EXISTS entitlements jsonb NOT NULL
  DEFAULT '{"membershipTiers":["general","silver","gold","platinum"],"pointCardLimit":null,"pointLotteryEnabled":true,"eventTicketLimit":null,"monthlyActivityLimit":null,"technicianLimit":null}'::jsonb;
COMMENT ON COLUMN platform_private.tenants.entitlements IS
  'Root-managed merchant quota and tier configuration; old data is retained after revocation.';
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_constraint
   WHERE conrelid='platform_private.tenants'::regclass
     AND conname='platform_tenant_entitlements_valid')
 THEN
  ALTER TABLE platform_private.tenants ADD CONSTRAINT platform_tenant_entitlements_valid
    CHECK(platform_private.valid_entitlements(entitlements));
 END IF;
END $$;

CREATE OR REPLACE FUNCTION public.platform_update_tenant_feature_entitlements(
 p_actor text,p_tenant_id uuid,p_expected_version integer,p_features jsonb,
 p_entitlements jsonb,p_request_id uuid,p_payload_hash text
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE previous platform_private.requests; current_tenant platform_private.tenants;
BEGIN
 IF NOT public.platform_is_super_admin(p_actor) THEN RAISE EXCEPTION 'PLATFORM_ADMIN_REQUIRED'; END IF;
 IF p_tenant_id IS NULL OR p_request_id IS NULL OR p_expected_version IS NULL
    OR p_expected_version<1 OR NOT coalesce(public.platform_features_valid(p_features),false)
    OR NOT coalesce(platform_private.valid_entitlements(p_entitlements),false)
    OR p_payload_hash IS NULL OR p_payload_hash !~ '^[a-f0-9]{64}$'
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_ENTITLEMENTS'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));
 SELECT * INTO previous FROM platform_private.requests WHERE request_id=p_request_id;
 IF FOUND THEN
  IF previous.actor<>p_actor OR previous.operation<>'features_and_entitlements'
     OR previous.payload_hash<>p_payload_hash
  THEN RAISE EXCEPTION 'PLATFORM_REQUEST_CONFLICT'; END IF;
  RETURN previous.result;
 END IF;
 SELECT * INTO current_tenant FROM platform_private.tenants WHERE id=p_tenant_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'PLATFORM_TENANT_NOT_FOUND'; END IF;
 IF current_tenant.version<>p_expected_version THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
 UPDATE platform_private.tenants
 SET features=p_features,entitlements=p_entitlements,version=version+1,
     updated_by=p_actor,updated_at=clock_timestamp()
 WHERE id=p_tenant_id RETURNING * INTO current_tenant;
 INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
 VALUES(p_actor,p_tenant_id,'TENANT_ENTITLEMENTS_UPDATED',
   jsonb_build_object('version',current_tenant.version,
     'features',p_features,'entitlements',p_entitlements));
 INSERT INTO platform_private.requests(request_id,actor,operation,payload_hash,result)
 VALUES(p_request_id,p_actor,'features_and_entitlements',p_payload_hash,to_jsonb(current_tenant));
 RETURN to_jsonb(current_tenant);
END $$;
REVOKE ALL ON FUNCTION public.platform_update_tenant_feature_entitlements(text,uuid,integer,jsonb,jsonb,uuid,text)
  FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_update_tenant_feature_entitlements(text,uuid,integer,jsonb,jsonb,uuid,text)
  TO service_role;
COMMIT;

-- Store the unpublished setting separately from the policy consumed by member pages.
CREATE TABLE platform_private.root_ticket_visibility_drafts(
 tenant_id uuid PRIMARY KEY REFERENCES platform_private.tenants(id) ON DELETE CASCADE,
 base_updated_at timestamptz NOT NULL,
 version timestamptz NOT NULL,
 policy text NOT NULL CHECK(policy IN ('eligible_only','higher_preview')),
 actor text NOT NULL,
 issued_at timestamptz NOT NULL
);
ALTER TABLE platform_private.root_ticket_visibility_drafts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE platform_private.root_ticket_visibility_drafts FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION platform_private.root_closed_ticket_visibility(
 t platform_private.tenants,a jsonb,p_updated_at timestamptz,p_value jsonb
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SET search_path='' AS $fn$
DECLARE draft platform_private.root_ticket_visibility_drafts; live_version timestamptz; live_policy text; live_enabled boolean; result jsonb;
BEGIN
 IF t.entitlements->'membershipTierEnabled'='false'::jsonb THEN RAISE EXCEPTION 'MEMBERSHIP_TIER_DISABLED'; END IF;
 live_enabled:=t.features->'events' IS NOT DISTINCT FROM 'true'::jsonb AND t.features->'points' IS NOT DISTINCT FROM 'true'::jsonb;
 EXECUTE format('SELECT updated_at,visibility_policy FROM %I.event_ticket_settings WHERE id=1%s',t.runtime_schema,
    CASE WHEN p_value IS NOT NULL THEN ' FOR UPDATE' ELSE '' END) INTO live_version,live_policy;
 IF live_version IS NULL THEN RAISE EXCEPTION 'BUSINESS_FORBIDDEN'; END IF;
 SELECT * INTO draft FROM platform_private.root_ticket_visibility_drafts WHERE tenant_id=t.id;
 IF live_enabled THEN
  IF draft.version IS NULL THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
  IF p_value IS NULL THEN
   RETURN jsonb_build_object('value',draft.policy,'updatedAt',live_version,'pendingActivation',false,'draftConflict',true);
  END IF;
  IF (a->>'sessionExpiresAt')::timestamptz<=clock_timestamp() THEN RAISE EXCEPTION 'WORKBENCH_SESSION_INVALID'; END IF;
  result:=public.platform_root_merchant_ticket_rules(a->>'actor',t.slug,(a->>'issuedAt')::timestamptz,
    'visibility',p_updated_at,p_value);
  DELETE FROM platform_private.root_ticket_visibility_drafts WHERE tenant_id=t.id;
  RETURN result||jsonb_build_object('pendingActivation',false,'draftConflict',false);
 END IF;
 IF p_value IS NOT NULL THEN
  IF jsonb_typeof(p_value) IS DISTINCT FROM 'string' OR (p_value#>>'{}') NOT IN ('eligible_only','higher_preview')
   THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
  IF p_updated_at IS DISTINCT FROM coalesce(draft.version,live_version) THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
  IF (a->>'sessionExpiresAt')::timestamptz<=clock_timestamp() THEN RAISE EXCEPTION 'WORKBENCH_SESSION_INVALID'; END IF;
  INSERT INTO platform_private.root_ticket_visibility_drafts(tenant_id,base_updated_at,version,policy,actor,issued_at)
   VALUES(t.id,live_version,greatest(clock_timestamp(),coalesce(draft.version,live_version)+interval '1 microsecond'),
    p_value#>>'{}',a->>'actor',(a->>'issuedAt')::timestamptz)
   ON CONFLICT(tenant_id) DO UPDATE SET base_updated_at=excluded.base_updated_at,version=excluded.version,
    policy=excluded.policy,actor=excluded.actor,issued_at=excluded.issued_at
   RETURNING * INTO draft;
  INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
   VALUES(a->>'actor',t.id,'ROOT_TICKET_VISIBILITY_DRAFT_SAVED','{}');
 END IF;
 RETURN jsonb_build_object('value',coalesce(draft.policy,live_policy),'updatedAt',coalesce(draft.version,live_version),
   'pendingActivation',true,'draftConflict',draft.version IS NOT NULL AND draft.base_updated_at<>live_version);
END $fn$;
REVOKE ALL ON FUNCTION platform_private.root_closed_ticket_visibility(platform_private.tenants,jsonb,timestamptz,jsonb)
 FROM PUBLIC,anon,authenticated,service_role;

-- Both fields share a row version. Check the original base before applying
-- either draft, and pass through the canonical live writer in commit order.
CREATE OR REPLACE FUNCTION platform_private.activate_root_event_ticket_limit()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE cap platform_private.root_event_ticket_limit_drafts; vis platform_private.root_ticket_visibility_drafts;
 apply_cap boolean; apply_vis boolean; original_version timestamptz; write_version timestamptz; result jsonb;
BEGIN
 IF NEW.features->'events' IS DISTINCT FROM 'true'::jsonb THEN RETURN NEW; END IF;
 IF OLD.features->'events' IS DISTINCT FROM 'true'::jsonb THEN
  SELECT * INTO cap FROM platform_private.root_event_ticket_limit_drafts WHERE tenant_id=NEW.id;
 END IF;
 SELECT * INTO vis FROM platform_private.root_ticket_visibility_drafts WHERE tenant_id=NEW.id;
 apply_cap:=cap.version IS NOT NULL;
 apply_vis:=vis.version IS NOT NULL AND NEW.features->'points' IS NOT DISTINCT FROM 'true'::jsonb
  AND NEW.entitlements->'membershipTierEnabled' IS DISTINCT FROM 'false'::jsonb
  -- A previously disabled tier can reopen independently. Do not revive a
  -- parked rule during that transition; let the root reconfirm it explicitly.
  AND OLD.entitlements->'membershipTierEnabled' IS DISTINCT FROM 'false'::jsonb
  AND (OLD.features->'events' IS DISTINCT FROM 'true'::jsonb OR OLD.features->'points' IS DISTINCT FROM 'true'::jsonb);
 IF NOT apply_cap AND NOT apply_vis THEN RETURN NEW; END IF;

 EXECUTE format('SELECT updated_at FROM %I.event_ticket_settings WHERE id=1 FOR UPDATE',NEW.runtime_schema)
  INTO original_version;
 IF (apply_cap AND cap.base_updated_at IS DISTINCT FROM original_version)
    OR (apply_vis AND vis.base_updated_at IS DISTINCT FROM original_version)
 THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
 write_version:=original_version;
 IF apply_cap THEN
  result:=public.platform_root_merchant_ticket_rules(cap.actor,NEW.slug,cap.issued_at,
    'event-ticket-limit',original_version,to_jsonb(cap.max_tickets_per_day));
  write_version:=(result->>'updatedAt')::timestamptz;
  DELETE FROM platform_private.root_event_ticket_limit_drafts WHERE tenant_id=NEW.id;
  IF NOT apply_vis AND vis.version IS NOT NULL AND vis.base_updated_at=original_version THEN
   UPDATE platform_private.root_ticket_visibility_drafts SET base_updated_at=write_version WHERE tenant_id=NEW.id;
  END IF;
 END IF;
 IF apply_vis THEN
  PERFORM public.platform_root_merchant_ticket_rules(vis.actor,NEW.slug,vis.issued_at,
    'visibility',write_version,to_jsonb(vis.policy));
  DELETE FROM platform_private.root_ticket_visibility_drafts WHERE tenant_id=NEW.id;
 END IF;
 RETURN NEW;
END $fn$;
DROP TRIGGER apply_root_event_ticket_limit_on_activation ON platform_private.tenants;
CREATE TRIGGER apply_root_event_ticket_limit_on_activation
 AFTER UPDATE OF features,entitlements ON platform_private.tenants FOR EACH ROW
 WHEN (OLD.features->'events' IS DISTINCT FROM NEW.features->'events'
    OR OLD.features->'points' IS DISTINCT FROM NEW.features->'points'
    OR OLD.entitlements->'membershipTierEnabled' IS DISTINCT FROM NEW.entitlements->'membershipTierEnabled')
 EXECUTE FUNCTION platform_private.activate_root_event_ticket_limit();

DO $patch$
DECLARE definition text; anchor constant text:=' RETURN public.platform_root_merchant_ticket_rules(';
BEGIN
 definition:=pg_get_functiondef('public.platform_root_native_ticket_rules(text,text,text,timestamptz,jsonb)'::regprocedure);
 IF length(definition)-length(replace(definition,anchor,''))<>length(anchor)
 THEN RAISE EXCEPTION 'ROOT_CLOSED_TICKET_VISIBILITY_CONTRACT_CHANGED'; END IF;
 EXECUTE replace(definition,anchor,$new$
 IF p_rule='visibility' AND (t.features->'events' IS DISTINCT FROM 'true'::jsonb OR t.features->'points' IS DISTINCT FROM 'true'::jsonb
    OR EXISTS(SELECT 1 FROM platform_private.root_ticket_visibility_drafts WHERE tenant_id=t.id)) THEN
  RETURN platform_private.root_closed_ticket_visibility(t,a,p_expected_updated_at,p_input->'value');
 END IF;
 RETURN public.platform_root_merchant_ticket_rules($new$);
END $patch$;
NOTIFY pgrst,'reload schema';

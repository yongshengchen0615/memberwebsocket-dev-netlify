-- This draft is settings-only and is not consulted by member usage or redemption.
CREATE TABLE platform_private.root_pointcard_ticket_limit_drafts(
 tenant_id uuid PRIMARY KEY REFERENCES platform_private.tenants(id) ON DELETE CASCADE,
 base_updated_at timestamptz NOT NULL,
 version timestamptz NOT NULL,
 max_tickets_per_redemption integer NOT NULL CHECK(max_tickets_per_redemption BETWEEN 0 AND 50),
 actor text NOT NULL,
 issued_at timestamptz NOT NULL
);
ALTER TABLE platform_private.root_pointcard_ticket_limit_drafts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE platform_private.root_pointcard_ticket_limit_drafts FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION platform_private.root_closed_pointcard_ticket_limit(
 t platform_private.tenants,a jsonb,p_updated_at timestamptz,p_value jsonb
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SET search_path='' AS $fn$
DECLARE draft platform_private.root_pointcard_ticket_limit_drafts; live_version timestamptz; live_limit integer;
BEGIN
 IF t.features->'points'='true'::jsonb THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;
 EXECUTE format('SELECT updated_at,max_tickets_per_redemption FROM %I.point_card_settings WHERE id=1%s',t.runtime_schema,
  CASE WHEN p_value IS NOT NULL THEN ' FOR UPDATE' ELSE '' END)
  INTO live_version,live_limit;
 IF live_version IS NULL THEN RAISE EXCEPTION 'BUSINESS_FORBIDDEN'; END IF;
 SELECT * INTO draft FROM platform_private.root_pointcard_ticket_limit_drafts WHERE tenant_id=t.id;
 IF p_value IS NOT NULL THEN
  IF jsonb_typeof(p_value) IS DISTINCT FROM 'number' OR (p_value#>>'{}') !~ '^(0|[1-9]|[1-4][0-9]|50)$'
  THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
  IF p_updated_at IS DISTINCT FROM coalesce(draft.version,live_version) THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
  IF (a->>'sessionExpiresAt')::timestamptz<=clock_timestamp() THEN RAISE EXCEPTION 'WORKBENCH_SESSION_INVALID'; END IF;
  INSERT INTO platform_private.root_pointcard_ticket_limit_drafts(tenant_id,base_updated_at,version,max_tickets_per_redemption,actor,issued_at)
   VALUES(t.id,live_version,greatest(clock_timestamp(),coalesce(draft.version,live_version)+interval '1 microsecond'),
    (p_value#>>'{}')::integer,a->>'actor',(a->>'issuedAt')::timestamptz)
   ON CONFLICT(tenant_id) DO UPDATE SET base_updated_at=excluded.base_updated_at,version=excluded.version,
    max_tickets_per_redemption=excluded.max_tickets_per_redemption,actor=excluded.actor,issued_at=excluded.issued_at
   RETURNING * INTO draft;
  INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
   VALUES(a->>'actor',t.id,'ROOT_POINTCARD_TICKET_LIMIT_DRAFT_SAVED','{}');
 END IF;
 RETURN jsonb_build_object('value',coalesce(draft.max_tickets_per_redemption,live_limit),
  'updatedAt',coalesce(draft.version,live_version),'pendingActivation',true,
  'draftConflict',draft.version IS NOT NULL AND draft.base_updated_at<>live_version);
END $fn$;
REVOKE ALL ON FUNCTION platform_private.root_closed_pointcard_ticket_limit(platform_private.tenants,jsonb,timestamptz,jsonb)
 FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION platform_private.activate_root_pointcard_ticket_limit()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE draft platform_private.root_pointcard_ticket_limit_drafts;
BEGIN
 SELECT * INTO draft FROM platform_private.root_pointcard_ticket_limit_drafts WHERE tenant_id=NEW.id;
 IF NOT FOUND THEN RETURN NEW; END IF;
 PERFORM public.platform_root_merchant_ticket_rules(draft.actor,NEW.slug,draft.issued_at,
   'pointcard-limit',draft.base_updated_at,to_jsonb(draft.max_tickets_per_redemption));
 DELETE FROM platform_private.root_pointcard_ticket_limit_drafts WHERE tenant_id=NEW.id;
 RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION platform_private.activate_root_pointcard_ticket_limit() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER apply_root_pointcard_ticket_limit_on_activation
 AFTER UPDATE OF features ON platform_private.tenants FOR EACH ROW
 WHEN (OLD.features->'points' IS DISTINCT FROM 'true'::jsonb AND NEW.features->'points'='true'::jsonb)
 EXECUTE FUNCTION platform_private.activate_root_pointcard_ticket_limit();

-- Return the original point gate to the canonical live writer. The scoped
-- native workbench can stage values privately; only activation uses the writer.
DO $live_gate$
DECLARE definition text;
 anchor constant text:='IF (p_rule=''visibility'' AND t.features->''points'' IS DISTINCT FROM ''true''::jsonb)';
BEGIN
 definition:=pg_get_functiondef('public.platform_root_merchant_ticket_rules(text,text,timestamptz,text,timestamptz,jsonb)'::regprocedure);
 IF length(definition)-length(replace(definition,anchor,''))<>length(anchor)
 THEN RAISE EXCEPTION 'ROOT_POINTCARD_LIMIT_LIVE_GATE_CHANGED'; END IF;
 EXECUTE replace(definition,anchor,
   'IF (p_rule IN (''pointcard-limit'',''visibility'') AND t.features->''points'' IS DISTINCT FROM ''true''::jsonb)');
END $live_gate$;

DO $patch$
DECLARE definition text; anchor constant text:=' RETURN public.platform_root_merchant_ticket_rules(';
BEGIN
 definition:=pg_get_functiondef('public.platform_root_native_ticket_rules(text,text,text,timestamptz,jsonb)'::regprocedure);
 IF length(definition)-length(replace(definition,anchor,''))<>length(anchor)
 THEN RAISE EXCEPTION 'ROOT_CLOSED_POINTCARD_LIMIT_CONTRACT_CHANGED'; END IF;
 EXECUTE replace(definition,anchor,$new$
 IF p_rule='pointcard-limit' AND t.features->'points' IS DISTINCT FROM 'true'::jsonb THEN
  RETURN platform_private.root_closed_pointcard_ticket_limit(t,a,p_expected_updated_at,p_input->'value');
 END IF;
 RETURN public.platform_root_merchant_ticket_rules($new$);
END $patch$;
NOTIFY pgrst,'reload schema';

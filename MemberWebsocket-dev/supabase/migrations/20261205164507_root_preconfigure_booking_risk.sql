-- Policy data prepared before entitlement activation must not influence the
-- live no-show trigger, technician grace, or member restriction checks.
CREATE TABLE platform_private.root_booking_risk_drafts (
 tenant_id uuid PRIMARY KEY REFERENCES platform_private.tenants(id) ON DELETE CASCADE,
 policy jsonb NOT NULL CHECK (jsonb_typeof(policy)='object'),
 version integer NOT NULL CHECK (version>1),
 updated_by text NOT NULL,
 updated_at timestamptz NOT NULL
);
ALTER TABLE platform_private.root_booking_risk_drafts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON platform_private.root_booking_risk_drafts FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION platform_private.apply_root_booking_risk_draft()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE d platform_private.root_booking_risk_drafts; applied integer;
BEGIN
 SELECT * INTO d FROM platform_private.root_booking_risk_drafts WHERE tenant_id=NEW.id;
 IF NOT FOUND THEN RETURN NEW; END IF;
 IF NEW.runtime_schema IS DISTINCT FROM ('business_'||replace(NEW.id::text,'-',''))
 THEN RAISE EXCEPTION 'BUSINESS_FORBIDDEN'; END IF;
 EXECUTE format($apply$
  UPDATE %I.booking_no_show_policy SET enabled=($1->>'enabled')::boolean,
   threshold_count=($1->>'threshold_count')::integer,lookback_days=($1->>'lookback_days')::integer,
   duration_count=($1->>'duration_count')::integer,duration_unit=$1->>'duration_unit',
   grace_minutes=($1->>'grace_minutes')::integer,contact_text=$1->>'contact_text',
   recording_since=CASE WHEN NOT enabled AND ($1->>'enabled')::boolean THEN now() ELSE recording_since END,
   appeal_enabled=false,version=greatest(version,$2)+1,updated_at=clock_timestamp(),updated_by=$3
   WHERE id RETURNING version
 $apply$,NEW.runtime_schema) INTO applied USING d.policy,d.version,d.updated_by;
 IF applied IS NULL THEN RAISE EXCEPTION 'BOOKING_SETTINGS_MISSING'; END IF;
 DELETE FROM platform_private.root_booking_risk_drafts WHERE tenant_id=NEW.id;
 INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
  VALUES(NEW.updated_by,NEW.id,'ROOT_MERCHANT_NO_SHOW_DRAFT_ACTIVATED',jsonb_build_object('version',applied));
 RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION platform_private.apply_root_booking_risk_draft() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER apply_root_booking_risk_on_activation
 AFTER UPDATE OF features ON platform_private.tenants FOR EACH ROW
 WHEN (OLD.features->'booking' IS DISTINCT FROM 'true'::jsonb AND NEW.features->'booking'='true'::jsonb)
 EXECUTE FUNCTION platform_private.apply_root_booking_risk_draft();

DO $patch$
DECLARE target regprocedure; definition text; anchor text; patch text;
BEGIN
 FOR target,anchor,patch IN VALUES
 ('public.platform_root_merchant_booking_no_show_policy(text,text,timestamptz,integer,jsonb)'::regprocedure,
  'contact text; is_enabled boolean;',
  'contact text; is_enabled boolean; live_version integer; draft_version integer;'),
 ('public.platform_root_merchant_booking_no_show_policy(text,text,timestamptz,integer,jsonb)'::regprocedure,
  $gate$ IF t.features->'booking' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;$gate$,
  $gate$ IF t.features->'booking' IS DISTINCT FROM 'true'::jsonb AND p_policy IS NULL
  THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;$gate$),
 ('public.platform_root_merchant_booking_no_show_policy(text,text,timestamptz,integer,jsonb)'::regprocedure,
  '    EXECUTE format($save$UPDATE',
  $draft$    IF t.features->'booking' IS DISTINCT FROM 'true'::jsonb THEN
      -- The verified root helper already holds the tenant row lock. Feature
      -- activation and competing saves therefore cannot interleave this upsert.
      EXECUTE format('SELECT version FROM %I.booking_no_show_policy WHERE id FOR UPDATE',t.runtime_schema) INTO live_version;
      IF live_version IS NULL THEN RAISE EXCEPTION 'BOOKING_SETTINGS_MISSING'; END IF;
      SELECT version INTO draft_version FROM platform_private.root_booking_risk_drafts WHERE tenant_id=t.id;
      IF greatest(live_version,draft_version) IS DISTINCT FROM p_version THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
      INSERT INTO platform_private.root_booking_risk_drafts(tenant_id,policy,version,updated_by,updated_at)
       VALUES(t.id,jsonb_build_object('enabled',is_enabled,'threshold_count',p_policy->'thresholdCount',
        'lookback_days',p_policy->'lookbackDays','duration_count',p_policy->'durationCount',
        'duration_unit',p_policy->'durationUnit','grace_minutes',p_policy->'graceMinutes','contact_text',contact),
        p_version+1,p_actor,clock_timestamp())
       ON CONFLICT (tenant_id) DO UPDATE SET policy=excluded.policy,version=excluded.version,
        updated_by=excluded.updated_by,updated_at=excluded.updated_at;
      INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
       VALUES(p_actor,t.id,'ROOT_MERCHANT_NO_SHOW_DRAFT_SAVED',jsonb_build_object('version',p_version+1));
      RETURN jsonb_build_object('business',t.slug,'version',p_version+1);
    END IF;
    EXECUTE format($save$UPDATE$draft$),
 ('public.platform_root_native_booking_settings(text,text,text,jsonb)'::regprocedure,
  $gate$'admin.booking.resources.bootstrap','admin.booking.resources.settings.save','admin.booking.risk.get')$gate$,
  $gate$'admin.booking.resources.bootstrap','admin.booking.resources.settings.save','admin.booking.risk.get','admin.booking.risk.save')$gate$),
 ('public.platform_root_native_booking_settings(text,text,text,jsonb)'::regprocedure,
  $gate$  IF p_action='admin.booking.risk.save' THEN
   PERFORM public.platform_root_merchant_booking_no_show_policy$gate$,
  $gate$  IF p_action='admin.booking.risk.save' THEN
   IF jsonb_typeof(p_input->'policy') IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
   PERFORM public.platform_root_merchant_booking_no_show_policy$gate$),
 ('public.platform_root_native_booking_settings(text,text,text,jsonb)'::regprocedure,
  $gate$  IF result IS NULL THEN RAISE EXCEPTION 'BOOKING_SETTINGS_MISSING'; END IF;
  RETURN result;
 END IF;$gate$,
  $gate$  IF result IS NULL THEN RAISE EXCEPTION 'BOOKING_SETTINGS_MISSING'; END IF;
  IF t.features->'booking' IS DISTINCT FROM 'true'::jsonb THEN
   SELECT jsonb_build_object('policy',d.policy||jsonb_build_object('version',
      greatest(d.version,(result->'policy'->>'version')::integer),'updated_at',d.updated_at),'settingsOnly',true)
    INTO b FROM platform_private.root_booking_risk_drafts d WHERE d.tenant_id=t.id;
   RETURN coalesce(b,result)||'{"preactivation":true}'::jsonb;
  END IF;
  RETURN result;
 END IF;$gate$)
 LOOP
  definition:=pg_get_functiondef(target);
  IF length(definition)-length(replace(definition,anchor,''))<>length(anchor)
  THEN RAISE EXCEPTION 'ROOT_PRECONFIGURE_BOOKING_RISK_CONTRACT_CHANGED: %',target; END IF;
  EXECUTE replace(definition,anchor,patch);
 END LOOP;
END $patch$;
NOTIFY pgrst,'reload schema';

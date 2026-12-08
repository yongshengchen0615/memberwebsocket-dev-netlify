-- Scheduled price drafts are not read by the operating quote resolver.
CREATE TABLE platform_private.root_booking_price_drafts(
 tenant_id uuid NOT NULL REFERENCES platform_private.tenants(id) ON DELETE CASCADE,
 id uuid NOT NULL DEFAULT gen_random_uuid(),
 service_id uuid NOT NULL,
 price_amount integer NOT NULL CHECK(price_amount BETWEEN 0 AND 10000000),
 publish_at timestamptz NOT NULL,
 expected_revision uuid NOT NULL,
 new_service boolean NOT NULL,
 request_id uuid NOT NULL,
 root_line_id text NOT NULL,
 platform_admin_id uuid NOT NULL,
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant_id,id),
 UNIQUE(tenant_id,service_id,publish_at)
);
ALTER TABLE platform_private.root_booking_price_drafts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON platform_private.root_booking_price_drafts FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION platform_private.root_closed_booking_price(
 t platform_private.tenants, actor text, action text, input jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE service uuid:=(input->>'serviceId')::uuid; draft_id uuid:=(input->>'publicationId')::uuid;
 req uuid:=(input->>'requestId')::uuid; expected_at timestamptz:=(input->>'expectedUpdatedAt')::timestamptz;
 at_time timestamptz:=(input->>'publishAt')::timestamptz; amount integer:=(input->>'priceAmount')::integer;
 expected uuid:=(input->>'expectedPriceVersion')::uuid; root_id uuid; pending platform_private.root_booking_service_drafts;
 is_new boolean; current_revision uuid; h text; prior platform_private.requests; result jsonb;
BEGIN
 IF t.features->'booking'='true'::jsonb OR t.runtime_schema IS DISTINCT FROM ('business_'||replace(t.id::text,'-',''))
  OR service IS NULL OR service='00000000-0000-4000-8000-000000000010'::uuid
  OR action NOT IN ('admin.booking.price.catalog','admin.booking.price.publish','admin.booking.price.reschedule','admin.booking.price.cancel')
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 IF action='admin.booking.price.catalog' THEN
  SELECT jsonb_build_object('publications',coalesce(jsonb_agg(jsonb_build_object('id',d.id,'priceAmount',d.price_amount,
   'mode','scheduled','publishAt',d.publish_at,'updatedAt',d.updated_at,'status','scheduled','pendingActivation',true,
   'expired',d.publish_at<=statement_timestamp())
   ORDER BY d.publish_at DESC,d.id),'[]'::jsonb)) INTO result
  FROM platform_private.root_booking_price_drafts d WHERE d.tenant_id=t.id AND d.service_id=service;
  RETURN result;
 END IF;
 IF req IS NULL OR coalesce(input->>'payloadHash','')!~'^[a-f0-9]{64}$'
  OR (action='admin.booking.price.publish' AND (draft_id IS NOT NULL OR expected_at IS NOT NULL))
  OR (action<>'admin.booking.price.publish' AND (draft_id IS NULL OR expected_at IS NULL OR NOT isfinite(expected_at)))
  OR (action='admin.booking.price.cancel' AND (expected IS NOT NULL OR amount IS NOT NULL OR at_time IS NOT NULL))
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(req::text,0));
 h:=encode(sha256(convert_to(t.id::text||':'||action||':'||(input->>'payloadHash'),'UTF8')),'hex');
 SELECT * INTO prior FROM platform_private.requests WHERE request_id=req;
 IF FOUND THEN
  IF prior.actor IS DISTINCT FROM actor OR prior.operation IS DISTINCT FROM 'root_closed_booking_price'
   OR prior.payload_hash IS DISTINCT FROM h THEN RAISE EXCEPTION 'PLATFORM_REQUEST_CONFLICT'; END IF;
  RETURN prior.result;
 END IF;
 IF action='admin.booking.price.cancel' THEN
  DELETE FROM platform_private.root_booking_price_drafts d WHERE d.tenant_id=t.id AND d.service_id=service
   AND d.id=draft_id AND d.updated_at=expected_at;
  IF NOT FOUND THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
 ELSE
  IF amount IS NULL OR amount NOT BETWEEN 0 AND 10000000 OR at_time IS NULL OR NOT isfinite(at_time)
   OR at_time<=clock_timestamp() OR date_trunc('minute',at_time)<>at_time
   OR (t.expires_at IS NOT NULL AND at_time>=t.expires_at) THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
  SELECT * INTO pending FROM platform_private.root_booking_service_drafts d WHERE d.tenant_id=t.id AND d.service_id=service;
  IF pending.remove_on_activation IS TRUE THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
  is_new:=pending.service_id IS NOT NULL AND pending.base_version IS NULL;
  IF is_new THEN
   current_revision:=overlay(overlay(md5(service::text||':'||extract(epoch from pending.updated_at)::text) placing '3' from 13 for 1) placing '8' from 17 for 1)::uuid;
  ELSE
   EXECUTE format('SELECT (%1$I.booking_price_resolve(s.id)->>''priceVersion'')::uuid
      FROM %1$I.booking_services s WHERE s.id=$1 AND s.deleted_at IS NULL',t.runtime_schema) INTO current_revision USING service;
  END IF;
  IF current_revision IS NULL OR current_revision IS DISTINCT FROM expected THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
  SELECT admin_id INTO STRICT root_id FROM platform_private.super_admins WHERE singleton AND enabled AND line_user_id=actor;
  BEGIN
   IF action='admin.booking.price.publish' THEN
    INSERT INTO platform_private.root_booking_price_drafts(tenant_id,service_id,price_amount,publish_at,expected_revision,new_service,request_id,root_line_id,platform_admin_id)
     VALUES(t.id,service,amount,at_time,expected,is_new,req,actor,root_id) RETURNING id INTO draft_id;
   ELSE
    UPDATE platform_private.root_booking_price_drafts d SET price_amount=amount,publish_at=at_time,expected_revision=expected,
     new_service=is_new,request_id=req,root_line_id=actor,platform_admin_id=root_id,
     updated_at=greatest(clock_timestamp(),d.updated_at+interval '1 microsecond')
     WHERE d.tenant_id=t.id AND d.service_id=service AND d.id=draft_id AND d.updated_at=expected_at;
    IF NOT FOUND THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
   END IF;
  EXCEPTION WHEN unique_violation THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END;
 END IF;
 result:=jsonb_build_object('publication',jsonb_build_object('business',t.slug,'serviceId',service,
  'publicationId',draft_id,'pendingActivation',action<>'admin.booking.price.cancel'));
 INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
  VALUES(actor,t.id,'ROOT_BOOKING_PRICE_DRAFT_SAVED',jsonb_build_object('serviceId',service,'publicationId',draft_id,'operation',action));
 INSERT INTO platform_private.requests(request_id,actor,operation,payload_hash,result)
  VALUES(req,actor,'root_closed_booking_price',h,result);
 RETURN result;
END $fn$;
REVOKE ALL ON FUNCTION platform_private.root_closed_booking_price(platform_private.tenants,text,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;

-- Validate drafts while their original service versions are still present.
-- The existing tenant BEFORE STATEMENT pricing lock prevents concurrent
-- live publication, tenant activation, and root authority changes.
CREATE FUNCTION platform_private.check_root_booking_price_drafts()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE d platform_private.root_booking_price_drafts; v uuid;
BEGIN
 FOR d IN SELECT * FROM platform_private.root_booking_price_drafts WHERE tenant_id=NEW.id ORDER BY id LOOP
  IF NEW.runtime_schema IS DISTINCT FROM ('business_'||replace(NEW.id::text,'-','')) THEN RAISE EXCEPTION 'BUSINESS_FORBIDDEN'; END IF;
  IF d.publish_at<=clock_timestamp() OR (NEW.expires_at IS NOT NULL AND d.publish_at>=NEW.expires_at)
  THEN RAISE EXCEPTION 'BOOKING_PRICE_DRAFT_INVALID_TIME'; END IF;
  IF NOT EXISTS (SELECT 1 FROM platform_private.super_admins r JOIN public.admins a ON a.id=r.admin_id
    WHERE r.singleton AND r.enabled AND r.admin_id=d.platform_admin_id AND r.line_user_id=d.root_line_id
      AND a.line_user_id=r.line_user_id AND a.role='admin' AND a.status='active')
  THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
  IF d.new_service THEN
   SELECT overlay(overlay(md5(s.service_id::text||':'||extract(epoch from s.updated_at)::text) placing '3' from 13 for 1) placing '8' from 17 for 1)::uuid INTO v
    FROM platform_private.root_booking_service_drafts s WHERE s.tenant_id=NEW.id AND s.service_id=d.service_id AND s.base_version IS NULL;
  ELSE
   EXECUTE format('SELECT (%1$I.booking_price_resolve(s.id)->>''priceVersion'')::uuid
       FROM %1$I.booking_services s WHERE s.id=$1 AND s.deleted_at IS NULL',NEW.runtime_schema) INTO v USING d.service_id;
  END IF;
  IF v IS DISTINCT FROM d.expected_revision THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
 END LOOP;
 RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION platform_private.check_root_booking_price_drafts() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER apply_root_booking_price_checks_on_activation AFTER UPDATE OF features ON platform_private.tenants FOR EACH ROW
 WHEN(OLD.features->'booking' IS DISTINCT FROM 'true'::jsonb AND NEW.features->'booking'='true'::jsonb)
 EXECUTE FUNCTION platform_private.check_root_booking_price_drafts();

CREATE FUNCTION platform_private.activate_root_booking_price_drafts()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE d platform_private.root_booking_price_drafts; svc boolean;
BEGIN
 FOR d IN SELECT * FROM platform_private.root_booking_price_drafts WHERE tenant_id=NEW.id ORDER BY service_id,publish_at,id LOOP
  EXECUTE format('SELECT true FROM %I.booking_services WHERE id=$1 AND deleted_at IS NULL',NEW.runtime_schema) INTO svc USING d.service_id;
  IF svc IS DISTINCT FROM true THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
  IF d.publish_at<=clock_timestamp() THEN RAISE EXCEPTION 'BOOKING_PRICE_DRAFT_INVALID_TIME'; END IF;
  BEGIN
   EXECUTE format('INSERT INTO %I.booking_service_price_publications
     (id,service_id,price_amount,publish_at,publish_mode,request_id,actor_line_user_id)
     VALUES($1,$2,$3,$4,''scheduled'',$5,$6)',NEW.runtime_schema)
    USING d.id,d.service_id,d.price_amount,d.publish_at,'root:'||d.request_id::text,d.root_line_id;
  EXCEPTION WHEN unique_violation THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END;
  INSERT INTO platform_private.root_booking_price_publications(tenant_id,publication_id,root_line_id,platform_admin_id)
   VALUES(NEW.id,d.id,d.root_line_id,d.platform_admin_id);
  INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
   VALUES(d.root_line_id,NEW.id,'ROOT_BOOKING_PRICE_DRAFT_ACTIVATED',jsonb_build_object('publicationId',d.id,'serviceId',d.service_id));
  DELETE FROM platform_private.root_booking_price_drafts WHERE tenant_id=NEW.id AND id=d.id;
 END LOOP;
 RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION platform_private.activate_root_booking_price_drafts() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER apply_root_published_booking_prices_on_activation AFTER UPDATE OF features ON platform_private.tenants FOR EACH ROW
 WHEN(OLD.features->'booking' IS DISTINCT FROM 'true'::jsonb AND NEW.features->'booking'='true'::jsonb)
 EXECUTE FUNCTION platform_private.activate_root_booking_price_drafts();

DO $patch$
DECLARE target regprocedure; definition text; anchor text; replacement text;
BEGIN
 FOR target,anchor,replacement IN VALUES
 ('platform_private.save_root_booking_service_drafts(platform_private.tenants,text,jsonb)'::regprocedure,
  $old$   IF op='delete' THEN
    IF draft.service_id IS NOT NULL THEN$old$,
  $new$   IF op='delete' THEN
    IF EXISTS (SELECT 1 FROM platform_private.root_booking_price_drafts price
      WHERE price.tenant_id=t.id AND price.service_id=service)
    THEN RAISE EXCEPTION 'BOOKING_SERVICE_PRICE_DRAFT_IN_USE'; END IF;
    IF draft.service_id IS NOT NULL THEN$new$),
 ('public.platform_root_native_booking_catalog(text,text,text,jsonb)'::regprocedure,
  $old$actor:=a->>'actor'; issued:=(a->>'issuedAt')::timestamptz;$old$,
  $new$actor:=a->>'actor'; issued:=(a->>'issuedAt')::timestamptz;
 IF t.features->'booking' IS DISTINCT FROM 'true'::jsonb AND p_action IN
   ('admin.booking.price.catalog','admin.booking.price.publish','admin.booking.price.reschedule','admin.booking.price.cancel')
 THEN RETURN platform_private.root_closed_booking_price(t,actor,p_action,p_input); END IF;$new$),
 ('public.platform_root_native_booking_settings(text,text,text,jsonb)'::regprocedure,
  $old$'priceAmount',d.price_amount,'priceVersion',NULL,'nextPriceAt',NULL,'preactivation',true$old$,
  $new$'priceAmount',d.price_amount,'priceVersion',overlay(overlay(md5(d.service_id::text||':'||extract(epoch from d.updated_at)::text) placing '3' from 13 for 1) placing '8' from 17 for 1)::uuid,
    'nextPriceAt',NULL,'preactivation',true$new$)
 LOOP
  definition:=pg_get_functiondef(target);
  IF length(definition)-length(replace(definition,anchor,''))<>length(anchor)
  THEN RAISE EXCEPTION 'ROOT_PRECONFIGURE_BOOKING_PRICE_CONTRACT_CHANGED: %',anchor; END IF;
  EXECUTE replace(definition,anchor,replacement);
 END LOOP;
END $patch$;
NOTIFY pgrst,'reload schema';

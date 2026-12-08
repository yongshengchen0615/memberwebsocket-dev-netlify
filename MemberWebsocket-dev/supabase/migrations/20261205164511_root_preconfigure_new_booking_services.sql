-- Store unpublished services in a tenant-scoped configuration catalog, not in
-- booking_services (which is read by booking, the technician portal and offers).
CREATE TABLE platform_private.root_booking_service_drafts (
 tenant_id uuid NOT NULL REFERENCES platform_private.tenants(id) ON DELETE CASCADE,
 service_id uuid NOT NULL DEFAULT gen_random_uuid(),
 type_id uuid,
 remove_on_activation boolean NOT NULL DEFAULT false,
 base_version timestamptz,
 base_amount integer CHECK (base_amount BETWEEN 0 AND 10000000),
 title text NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 100 AND title!~'[[:cntrl:]]'),
 duration_minutes integer NOT NULL CHECK (duration_minutes BETWEEN 1 AND 720),
 price_amount integer NOT NULL CHECK (price_amount BETWEEN 0 AND 10000000),
 requires_companion_service boolean NOT NULL,
 female_requires_female_technician boolean NOT NULL,
 is_active boolean NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 updated_by text NOT NULL,
 CHECK ((base_version IS NULL)=(base_amount IS NULL)),
 CHECK ((type_id IS NULL)=remove_on_activation AND (NOT remove_on_activation OR base_version IS NOT NULL)),
 PRIMARY KEY (tenant_id,service_id)
);
CREATE INDEX root_booking_service_drafts_by_type ON platform_private.root_booking_service_drafts(tenant_id,type_id);
ALTER TABLE platform_private.root_booking_service_drafts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON platform_private.root_booking_service_drafts FROM PUBLIC,anon,authenticated,service_role;

-- The legacy item dependency trigger is on physical DELETE. Removal from the
-- catalog uses the native soft-delete operation, so check its references here.
CREATE FUNCTION platform_private.require_root_booking_service_removable(t platform_private.tenants,p_service uuid)
RETURNS void LANGUAGE plpgsql SET search_path='' AS $fn$
DECLARE source text; referenced boolean;
BEGIN
 IF t.runtime_schema IS DISTINCT FROM ('business_'||replace(t.id::text,'-',''))
 THEN RAISE EXCEPTION 'BUSINESS_FORBIDDEN'; END IF;
 FOREACH source IN ARRAY ARRAY['calendar_items','event_tickets','fixed_ticket_templates','point_card_rewards']
 LOOP
  EXECUTE format($refs$
   SELECT EXISTS(SELECT 1 FROM %I.%I x CROSS JOIN LATERAL (SELECT to_jsonb(x) AS rule) j
    WHERE (rule->'required_service_ids') @> $1 OR (rule->'min_booking_service_ids') @> $1
       OR (rule->'required_service_groups') @> $2)
  $refs$,t.runtime_schema,source) INTO referenced
   USING jsonb_build_array(p_service),jsonb_build_array(jsonb_build_array(p_service));
  IF referenced THEN RAISE EXCEPTION 'BOOKING_SERVICE_IN_USE'; END IF;
 END LOOP;
END $fn$;
REVOKE ALL ON FUNCTION platform_private.require_root_booking_service_removable(platform_private.tenants,uuid)
 FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION platform_private.save_root_booking_service_drafts(t platform_private.tenants,p_actor text,p_operations jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path='' AS $fn$
DECLARE item jsonb; labels text; category uuid; created int:=0; changed int:=0; removed int:=0;
 draft platform_private.root_booking_service_drafts; op text; service uuid;
 live_version timestamptz; live_amount integer; live_row jsonb;
BEGIN
 IF t.runtime_schema IS DISTINCT FROM ('business_'||replace(t.id::text,'-',''))
 THEN RAISE EXCEPTION 'BUSINESS_FORBIDDEN'; END IF;
 IF jsonb_typeof(p_operations) IS DISTINCT FROM 'array' OR jsonb_array_length(p_operations) NOT BETWEEN 1 AND 100
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 FOR item IN SELECT value FROM jsonb_array_elements(p_operations)
 LOOP
  op:=item->>'op';
  live_version:=NULL;
  live_amount:=NULL;
  IF op IS NULL OR op NOT IN ('create','update','delete') THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
  IF op<>'create' THEN
   service:=(item->>'serviceId')::uuid;
   IF service IS NULL OR service='00000000-0000-4000-8000-000000000010'::uuid
   THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
   SELECT * INTO draft FROM platform_private.root_booking_service_drafts
    WHERE tenant_id=t.id AND service_id=service FOR UPDATE;
   IF draft.remove_on_activation OR (op='delete' AND draft.base_version IS NOT NULL)
   THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
   IF draft.service_id IS NULL OR draft.base_version IS NOT NULL THEN
    EXECUTE format('SELECT updated_at,price_amount,to_jsonb(s) FROM %I.booking_services s
      WHERE id=$1 AND deleted_at IS NULL FOR UPDATE',t.runtime_schema)
     INTO live_version,live_amount,live_row USING service;
    IF live_version IS NULL OR (draft.service_id IS NOT NULL AND
       (draft.base_version IS DISTINCT FROM live_version OR draft.base_amount IS DISTINCT FROM live_amount))
    THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
   END IF;
   IF coalesce(draft.updated_at,live_version) IS DISTINCT FROM (item->>'expectedUpdatedAt')::timestamptz
   THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
   IF op='delete' THEN
    IF draft.service_id IS NOT NULL THEN
     DELETE FROM platform_private.root_booking_service_drafts WHERE tenant_id=t.id AND service_id=service;
    ELSE
     PERFORM platform_private.require_root_booking_service_removable(t,service);
     INSERT INTO platform_private.root_booking_service_drafts(tenant_id,service_id,base_version,base_amount,remove_on_activation,
       title,duration_minutes,price_amount,requires_companion_service,female_requires_female_technician,is_active,updated_by)
      VALUES(t.id,service,live_version,live_amount,true,live_row->>'title',(live_row->>'duration_minutes')::int,
       live_amount,(live_row->>'requires_companion_service')::boolean,
       (live_row->>'female_requires_female_technician')::boolean,(live_row->>'is_active')::boolean,p_actor);
    END IF;
    removed:=removed+1;
    CONTINUE;
   END IF;
  ELSE
   service:=gen_random_uuid();
  END IF;
  labels:=lower(btrim(item->>'serviceType'));
  IF labels IS NULL OR char_length(labels) NOT BETWEEN 1 AND 80
    OR jsonb_typeof(item->'durationMinutes') IS DISTINCT FROM 'number'
    OR jsonb_typeof(item->'priceAmount') IS DISTINCT FROM 'number'
    OR jsonb_typeof(item->'title') IS DISTINCT FROM 'string'
    OR jsonb_typeof(item->'requiresCompanionService') IS DISTINCT FROM 'boolean'
    OR jsonb_typeof(item->'femaleRequiresFemaleTechnician') IS DISTINCT FROM 'boolean'
    OR jsonb_typeof(item->'isActive') IS DISTINCT FROM 'boolean'
  THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
  EXECUTE format($lookup$
   SELECT id FROM (
    SELECT st.id,coalesce(d.name,st.name) AS name
     FROM %I.booking_service_types st LEFT JOIN platform_private.root_booking_type_name_drafts d
       ON d.tenant_id=$1 AND d.type_id=st.id AND d.base_version=st.updated_at
     WHERE NOT EXISTS (SELECT 1 FROM platform_private.root_booking_type_name_drafts x
       WHERE x.tenant_id=$1 AND x.type_id=st.id AND x.remove_on_activation)
    UNION ALL
    SELECT x.type_id,x.name FROM platform_private.root_booking_type_name_drafts x
     WHERE x.tenant_id=$1 AND x.base_version IS NULL
   ) visible WHERE lower(btrim(name))=$2
  $lookup$,t.runtime_schema) INTO category USING t.id,labels;
  IF category IS NULL THEN RAISE EXCEPTION 'BOOKING_SERVICE_TYPE_INVALID'; END IF;
  INSERT INTO platform_private.root_booking_service_drafts(tenant_id,service_id,type_id,base_version,base_amount,title,duration_minutes,price_amount,
   requires_companion_service,female_requires_female_technician,is_active,updated_by)
   VALUES(t.id,service,category,live_version,live_amount,btrim(item->>'title'),(item->>'durationMinutes')::int,
    coalesce(live_amount,(item->>'priceAmount')::int),(item->>'requiresCompanionService')::boolean,
    (item->>'femaleRequiresFemaleTechnician')::boolean,(item->>'isActive')::boolean,p_actor)
  ON CONFLICT(tenant_id,service_id) DO UPDATE SET type_id=excluded.type_id,title=excluded.title,
    duration_minutes=excluded.duration_minutes,price_amount=excluded.price_amount,
    requires_companion_service=excluded.requires_companion_service,
    female_requires_female_technician=excluded.female_requires_female_technician,
    is_active=excluded.is_active,updated_by=excluded.updated_by,
    updated_at=greatest(clock_timestamp(),root_booking_service_drafts.updated_at+interval '1 microsecond');
  IF op='update' THEN changed:=changed+1; ELSE created:=created+1; END IF;
 END LOOP;
 RETURN jsonb_build_object('created',created,'updated',changed,'deleted',removed);
END $fn$;
REVOKE ALL ON FUNCTION platform_private.save_root_booking_service_drafts(platform_private.tenants,text,jsonb)
 FROM PUBLIC,anon,authenticated,service_role;

-- Compare the original rows and retain their locks before the type trigger
-- can rename or reorder any catalog entries within the activation transaction.
CREATE FUNCTION platform_private.lock_root_booking_service_drafts()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE d platform_private.root_booking_service_drafts; live_version timestamptz; live_amount integer;
BEGIN
 FOR d IN SELECT * FROM platform_private.root_booking_service_drafts
    WHERE tenant_id=NEW.id AND base_version IS NOT NULL ORDER BY service_id
 LOOP
  IF NEW.runtime_schema IS DISTINCT FROM ('business_'||replace(NEW.id::text,'-',''))
  THEN RAISE EXCEPTION 'BUSINESS_FORBIDDEN'; END IF;
  EXECUTE format('SELECT updated_at,price_amount FROM %I.booking_services
    WHERE id=$1 AND deleted_at IS NULL FOR UPDATE',NEW.runtime_schema)
   INTO live_version,live_amount USING d.service_id;
  IF live_version IS DISTINCT FROM d.base_version OR live_amount IS DISTINCT FROM d.base_amount
  THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
 END LOOP;
 RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION platform_private.lock_root_booking_service_drafts() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER apply_root_booking_service_base_checks_on_activation AFTER UPDATE OF features ON platform_private.tenants FOR EACH ROW
 WHEN(OLD.features->'booking' IS DISTINCT FROM 'true'::jsonb AND NEW.features->'booking'='true'::jsonb)
 EXECUTE FUNCTION platform_private.lock_root_booking_service_drafts();

CREATE FUNCTION platform_private.apply_root_booking_service_drafts()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE d platform_private.root_booking_service_drafts; category text; target_version timestamptz; result jsonb; source text;
BEGIN
 FOR d IN SELECT * FROM platform_private.root_booking_service_drafts WHERE tenant_id=NEW.id ORDER BY created_at,service_id
 LOOP
  IF NEW.runtime_schema IS DISTINCT FROM ('business_'||replace(NEW.id::text,'-',''))
  THEN RAISE EXCEPTION 'BUSINESS_FORBIDDEN'; END IF;
  IF d.remove_on_activation THEN
   -- Keep the final dependency read and soft delete atomic with respect to
   -- concurrent writes to ticket, reward, and calendar definitions.
   FOREACH source IN ARRAY ARRAY['calendar_items','event_tickets','fixed_ticket_templates','point_card_rewards']
   LOOP
    EXECUTE format('LOCK TABLE %I.%I IN SHARE ROW EXCLUSIVE MODE',NEW.runtime_schema,source);
   END LOOP;
   PERFORM platform_private.require_root_booking_service_removable(NEW,d.service_id);
   EXECUTE format('SELECT updated_at FROM %I.booking_services WHERE id=$1 AND deleted_at IS NULL',NEW.runtime_schema)
    INTO target_version USING d.service_id;
   IF target_version IS NULL THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
   EXECUTE format('SELECT %I.apply_booking_service_batch($1,$2)',NEW.runtime_schema)
    INTO result USING jsonb_build_array(jsonb_build_object('op','delete','serviceId',d.service_id,
      'expectedUpdatedAt',target_version)),d.updated_by;
   IF result->>'deleted' IS DISTINCT FROM '1' THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
  ELSE
  EXECUTE format('SELECT name FROM %I.booking_service_types WHERE id=$1 FOR SHARE',NEW.runtime_schema) INTO category USING d.type_id;
  IF category IS NULL THEN RAISE EXCEPTION 'BOOKING_SERVICE_TYPE_INVALID'; END IF;
  IF d.base_version IS NULL THEN
  -- Apply exactly the existing create shape with the ID issued while drafting.
  EXECUTE format('INSERT INTO %I.booking_services(id,title,description,service_type,duration_minutes,price_amount,
    counts_toward_membership,is_active,requires_companion_service,female_requires_female_technician,created_by)
    VALUES($1,$2,''__TYPE__:''||$3,$3,$4,$5,true,$6,$7,$8,$9)',NEW.runtime_schema)
   USING d.service_id,d.title,category,d.duration_minutes,d.price_amount,d.is_active,
    d.requires_companion_service,d.female_requires_female_technician,d.updated_by;
  ELSE
   -- Already locked and compared against its original external version.
   -- Use the in-transaction version after any type-name rewrite.
   EXECUTE format('SELECT updated_at FROM %I.booking_services WHERE id=$1 AND deleted_at IS NULL',NEW.runtime_schema)
    INTO target_version USING d.service_id;
   IF target_version IS NULL THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
   EXECUTE format('SELECT %I.apply_booking_service_batch($1,$2)',NEW.runtime_schema)
    INTO result USING jsonb_build_array(jsonb_build_object('op','update','serviceId',d.service_id,
     'expectedUpdatedAt',target_version,'title',d.title,'serviceType',category,'durationMinutes',d.duration_minutes,
     'priceAmount',d.base_amount,'requiresCompanionService',d.requires_companion_service,
     'femaleRequiresFemaleTechnician',d.female_requires_female_technician,'isActive',d.is_active)),d.updated_by;
   IF result->>'updated' IS DISTINCT FROM '1' THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
  END IF;
  END IF;
  DELETE FROM platform_private.root_booking_service_drafts WHERE tenant_id=NEW.id AND service_id=d.service_id;
  INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
   VALUES(NEW.updated_by,NEW.id,'ROOT_NATIVE_BOOKING_SERVICE_DRAFT_ACTIVATED',jsonb_build_object('serviceId',d.service_id,'removed',d.remove_on_activation));
 END LOOP;
 RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION platform_private.apply_root_booking_service_drafts() FROM PUBLIC,anon,authenticated,service_role;
-- PostgreSQL orders same-kind triggers by name. Materialize type drafts first.
CREATE TRIGGER apply_root_preconfigured_booking_services_on_activation AFTER UPDATE OF features ON platform_private.tenants FOR EACH ROW
 WHEN(OLD.features->'booking' IS DISTINCT FROM 'true'::jsonb AND NEW.features->'booking'='true'::jsonb)
 EXECUTE FUNCTION platform_private.apply_root_booking_service_drafts();

DO $patch$
DECLARE target regprocedure; definition text; anchor text; patch text;
BEGIN
 FOR target,anchor,patch IN VALUES
 ('public.platform_root_native_booking_catalog(text,text,text,jsonb)'::regprocedure,
  $old$'admin.booking.service.delete','admin.booking.services.batch',
   'admin.booking.price.catalog'$old$,
  $new$'admin.booking.service.delete','admin.booking.services.batch','admin.booking.service.discard-draft',
   'admin.booking.price.catalog'$new$),
 ('public.platform_root_native_booking_catalog(text,text,text,jsonb)'::regprocedure,
  $old$ IF p_action='admin.booking.type.restore' THEN$old$,
  $new$ IF p_action='admin.booking.service.discard-draft' THEN
   IF t.features->'booking'='true'::jsonb THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;
   id:=(p_input->>'serviceId')::uuid;
   expected:=(p_input->>'expectedUpdatedAt')::timestamptz;
   -- A stale or missing live row is precisely when the owner needs to
   -- discard. Compare the private draft version, never mutate the live row.
   DELETE FROM platform_private.root_booking_service_drafts s
    WHERE s.tenant_id=t.id AND s.service_id=id AND s.base_version IS NOT NULL AND s.updated_at=expected;
   IF NOT FOUND THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
   result:=jsonb_build_object('discarded',true);
   INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
    VALUES(actor,t.id,'ROOT_NATIVE_BOOKING_SERVICE_DRAFT_DISCARDED',jsonb_build_object('serviceId',id));
   INSERT INTO platform_private.requests(request_id,actor,operation,payload_hash,result)
    VALUES(req,actor,'native_root_booking_catalog',h,result);
   RETURN result;
 END IF;
 IF p_action='admin.booking.type.restore' THEN$new$),
 ('public.platform_root_native_booking_catalog(text,text,text,jsonb)'::regprocedure,
  $old$'admin.booking.type.reorder','admin.booking.type.restore')
   THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'$old$,
  $new$'admin.booking.type.reorder','admin.booking.type.restore','admin.booking.service.save','admin.booking.service.delete','admin.booking.services.batch','admin.booking.service.discard-draft')
   THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'$new$),
 ('public.platform_root_native_booking_catalog(text,text,text,jsonb)'::regprocedure,
  $old$     IF p_action='admin.booking.type.delete' THEN
      IF version_at IS NULL THEN$old$,
  $new$     IF p_action='admin.booking.type.delete' THEN
      IF EXISTS(SELECT 1 FROM platform_private.root_booking_service_drafts s WHERE s.tenant_id=t.id AND s.type_id=id)
      THEN RAISE EXCEPTION 'BOOKING_SERVICE_TYPE_IN_USE'; END IF;
      IF version_at IS NULL THEN$new$),
 ('public.platform_root_native_booking_catalog(text,text,text,jsonb)'::regprocedure,
  $old$   FOR op IN SELECT value FROM jsonb_array_elements(p_input->'operations') LOOP$old$,
  $new$   IF t.features->'booking' IS DISTINCT FROM 'true'::jsonb THEN
    result:=jsonb_build_object('summary',platform_private.save_root_booking_service_drafts(t,actor,p_input->'operations'));
    INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
     VALUES(actor,t.id,'ROOT_NATIVE_BOOKING_SERVICE_DRAFTS_SAVED',result);
    INSERT INTO platform_private.requests(request_id,actor,operation,payload_hash,result)
     VALUES(req,actor,'native_root_booking_catalog',h,result);
    RETURN result;
   END IF;
   FOR op IN SELECT value FROM jsonb_array_elements(p_input->'operations') LOOP$new$),
 ('public.platform_root_native_booking_settings(text,text,text,jsonb)'::regprocedure,
  $old$services jsonb;$old$, $new$services jsonb; pending_edits jsonb:='[]'; pending_service_removals jsonb:='[]';$new$),
 ('public.platform_root_native_booking_settings(text,text,text,jsonb)'::regprocedure,
  $old$'pendingServiceTypeRemovals',pending_removals,'services',services$old$,
  $new$'pendingServiceTypeRemovals',pending_removals,'services',services,'pendingServiceEdits',pending_edits,'pendingServiceRemovals',pending_service_removals$new$),
 ('public.platform_root_native_booking_settings(text,text,text,jsonb)'::regprocedure,
  $old$ cards:='[]';
 IF t.features->'points'='true'::jsonb THEN$old$,
  $new$ IF t.features->'booking' IS DISTINCT FROM 'true'::jsonb THEN
  SELECT coalesce(jsonb_agg(s||jsonb_build_object('preconfigurable',true)||CASE WHEN d.service_id IS NULL OR st IS NULL THEN '{}'::jsonb ELSE jsonb_build_object(
   'pendingActivation',true,
   'title',d.title,'serviceType',st->>'name','description','__TYPE__:'||(st->>'name'),
   'durationMinutes',d.duration_minutes,'requiresCompanionService',d.requires_companion_service,
   'femaleRequiresFemaleTechnician',d.female_requires_female_technician,'isActive',d.is_active,'updatedAt',d.updated_at)
   END ORDER BY pos),'[]'::jsonb)
  INTO services FROM jsonb_array_elements(services) WITH ORDINALITY AS entries(s,pos)
   LEFT JOIN platform_private.root_booking_service_drafts d ON d.tenant_id=t.id AND d.service_id=(s->>'serviceId')::uuid
    AND d.base_version=(s->>'updatedAt')::timestamptz
   LEFT JOIN LATERAL jsonb_array_elements(types) AS visible(st) ON st->>'id'=d.type_id::text
   WHERE d.remove_on_activation IS DISTINCT FROM true;
  SELECT coalesce(jsonb_agg(jsonb_build_object('serviceId',d.service_id,'title',d.title,'updatedAt',d.updated_at,
    'conflicted',NOT EXISTS (SELECT 1 FROM jsonb_array_elements(services) AS view(s)
     WHERE s->>'serviceId'=d.service_id::text AND s->'pendingActivation'='true'::jsonb))
    ORDER BY d.created_at,d.service_id),'[]'::jsonb)
   INTO pending_edits FROM platform_private.root_booking_service_drafts d
   WHERE d.tenant_id=t.id AND d.base_version IS NOT NULL AND NOT d.remove_on_activation;
  SELECT coalesce(jsonb_agg(jsonb_build_object('serviceId',d.service_id,'title',d.title,'updatedAt',d.updated_at)
    ORDER BY d.created_at,d.service_id),'[]'::jsonb)
   INTO pending_service_removals FROM platform_private.root_booking_service_drafts d
   WHERE d.tenant_id=t.id AND d.remove_on_activation;
  SELECT services||coalesce(jsonb_agg(jsonb_build_object('serviceId',d.service_id,'title',d.title,
     'description','__TYPE__:'||(st->>'name'),'serviceType',st->>'name',
     'durationMinutes',d.duration_minutes,'priceAmount',d.price_amount,'priceVersion',NULL,'nextPriceAt',NULL,'preactivation',true,
     'requiresCompanionService',d.requires_companion_service,'femaleRequiresFemaleTechnician',d.female_requires_female_technician,
     'isActive',d.is_active,'createdAt',d.created_at,'updatedAt',d.updated_at) ORDER BY d.created_at,d.service_id),'[]'::jsonb)
   INTO services FROM platform_private.root_booking_service_drafts d
    JOIN LATERAL jsonb_array_elements(types) AS visible(st) ON st->>'id'=d.type_id::text
   WHERE d.tenant_id=t.id AND d.base_version IS NULL;
 END IF;
 cards:='[]';
 IF t.features->'points'='true'::jsonb THEN$new$)
 LOOP
  definition:=pg_get_functiondef(target);
  IF length(definition)-length(replace(definition,anchor,''))<>length(anchor)
   THEN RAISE EXCEPTION 'ROOT_PRECONFIGURE_BOOKING_SERVICE_CONTRACT_CHANGED: %',anchor; END IF;
  EXECUTE replace(definition,anchor,patch);
 END LOOP;
END $patch$;
NOTIFY pgrst,'reload schema';

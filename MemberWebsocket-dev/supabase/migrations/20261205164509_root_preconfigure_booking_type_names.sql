-- The ordinary rename also changes pending/confirmed booking item labels.
-- Preparing a catalog name must not call that booking operation.
CREATE TABLE platform_private.root_booking_type_name_drafts (
 tenant_id uuid NOT NULL REFERENCES platform_private.tenants(id) ON DELETE CASCADE,
 type_id uuid NOT NULL,
 base_name text,
 base_version timestamptz,
 remove_on_activation boolean NOT NULL DEFAULT false,
 new_sort_order integer CHECK (new_sort_order BETWEEN 0 AND 1000),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 80 AND name!~'[[:cntrl:]]'),
 updated_at timestamptz NOT NULL,
 updated_by text NOT NULL,
 CHECK ((base_name IS NULL AND base_version IS NULL AND new_sort_order IS NOT NULL) OR
        (base_name IS NOT NULL AND base_version IS NOT NULL)),
 CHECK (NOT remove_on_activation OR base_version IS NOT NULL),
 PRIMARY KEY (tenant_id,type_id)
);
CREATE UNIQUE INDEX root_booking_type_draft_tenant_name
 ON platform_private.root_booking_type_name_drafts(tenant_id,lower(btrim(name)));
ALTER TABLE platform_private.root_booking_type_name_drafts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON platform_private.root_booking_type_name_drafts FROM PUBLIC,anon,authenticated,service_role;

-- Tickets and activities require service IDs, not type IDs. Never remove
-- a classification still needed by a live service or an open booking.
CREATE FUNCTION platform_private.require_root_booking_type_removable(t platform_private.tenants,p_id uuid,p_name text)
RETURNS void LANGUAGE plpgsql SET search_path='' AS $fn$
DECLARE referenced boolean;
BEGIN
 IF t.runtime_schema IS DISTINCT FROM ('business_'||replace(t.id::text,'-',''))
 THEN RAISE EXCEPTION 'BUSINESS_FORBIDDEN'; END IF;
 EXECUTE format($check$
  SELECT EXISTS (SELECT 1 FROM %1$I.booking_services s WHERE s.deleted_at IS NULL
    AND s.counts_toward_membership IS DISTINCT FROM false AND lower(btrim(s.service_type))=lower(btrim($1)))
  OR EXISTS (SELECT 1 FROM %1$I.booking_items i JOIN %1$I.bookings b ON b.id=i.booking_id
    WHERE b.status IN ('pending','confirmed') AND lower(btrim(i.service_type))=lower(btrim($1)))
  OR ($3 AND EXISTS (SELECT 1 FROM %1$I.booking_service_type_rewards r WHERE r.service_type_id=$2))
 $check$,t.runtime_schema) INTO referenced USING p_name,p_id,t.features->'points' IS DISTINCT FROM 'true'::jsonb;
 IF referenced THEN RAISE EXCEPTION 'BOOKING_SERVICE_TYPE_IN_USE'; END IF;
END $fn$;
REVOKE ALL ON FUNCTION platform_private.require_root_booking_type_removable(platform_private.tenants,uuid,text)
 FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION platform_private.apply_root_booking_type_name_drafts()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE d platform_private.root_booking_type_name_drafts; changed int; duplicate boolean; live_version timestamptz;
BEGIN
 FOR d IN SELECT * FROM platform_private.root_booking_type_name_drafts WHERE tenant_id=NEW.id ORDER BY type_id
 LOOP
  IF NEW.runtime_schema IS DISTINCT FROM ('business_'||replace(NEW.id::text,'-',''))
  THEN RAISE EXCEPTION 'BUSINESS_FORBIDDEN'; END IF;
  IF d.remove_on_activation THEN
   EXECUTE format('SELECT updated_at FROM %I.booking_service_types WHERE id=$1 AND name=$2 FOR UPDATE',NEW.runtime_schema)
    INTO live_version USING d.type_id,d.base_name;
   IF live_version IS DISTINCT FROM d.base_version THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
   PERFORM platform_private.require_root_booking_type_removable(NEW,d.type_id,d.base_name);
   EXECUTE format('SELECT %I.delete_booking_service_type($1,$2)',NEW.runtime_schema) USING d.type_id,NEW.updated_by;
  ELSE
   EXECUTE format('SELECT EXISTS(SELECT 1 FROM %I.booking_service_types
     WHERE id<>$1 AND lower(btrim(name))=lower(btrim($2)))',NEW.runtime_schema)
    INTO duplicate USING d.type_id,d.name;
   IF duplicate THEN RAISE EXCEPTION 'DUPLICATE_SERVICE_TYPE'; END IF;
   IF d.base_version IS NULL THEN
    EXECUTE format('INSERT INTO %I.booking_service_types(id,name,sort_order,created_at,updated_at)
      VALUES($1,$2,$3,$4,clock_timestamp())',NEW.runtime_schema) USING d.type_id,d.name,d.new_sort_order,d.created_at;
   ELSE
    EXECUTE format('UPDATE %I.booking_service_types SET name=$1,sort_order=coalesce($5,sort_order),updated_at=clock_timestamp()
      WHERE id=$2 AND updated_at=$3 AND name=$4',NEW.runtime_schema)
     USING d.name,d.type_id,d.base_version,d.base_name,d.new_sort_order;
    GET DIAGNOSTICS changed=ROW_COUNT;
    IF changed<>1 THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
    -- A sort-only draft must not change the service version or booking labels.
    IF d.name IS DISTINCT FROM d.base_name THEN
     EXECUTE format('UPDATE %I.booking_services SET service_type=$1,description=''__TYPE__:''||$1,updated_at=clock_timestamp()
       WHERE deleted_at IS NULL AND counts_toward_membership IS DISTINCT FROM false
         AND lower(btrim(service_type))=lower(btrim($2))',NEW.runtime_schema)
      USING d.name,d.base_name;
     -- Open appointments still resolve rewards by type name. Only booking_items
     -- has a type snapshot (20261130095113); do not touch closed history.
     IF lower(btrim(d.name))<>lower(btrim(d.base_name)) THEN
      EXECUTE format($rename$
       UPDATE %1$I.booking_items i SET service_type=$1 FROM %1$I.bookings b
        WHERE b.id=i.booking_id AND b.status IN ('pending','confirmed') AND lower(btrim(i.service_type))=lower(btrim($2))
      $rename$,NEW.runtime_schema) USING d.name,d.base_name;
     END IF;
    END IF;
   END IF;
  END IF;
  DELETE FROM platform_private.root_booking_type_name_drafts WHERE tenant_id=NEW.id AND type_id=d.type_id;
  INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
   VALUES(NEW.updated_by,NEW.id,'ROOT_NATIVE_BOOKING_TYPE_DRAFT_ACTIVATED',jsonb_build_object('typeId',d.type_id,'removed',d.remove_on_activation));
 END LOOP;
 RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION platform_private.apply_root_booking_type_name_drafts() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER apply_root_booking_type_names_on_activation AFTER UPDATE OF features ON platform_private.tenants FOR EACH ROW
 WHEN (OLD.features->'booking' IS DISTINCT FROM 'true'::jsonb AND NEW.features->'booking'='true'::jsonb)
 EXECUTE FUNCTION platform_private.apply_root_booking_type_name_drafts();

DO $patch$
DECLARE target regprocedure; definition text; anchor text; patch text;
BEGIN
 FOR target,anchor,patch IN VALUES
 ('public.platform_root_native_booking_catalog(text,text,text,jsonb)'::regprocedure,
  'store_id constant uuid', 'draft_version timestamptz; root_new_sort_order integer; order_matches boolean;
 store_id constant uuid'),
 ('public.platform_root_native_booking_catalog(text,text,text,jsonb)'::regprocedure,
  $old$'admin.booking.type.reorder','admin.booking.service.save'$old$,
  $new$'admin.booking.type.reorder','admin.booking.type.restore','admin.booking.service.save'$new$),
 ('public.platform_root_native_booking_catalog(text,text,text,jsonb)'::regprocedure,
  $old$IF t.features->'booking' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;$old$,
  $new$IF t.features->'booking' IS DISTINCT FROM 'true'::jsonb AND p_action NOT IN ('admin.booking.type.create','admin.booking.type.update','admin.booking.type.delete','admin.booking.type.reorder','admin.booking.type.restore')
   THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;$new$),
 ('public.platform_root_native_booking_catalog(text,text,text,jsonb)'::regprocedure,
  $old$ IF p_action IN ('admin.booking.type.create','admin.booking.type.update','admin.booking.type.delete') THEN$old$,
  $new$ IF p_action='admin.booking.type.restore' THEN
   IF t.features->'booking'='true'::jsonb THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;
   id:=(p_input->>'typeId')::uuid;
   expected:=(p_input->>'expectedUpdatedAt')::timestamptz;
   SELECT d.base_version INTO draft_version FROM platform_private.root_booking_type_name_drafts d
    WHERE d.tenant_id=t.id AND d.type_id=id AND d.remove_on_activation AND d.updated_at=expected FOR UPDATE;
   IF NOT FOUND THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
   EXECUTE format('SELECT updated_at FROM %I.booking_service_types WHERE id=$1 FOR UPDATE',p) INTO version_at USING id;
   IF version_at IS DISTINCT FROM draft_version THEN
    DELETE FROM platform_private.root_booking_type_name_drafts d WHERE d.tenant_id=t.id AND d.type_id=id;
   ELSE
    UPDATE platform_private.root_booking_type_name_drafts d SET remove_on_activation=false,updated_at=clock_timestamp(),updated_by=actor
     WHERE d.tenant_id=t.id AND d.type_id=id;
   END IF;
   result:=jsonb_build_object('restored',true);
   INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
    VALUES(actor,t.id,'ROOT_NATIVE_BOOKING_TYPE_DRAFT_REMOVAL_UNDONE',jsonb_build_object('typeId',id));
   INSERT INTO platform_private.requests(request_id,actor,operation,payload_hash,result)
    VALUES(req,actor,'native_root_booking_catalog',h,result);
   RETURN result;
 END IF;
 IF p_action IN ('admin.booking.type.create','admin.booking.type.update','admin.booking.type.delete') THEN$new$),
 ('public.platform_root_native_booking_catalog(text,text,text,jsonb)'::regprocedure,
  $old$   IF p_action='admin.booking.type.delete' THEN$old$,
  $new$   IF t.features->'booking' IS DISTINCT FROM 'true'::jsonb THEN
     IF p_action='admin.booking.type.delete' THEN
      IF version_at IS NULL THEN
       DELETE FROM platform_private.root_booking_type_name_drafts d
        WHERE d.tenant_id=t.id AND d.type_id=id AND d.base_version IS NULL;
       result:=jsonb_build_object('deleted',true);
      ELSE
       PERFORM platform_private.require_root_booking_type_removable(t,id,old_type);
       INSERT INTO platform_private.root_booking_type_name_drafts AS draft
        (tenant_id,type_id,base_name,base_version,name,updated_at,updated_by,remove_on_activation)
        VALUES(t.id,id,old_type,version_at,old_type,clock_timestamp(),actor,true)
        ON CONFLICT (tenant_id,type_id) DO UPDATE SET remove_on_activation=true,
         name=CASE WHEN draft.base_version=excluded.base_version THEN draft.name ELSE excluded.name END,
         new_sort_order=CASE WHEN draft.base_version=excluded.base_version THEN draft.new_sort_order END,
         base_version=excluded.base_version,base_name=excluded.base_name,
         updated_at=excluded.updated_at,updated_by=excluded.updated_by;
       result:=jsonb_build_object('deleted',true,'pendingActivation',true);
      END IF;
      INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
       VALUES(actor,t.id,'ROOT_NATIVE_BOOKING_TYPE_DRAFT_REMOVAL_SAVED',jsonb_build_object('typeId',id,'pendingActivation',version_at IS NOT NULL));
      INSERT INTO platform_private.requests(request_id,actor,operation,payload_hash,result)
       VALUES(req,actor,'native_root_booking_catalog',h,result);
      RETURN result;
     ELSIF p_action='admin.booking.type.create' THEN
      id:=gen_random_uuid();
      EXECUTE format('SELECT coalesce(max(sort_order),-1) FROM %I.booking_service_types',p) INTO root_new_sort_order;
      SELECT least(1000,greatest(root_new_sort_order,coalesce(max(d.new_sort_order),-1))+1)
       INTO root_new_sort_order FROM platform_private.root_booking_type_name_drafts d WHERE d.tenant_id=t.id;
     ELSE
      SELECT d.new_sort_order INTO root_new_sort_order FROM platform_private.root_booking_type_name_drafts d
       WHERE d.tenant_id=t.id AND d.type_id=id AND d.base_version IS NOT DISTINCT FROM version_at;
     END IF;
     -- Save only display names here. A reward change is a distinct operation;
     -- an unchanged current reward sent by the original form is harmless.
     IF t.features->'points'='true'::jsonb AND p_input ?& ARRAY['rewardMinutesPerPoint','rewardPointCardId'] THEN
      EXECUTE format('SELECT minutes_per_point,point_card_id FROM %I.booking_service_type_rewards WHERE service_type_id=$1',p)
       INTO minutes,card USING id;
      IF minutes IS DISTINCT FROM (p_input->>'rewardMinutesPerPoint')::int
        OR card IS DISTINCT FROM (p_input->>'rewardPointCardId')::uuid
      THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;
     ELSIF p_input->>'rewardMinutesPerPoint' IS NOT NULL OR p_input->>'rewardPointCardId' IS NOT NULL THEN
      RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED';
     END IF;
     next_type:=btrim(p_input->>'name');
     IF next_type IS NULL OR char_length(next_type) NOT BETWEEN 1 AND 80 OR next_type~'[[:cntrl:]]'
     THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
     EXECUTE format('SELECT EXISTS(SELECT 1 FROM %I.booking_service_types WHERE id<>$1 AND lower(btrim(name))=lower($2))',p)
      INTO matching USING id,next_type;
     IF matching OR EXISTS(SELECT 1 FROM platform_private.root_booking_type_name_drafts
       WHERE tenant_id=t.id AND type_id<>id AND lower(btrim(name))=lower(next_type))
     THEN RAISE EXCEPTION 'DUPLICATE_SERVICE_TYPE'; END IF;
     INSERT INTO platform_private.root_booking_type_name_drafts
       (tenant_id,type_id,base_name,base_version,name,updated_at,updated_by,new_sort_order)
       VALUES(t.id,id,old_type,version_at,next_type,clock_timestamp(),actor,root_new_sort_order)
      ON CONFLICT (tenant_id,type_id) DO UPDATE SET base_name=excluded.base_name,base_version=excluded.base_version,
        name=excluded.name,updated_at=excluded.updated_at,updated_by=excluded.updated_by,new_sort_order=excluded.new_sort_order;
     result:=jsonb_build_object('id',id);
     INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
      VALUES(actor,t.id,'ROOT_NATIVE_BOOKING_TYPE_DRAFT_SAVED',result);
     INSERT INTO platform_private.requests(request_id,actor,operation,payload_hash,result)
      VALUES(req,actor,'native_root_booking_catalog',h,result);
     RETURN result;
   END IF;
   IF p_action='admin.booking.type.delete' THEN$new$),
 ('public.platform_root_native_booking_catalog(text,text,text,jsonb)'::regprocedure,
  $old$    IF expected IS NULL OR version_at IS DISTINCT FROM expected THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;$old$,
  $new$    IF t.features->'booking' IS DISTINCT FROM 'true'::jsonb THEN
     IF EXISTS(SELECT 1 FROM platform_private.root_booking_type_name_drafts d
       WHERE d.tenant_id=t.id AND d.type_id=id AND d.remove_on_activation)
     THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
     SELECT d.updated_at INTO draft_version FROM platform_private.root_booking_type_name_drafts d
      WHERE d.tenant_id=t.id AND d.type_id=id AND d.base_version IS NOT DISTINCT FROM version_at;
     IF expected IS NULL OR expected IS DISTINCT FROM coalesce(draft_version,version_at) THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
    ELSIF expected IS NULL OR version_at IS DISTINCT FROM expected THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;$new$),
 ('public.platform_root_native_booking_catalog(text,text,text,jsonb)'::regprocedure,
  $old$   PERFORM public.platform_root_merchant_catalog_order(actor,p_slug,issued,'booking-types',p_input->'order');$old$,
  $new$   IF t.features->'booking' IS DISTINCT FROM 'true'::jsonb THEN
    IF jsonb_typeof(p_input->'order') IS DISTINCT FROM 'array'
      OR jsonb_array_length(p_input->'order') NOT BETWEEN 1 AND 1001
    THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
    EXECUTE format('LOCK TABLE %I.booking_service_types IN SHARE ROW EXCLUSIVE MODE',p);
    -- The tenant/session lock serializes draft saves and activation. Compare the
    -- complete visible list, including the unpublished types, before any write.
    EXECUTE format($sort$
      WITH requested AS (
       SELECT (entry->>'id')::uuid AS id,(entry->>'updatedAt')::timestamptz AS version,
        (ordinality-1)::int AS next_order
       FROM jsonb_array_elements($1) WITH ORDINALITY AS items(entry,ordinality)
      ), visible AS (
       SELECT st.id,st.name AS base_name,st.updated_at AS base_version,
        coalesce(d.name,st.name) AS name,coalesce(d.updated_at,st.updated_at) AS version,
        coalesce(d.new_sort_order,st.sort_order) AS sort_order,st.created_at
       FROM %I.booking_service_types st LEFT JOIN platform_private.root_booking_type_name_drafts d
        ON d.tenant_id=$2 AND d.type_id=st.id AND d.base_version=st.updated_at
       WHERE NOT EXISTS (SELECT 1 FROM platform_private.root_booking_type_name_drafts x
         WHERE x.tenant_id=$2 AND x.type_id=st.id AND x.remove_on_activation)
       UNION ALL
       SELECT d.type_id,d.base_name,d.base_version,d.name,d.updated_at,d.new_sort_order,d.created_at
       FROM platform_private.root_booking_type_name_drafts d WHERE d.tenant_id=$2 AND d.base_version IS NULL
      ), validation AS (
       SELECT (SELECT count(*) FROM requested)=(SELECT count(*) FROM visible)
         AND (SELECT count(*)=count(DISTINCT id) FROM requested)
         AND NOT EXISTS (SELECT 1 FROM requested r LEFT JOIN visible v ON v.id=r.id
                           WHERE v.id IS NULL OR v.version IS DISTINCT FROM r.version) AS matches
      ), saved AS (
       INSERT INTO platform_private.root_booking_type_name_drafts
        (tenant_id,type_id,base_name,base_version,name,updated_at,updated_by,new_sort_order,created_at)
       SELECT $2,v.id,v.base_name,v.base_version,v.name,clock_timestamp(),$3,r.next_order,v.created_at
        FROM requested r JOIN visible v ON r.id=v.id CROSS JOIN validation
        WHERE validation.matches AND v.sort_order IS DISTINCT FROM r.next_order
       ON CONFLICT (tenant_id,type_id) DO UPDATE SET
        base_name=excluded.base_name,base_version=excluded.base_version,name=excluded.name,
        new_sort_order=excluded.new_sort_order,updated_at=excluded.updated_at,updated_by=excluded.updated_by
      )
      SELECT matches FROM validation
    $sort$,p) INTO order_matches USING p_input->'order',t.id,actor;
    IF NOT order_matches THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
    result:=jsonb_build_object('reordered',true);
    INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
     VALUES(actor,t.id,'ROOT_NATIVE_BOOKING_TYPE_DRAFT_ORDER_SAVED',jsonb_build_object('count',jsonb_array_length(p_input->'order')));
    INSERT INTO platform_private.requests(request_id,actor,operation,payload_hash,result)
     VALUES(req,actor,'native_root_booking_catalog',h,result);
    RETURN result;
   END IF;
   PERFORM public.platform_root_merchant_catalog_order(actor,p_slug,issued,'booking-types',p_input->'order');$new$),
 ('public.platform_root_native_booking_settings(text,text,text,jsonb)'::regprocedure,
  $old$types jsonb; services jsonb;$old$,
  $new$types jsonb; pending_removals jsonb:='[]'; services jsonb;$new$),
 ('public.platform_root_native_booking_settings(text,text,text,jsonb)'::regprocedure,
  $old$'serviceTypes',types,'services',services$old$,
  $new$'serviceTypes',types,'pendingServiceTypeRemovals',pending_removals,'services',services$new$),
 ('public.platform_root_native_booking_settings(text,text,text,jsonb)'::regprocedure,
  $old$'serviceType',coalesce(s.service_type,''),$old$,
  $new$'serviceType',coalesce(d.name,s.service_type,''),$new$),
 ('public.platform_root_native_booking_settings(text,text,text,jsonb)'::regprocedure,
  $old$FROM %I.%I s WHERE s.deleted_at IS NULL AND s.id<>$1
 $sql$,p,catalog_source) INTO services USING store_id;$old$,
  $new$FROM %1$I.%2$I s LEFT JOIN platform_private.root_booking_type_name_drafts d ON $3 AND d.tenant_id=$2
       AND NOT d.remove_on_activation AND lower(btrim(d.base_name))=lower(btrim(s.service_type))
       AND EXISTS(SELECT 1 FROM %1$I.booking_service_types st WHERE st.id=d.type_id AND st.updated_at=d.base_version)
   WHERE s.deleted_at IS NULL AND s.id<>$1
 $sql$,p,catalog_source) INTO services USING store_id,t.id,t.features->'booking' IS DISTINCT FROM 'true'::jsonb;$new$),
 ('public.platform_root_native_booking_settings(text,text,text,jsonb)'::regprocedure,
  $old$'id',st.id,'name',st.name,'sortOrder',st.sort_order,$old$,
  $new$'id',st.id,'name',coalesce(d.name,st.name),'sortOrder',coalesce(d.new_sort_order,st.sort_order),$new$),
 ('public.platform_root_native_booking_settings(text,text,text,jsonb)'::regprocedure,
  $old$'createdAt',st.created_at,'updatedAt',st.updated_at) ORDER BY st.sort_order,st.created_at,st.id),'[]')
   FROM %1$I.booking_service_types st$old$,
  $new$'createdAt',st.created_at,'updatedAt',coalesce(d.updated_at,st.updated_at)) ORDER BY st.sort_order,st.created_at,st.id),'[]')
   FROM %1$I.booking_service_types st
   LEFT JOIN platform_private.root_booking_type_name_drafts d ON $3 AND d.tenant_id=$2 AND d.type_id=st.id AND d.base_version=st.updated_at$new$),
 ('public.platform_root_native_booking_settings(text,text,text,jsonb)'::regprocedure,
  $old$ $sql$,p) INTO types USING t.features->'points'='true'::jsonb;$old$,
  $new$   WHERE NOT $3 OR NOT EXISTS (SELECT 1 FROM platform_private.root_booking_type_name_drafts x
     WHERE x.tenant_id=$2 AND x.type_id=st.id AND x.remove_on_activation)
 $sql$,p) INTO types USING t.features->'points'='true'::jsonb,t.id,t.features->'booking' IS DISTINCT FROM 'true'::jsonb;
 IF t.features->'booking' IS DISTINCT FROM 'true'::jsonb THEN
  SELECT types||coalesce(jsonb_agg(jsonb_build_object('id',d.type_id,'name',d.name,'sortOrder',d.new_sort_order,
   'rewardMinutesPerPoint',NULL,'rewardPointCardId',NULL,'rewardPointCardTitle','',
   'createdAt',d.created_at,'updatedAt',d.updated_at) ORDER BY d.new_sort_order,d.created_at,d.type_id),'[]'::jsonb)
   INTO types FROM platform_private.root_booking_type_name_drafts d WHERE d.tenant_id=t.id AND d.base_version IS NULL;
  SELECT coalesce(jsonb_agg(entry ORDER BY (entry->>'sortOrder')::int,(entry->>'createdAt')::timestamptz,entry->>'id'),'[]'::jsonb)
   INTO types FROM jsonb_array_elements(types) AS entries(entry);
  SELECT coalesce(jsonb_agg(jsonb_build_object('id',d.type_id,'name',d.name,'updatedAt',d.updated_at)
    ORDER BY d.updated_at,d.type_id),'[]'::jsonb)
   INTO pending_removals FROM platform_private.root_booking_type_name_drafts d
   WHERE d.tenant_id=t.id AND d.remove_on_activation;
 END IF;$new$)
 LOOP
  definition:=pg_get_functiondef(target);
  IF length(definition)-length(replace(definition,anchor,''))<>length(anchor)
   THEN RAISE EXCEPTION 'ROOT_PRECONFIGURE_BOOKING_TYPE_CONTRACT_CHANGED: %',anchor; END IF;
  EXECUTE replace(definition,anchor,patch);
 END LOOP;
END $patch$;
NOTIFY pgrst,'reload schema';

-- Root-only technician settings. These drafts cannot become eligible roster
-- entries before booking and technician activation.
CREATE TABLE platform_private.root_technician_roster_drafts(
 tenant_id uuid NOT NULL REFERENCES platform_private.tenants(id) ON DELETE CASCADE,
 technician_id uuid NOT NULL,
 base_version timestamptz,
 version timestamptz NOT NULL DEFAULT clock_timestamp(),
 name text NOT NULL CHECK(length(name) BETWEEN 1 AND 80),
 gender text NOT NULL CHECK(gender IN ('male','female')),
 sort_order integer NOT NULL CHECK(sort_order BETWEEN 0 AND 9999),
 active boolean NOT NULL,
 service_ids uuid[] NOT NULL,
 actor text NOT NULL,
 PRIMARY KEY(tenant_id,technician_id)
);
ALTER TABLE platform_private.root_technician_roster_drafts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE platform_private.root_technician_roster_drafts FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION platform_private.root_technician_roster_draft_view(d platform_private.root_technician_roster_drafts)
RETURNS jsonb LANGUAGE sql STABLE SET search_path='' AS $fn$
 SELECT jsonb_build_object('technicianId',d.technician_id,'name',d.name,'isActive',d.active,'gender',d.gender,
  'sortOrder',d.sort_order,'allowedServiceIds',d.service_ids,'updatedAt',d.version,'pendingActivation',true)
$fn$;
REVOKE ALL ON FUNCTION platform_private.root_technician_roster_draft_view(platform_private.root_technician_roster_drafts)
 FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION platform_private.root_technician_roster_valid_services(t platform_private.tenants,allowed uuid[],closed boolean)
RETURNS void LANGUAGE plpgsql SET search_path='' AS $fn$
DECLARE physical uuid[]; permitted integer;
BEGIN
 EXECUTE format('SELECT coalesce(array_agg(s.id),''{}''::uuid[]) FROM (
  SELECT id FROM %I.booking_services WHERE id=ANY($1) AND is_active AND deleted_at IS NULL FOR SHARE) s',t.runtime_schema)
 INTO physical USING allowed;
 IF closed AND to_regclass('platform_private.root_booking_service_drafts') IS NOT NULL THEN
  SELECT count(*)::integer INTO permitted FROM unnest(allowed) id
   LEFT JOIN platform_private.root_booking_service_drafts d ON d.tenant_id=t.id AND d.service_id=id
   WHERE CASE WHEN d.service_id IS NULL THEN id=ANY(physical) ELSE d.is_active AND NOT d.remove_on_activation END;
 ELSE permitted:=cardinality(physical); END IF;
 IF permitted<>cardinality(allowed) THEN RAISE EXCEPTION 'INVALID_TECHNICIAN_SERVICES'; END IF;
END $fn$;
REVOKE ALL ON FUNCTION platform_private.root_technician_roster_valid_services(platform_private.tenants,uuid[],boolean)
 FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION platform_private.save_root_closed_technician_roster(
 t platform_private.tenants,actor text,expires_at timestamptz,tech uuid,expected timestamptz,input jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE draft platform_private.root_technician_roster_drafts; is_primary boolean; prior platform_private.requests; result jsonb;
 nonce uuid:=(input->>'requestId')::uuid; hash text; profile jsonb:=input->'profile'; v timestamptz; allowed uuid[];
 caption text; duplicate boolean; enabled boolean; gender text; seq integer;
BEGIN
 IF t.features->'booking'='true'::jsonb AND t.features->'technician' IS DISTINCT FROM 'false'::jsonb
 THEN RAISE EXCEPTION 'TECHNICIAN_UNAVAILABLE'; END IF;
 IF nonce IS NULL OR coalesce(input->>'hash','') !~ '^[a-f0-9]{64}$'
  OR jsonb_typeof(profile) IS DISTINCT FROM 'object' OR profile-ARRAY['name','gender','sortOrder','active','serviceIds']<>'{}'::jsonb
  OR profile->'active' IS DISTINCT FROM input->'isActive' OR jsonb_typeof(profile->'active') IS DISTINCT FROM 'boolean'
  OR jsonb_typeof(profile->'name') IS DISTINCT FROM 'string'
  OR length(btrim(profile->>'name')) NOT BETWEEN 1 AND 80 OR profile->>'name'~'[[:cntrl:]]'
  OR coalesce(profile->>'gender','') NOT IN ('male','female')
  OR jsonb_typeof(profile->'sortOrder') IS DISTINCT FROM 'number' OR coalesce(profile->>'sortOrder','') !~ '^(0|[1-9][0-9]{0,3})$'
  OR jsonb_typeof(profile->'serviceIds') IS DISTINCT FROM 'array'
  THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 IF jsonb_array_length(profile->'serviceIds')>200 OR EXISTS(SELECT 1 FROM jsonb_array_elements(profile->'serviceIds') item
  WHERE jsonb_typeof(item) IS DISTINCT FROM 'string' OR (item#>>'{}') !~ '^[a-fA-F0-9]{8}(-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}$')
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 caption:=btrim(profile->>'name');gender:=profile->>'gender';seq:=(profile->>'sortOrder')::integer;enabled:=(profile->>'active')::boolean;
 SELECT ARRAY(SELECT DISTINCT id::uuid FROM jsonb_array_elements_text(profile->'serviceIds') ID ORDER BY id::uuid) INTO allowed;
 IF cardinality(allowed)<>jsonb_array_length(profile->'serviceIds')
  OR '00000000-0000-4000-8000-000000000010'::uuid=ANY(allowed) THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 IF enabled AND cardinality(allowed)=0 THEN RAISE EXCEPTION 'TECHNICIAN_SERVICE_REQUIRED'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(nonce::text,0));
 IF expires_at<=clock_timestamp() THEN RAISE EXCEPTION 'WORKBENCH_SESSION_INVALID'; END IF;
 hash:=encode(sha256(convert_to(t.id::text||':'||(input->>'hash'),'UTF8')),'hex');
 SELECT * INTO prior FROM platform_private.requests WHERE request_id=nonce;
 IF FOUND THEN
  IF prior.actor IS DISTINCT FROM actor OR prior.operation<>'root_closed_technician_roster' OR prior.payload_hash<>hash
  THEN RAISE EXCEPTION 'PLATFORM_REQUEST_CONFLICT'; END IF;
  RETURN prior.result;
 END IF;
 IF tech IS NOT NULL THEN
  SELECT * INTO draft FROM platform_private.root_technician_roster_drafts d WHERE d.tenant_id=t.id AND d.technician_id=tech;
  EXECUTE format('SELECT updated_at FROM %I.booking_technicians WHERE id=$1 AND removed_at IS NULL FOR SHARE',t.runtime_schema)
   INTO v USING tech;
  IF (v IS NULL AND draft.technician_id IS NULL) OR coalesce(draft.version,v) IS DISTINCT FROM expected
   OR (draft.technician_id IS NOT NULL AND v IS DISTINCT FROM draft.base_version) THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
 ELSE tech:=gen_random_uuid(); END IF;
 IF v IS NOT NULL AND NOT enabled THEN
  EXECUTE format('SELECT primary_technician_id=$1 FROM %I.booking_settings WHERE id=1 FOR SHARE',t.runtime_schema)
   INTO is_primary USING tech;
  IF is_primary THEN RAISE EXCEPTION 'BOOKING_PRIMARY_TECHNICIAN_DISABLED'; END IF;
 END IF;
 EXECUTE format('SELECT EXISTS(SELECT 1 FROM %I.booking_technicians WHERE id<>$1 AND removed_at IS NULL AND lower(btrim(name))=lower($2))',t.runtime_schema)
  INTO duplicate USING tech,caption;
 IF duplicate OR EXISTS(SELECT 1 FROM platform_private.root_technician_roster_drafts d
  WHERE d.tenant_id=t.id AND d.technician_id<>tech AND lower(d.name)=lower(caption))
 THEN RAISE EXCEPTION 'DUPLICATE_TECHNICIAN'; END IF;
 PERFORM platform_private.root_technician_roster_valid_services(t,allowed,true);
 INSERT INTO platform_private.root_technician_roster_drafts(tenant_id,technician_id,base_version,name,gender,sort_order,active,service_ids,actor)
  VALUES(t.id,tech,v,caption,gender,seq,enabled,allowed,actor)
  ON CONFLICT(tenant_id,technician_id) DO UPDATE SET name=excluded.name,gender=excluded.gender,sort_order=excluded.sort_order,
   active=excluded.active,service_ids=excluded.service_ids,actor=excluded.actor,
   version=greatest(clock_timestamp(),root_technician_roster_drafts.version+interval '1 microsecond')
  RETURNING * INTO draft;
 result:=jsonb_build_object('technician',platform_private.root_technician_roster_draft_view(draft));
 INSERT INTO platform_private.requests(request_id,actor,operation,payload_hash,result) VALUES(nonce,actor,'root_closed_technician_roster',hash,result);
 INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
  VALUES(actor,t.id,'ROOT_TECHNICIAN_ROSTER_DRAFT_SAVED',jsonb_build_object('technicianId',tech));
 RETURN result;
END $fn$;
REVOKE ALL ON FUNCTION platform_private.save_root_closed_technician_roster(platform_private.tenants,text,timestamptz,uuid,timestamptz,jsonb)
 FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION platform_private.activate_root_technician_roster_drafts()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE d platform_private.root_technician_roster_drafts; is_primary boolean; saved uuid;
BEGIN
 FOR d IN SELECT * FROM platform_private.root_technician_roster_drafts WHERE tenant_id=NEW.id ORDER BY technician_id LOOP
  IF NEW.runtime_schema IS DISTINCT FROM ('business_'||replace(NEW.id::text,'-','')) THEN RAISE EXCEPTION 'BUSINESS_FORBIDDEN'; END IF;
  PERFORM platform_private.root_technician_roster_valid_services(NEW,d.service_ids,false);
  BEGIN
   IF d.base_version IS NULL THEN
    EXECUTE format('INSERT INTO %I.booking_technicians(id,name,gender,sort_order,is_active,allowed_service_ids,created_by,updated_at)
     VALUES($1,$2,$3,$4,$5,$6,$7,greatest(clock_timestamp(),$8+interval ''1 microsecond''))',NEW.runtime_schema)
     USING d.technician_id,d.name,d.gender,d.sort_order,d.active,d.service_ids,d.actor,d.version;
   ELSE
    IF NOT d.active THEN
     EXECUTE format('SELECT primary_technician_id=$1 FROM %I.booking_settings WHERE id=1 FOR SHARE',NEW.runtime_schema)
      INTO is_primary USING d.technician_id;
     IF is_primary THEN RAISE EXCEPTION 'BOOKING_PRIMARY_TECHNICIAN_DISABLED'; END IF;
    END IF;
    EXECUTE format('UPDATE %I.booking_technicians SET name=$1,gender=$2,sort_order=$3,is_active=$4,allowed_service_ids=$5,
       updated_at=greatest(clock_timestamp(),$8+interval ''1 microsecond'')
      WHERE id=$6 AND updated_at=$7 AND removed_at IS NULL RETURNING id',NEW.runtime_schema)
     INTO saved USING d.name,d.gender,d.sort_order,d.active,d.service_ids,d.technician_id,d.base_version,d.version;
    IF saved IS NULL THEN RAISE EXCEPTION 'TECHNICIAN_ROSTER_DRAFT_CONFLICT'; END IF;
   END IF;
  EXCEPTION WHEN unique_violation THEN RAISE EXCEPTION 'DUPLICATE_TECHNICIAN'; END;
  DELETE FROM platform_private.root_technician_roster_drafts r WHERE r.tenant_id=NEW.id AND r.technician_id=d.technician_id;
  INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
   VALUES(d.actor,NEW.id,'ROOT_TECHNICIAN_ROSTER_DRAFT_ACTIVATED',jsonb_build_object('technicianId',d.technician_id));
 END LOOP;
 RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION platform_private.activate_root_technician_roster_drafts() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER apply_root_roster_drafts_on_technician_activation AFTER UPDATE OF features ON platform_private.tenants FOR EACH ROW
 WHEN ((OLD.features->'booking' IS DISTINCT FROM 'true'::jsonb OR OLD.features->'technician'='false'::jsonb)
  AND NEW.features->'booking'='true'::jsonb AND NEW.features->'technician' IS DISTINCT FROM 'false'::jsonb)
 EXECUTE FUNCTION platform_private.activate_root_technician_roster_drafts();

DO $patch$
DECLARE target regprocedure; definition text; anchor text; replacement text;
BEGIN
 FOR target,anchor,replacement IN VALUES
 ('public.platform_root_native_roster_profile(text,text,jsonb)'::regprocedure,
  $old$ actor:=a->>'actor';
 IF t.features->'booking'$old$,
  $new$ actor:=a->>'actor';
 IF NOT lifecycle AND (t.features->'booking' IS DISTINCT FROM 'true'::jsonb OR t.features->'technician'='false'::jsonb)
  AND t.runtime_schema=('business_'||replace(t.id::text,'-',''))
 THEN RETURN platform_private.save_root_closed_technician_roster(t,actor,(a->>'sessionExpiresAt')::timestamptz,tech,expected,p_input); END IF;
 IF t.features->'booking'$new$),
 ('public.platform_root_native_booking_settings(text,text,text,jsonb)'::regprocedure,
  $old$  RETURN jsonb_build_object('settings',settings,'technicians',technicians,'services',services);$old$,
  $new$  IF t.features->'booking' IS DISTINCT FROM 'true'::jsonb OR t.features->'technician'='false'::jsonb THEN
   WITH drafts AS (SELECT d.* FROM platform_private.root_technician_roster_drafts d WHERE d.tenant_id=t.id),
   displayed AS (
    SELECT CASE WHEN d.technician_id IS NULL THEN q ELSE platform_private.root_technician_roster_draft_view(d) END AS value
    FROM jsonb_array_elements(technicians) q LEFT JOIN drafts d ON d.technician_id=(q->>'technicianId')::uuid
    UNION ALL SELECT platform_private.root_technician_roster_draft_view(d) FROM drafts d WHERE d.base_version IS NULL
   ) SELECT coalesce(jsonb_agg(value ORDER BY (value->>'sortOrder')::integer,value->>'name',value->>'technicianId'),'[]'::jsonb)
     INTO technicians FROM displayed;
  END IF;
  RETURN jsonb_build_object('settings',settings,'technicians',technicians,'services',services);$new$)
 LOOP
  definition:=pg_get_functiondef(target);
  IF length(definition)-length(replace(definition,anchor,''))<>length(anchor)
  THEN RAISE EXCEPTION 'ROOT_PRECONFIGURE_TECHNICIAN_ROSTER_CONTRACT_CHANGED'; END IF;
  EXECUTE replace(definition,anchor,replacement);
 END LOOP;
END $patch$;
NOTIFY pgrst,'reload schema';

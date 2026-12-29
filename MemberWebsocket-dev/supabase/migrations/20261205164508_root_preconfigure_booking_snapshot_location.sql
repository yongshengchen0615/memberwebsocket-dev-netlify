-- Preserve the live geofence until both booking and at least one supported
-- snapshot feature are open. Receipt readers never consult this draft.
CREATE TABLE platform_private.root_booking_snapshot_location_drafts (
 tenant_id uuid PRIMARY KEY REFERENCES platform_private.tenants(id) ON DELETE CASCADE,
 location_required boolean NOT NULL,
 locations jsonb NOT NULL CHECK (jsonb_typeof(locations)='array' AND jsonb_array_length(locations)<=20),
 updated_by text NOT NULL,
 CHECK (NOT location_required OR jsonb_array_length(locations)>0)
);
ALTER TABLE platform_private.root_booking_snapshot_location_drafts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON platform_private.root_booking_snapshot_location_drafts FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION platform_private.root_booking_snapshot_operational(features jsonb)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path='' AS $fn$
 SELECT features->'booking' IS NOT DISTINCT FROM 'true'::jsonb
    AND (features->'points' IS NOT DISTINCT FROM 'true'::jsonb
         OR features->'events' IS NOT DISTINCT FROM 'true'::jsonb
         OR features->'calendar' IS NOT DISTINCT FROM 'true'::jsonb)
$fn$;
REVOKE ALL ON FUNCTION platform_private.root_booking_snapshot_operational(jsonb) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION platform_private.apply_root_booking_snapshot_location_draft()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE d platform_private.root_booking_snapshot_location_drafts; applied timestamptz;
BEGIN
 IF platform_private.root_booking_snapshot_operational(OLD.features)
    OR NOT platform_private.root_booking_snapshot_operational(NEW.features) THEN RETURN NEW; END IF;
 SELECT * INTO d FROM platform_private.root_booking_snapshot_location_drafts WHERE tenant_id=NEW.id;
 IF NOT FOUND THEN RETURN NEW; END IF;
 IF NEW.runtime_schema IS DISTINCT FROM ('business_'||replace(NEW.id::text,'-',''))
 THEN RAISE EXCEPTION 'BUSINESS_FORBIDDEN'; END IF;
 EXECUTE format('UPDATE %I.booking_settings SET snapshot_location_required=$1,snapshot_locations=$2,
   updated_at=clock_timestamp(),updated_by=$3 WHERE id=1 RETURNING updated_at',NEW.runtime_schema)
 INTO applied USING d.location_required,d.locations,d.updated_by;
 IF applied IS NULL THEN RAISE EXCEPTION 'BOOKING_SETTINGS_MISSING'; END IF;
 DELETE FROM platform_private.root_booking_snapshot_location_drafts WHERE tenant_id=NEW.id;
 INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
 VALUES(NEW.updated_by,NEW.id,'ROOT_NATIVE_SNAPSHOT_LOCATION_DRAFT_ACTIVATED',
  jsonb_build_object('version',applied,'configuredLocationCount',jsonb_array_length(d.locations)));
 RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION platform_private.apply_root_booking_snapshot_location_draft() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER apply_root_snapshot_location_on_activation AFTER UPDATE OF features ON platform_private.tenants
 FOR EACH ROW WHEN (OLD.features IS DISTINCT FROM NEW.features)
 EXECUTE FUNCTION platform_private.apply_root_booking_snapshot_location_draft();

DO $patch$
DECLARE target constant regprocedure:='public.platform_root_native_booking_settings(text,text,text,jsonb)'::regprocedure;
 definition text; anchor text; patch text;
BEGIN
 definition:=pg_get_functiondef(target);
 FOR anchor,patch IN VALUES
 ($old$snapshot_allowed:=t.features->'points' IS NOT DISTINCT FROM 'true'::jsonb
    OR t.features->'events' IS NOT DISTINCT FROM 'true'::jsonb OR t.features->'calendar' IS NOT DISTINCT FROM 'true'::jsonb;$old$,
  'snapshot_allowed:=platform_private.root_booking_snapshot_operational(t.features);'),
 ('  IF snapshot_allowed THEN
   sql_snapshot_required', '  -- Validate the same input for a live write or a private draft.
   sql_snapshot_required'),
 ('  ELSE
   -- Disabled modules are not licensed to change location values.
   sql_snapshot_required:=(b->>''snapshot_location_required'')::boolean;
   sql_snapshot_locations:=coalesce(b->''snapshot_locations'',''[]'');
  END IF;', ''),
 ('  IF snapshot_allowed THEN
   IF jsonb_typeof(p_input->''snapshotLocationRequired'')', '   IF jsonb_typeof(p_input->''snapshotLocationRequired'')'),
 ('   END LOOP;
  END IF;
  EXECUTE format(''UPDATE %I.booking_services', '   END LOOP;
  EXECUTE format(''UPDATE %I.booking_services'),
 ('snapshot_location_required=$8,snapshot_locations=$9,', 'snapshot_location_required=coalesce($8,b.snapshot_location_required),
    snapshot_locations=coalesce($9,b.snapshot_locations),'),
 ('    sql_snapshot_required,sql_snapshot_locations,', '    CASE WHEN snapshot_allowed THEN sql_snapshot_required END,
    CASE WHEN snapshot_allowed THEN sql_snapshot_locations END,'),
 ($old$  IF result IS NULL THEN RAISE EXCEPTION 'BOOKING_SETTINGS_CONFLICT'; END IF;
  INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)$old$,
  $new$  IF result IS NULL THEN RAISE EXCEPTION 'BOOKING_SETTINGS_CONFLICT'; END IF;
  IF NOT snapshot_allowed THEN
   IF sql_snapshot_required IS NOT DISTINCT FROM (b->>'snapshot_location_required')::boolean
     AND sql_snapshot_locations IS NOT DISTINCT FROM b->'snapshot_locations' THEN
    DELETE FROM platform_private.root_booking_snapshot_location_drafts WHERE tenant_id=t.id;
   ELSE
    INSERT INTO platform_private.root_booking_snapshot_location_drafts AS existing (tenant_id,location_required,locations,updated_by)
     VALUES(t.id,sql_snapshot_required,sql_snapshot_locations,actor)
     ON CONFLICT (tenant_id) DO UPDATE SET location_required=excluded.location_required,locations=excluded.locations,updated_by=excluded.updated_by
     WHERE (existing.location_required,existing.locations) IS DISTINCT FROM (excluded.location_required,excluded.locations);
   END IF;
  END IF;
  INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)$new$),
 ($old$'snapshotLocationRequired',CASE WHEN $2 THEN b.snapshot_location_required ELSE false END,
     'snapshotLocations',CASE WHEN $2 THEN b.snapshot_locations ELSE '[]'::jsonb END,$old$,
  $new$'snapshotLocationRequired',coalesce(d.location_required,b.snapshot_location_required),
     'snapshotLocations',coalesce(d.locations,b.snapshot_locations),'snapshotLocationPreactivation',NOT $2,$new$),
 ($old$FROM %1$I.booking_settings b JOIN %1$I.booking_services s ON s.id=$1 AND s.deleted_at IS NULL WHERE b.id=1
 $sql$,p) INTO settings USING store_id,snapshot_allowed;$old$,
  $new$FROM %1$I.booking_settings b JOIN %1$I.booking_services s ON s.id=$1 AND s.deleted_at IS NULL
     LEFT JOIN platform_private.root_booking_snapshot_location_drafts d ON NOT $2 AND d.tenant_id=$3
     WHERE b.id=1
 $sql$,p) INTO settings USING store_id,snapshot_allowed,t.id;$new$)
 LOOP
  IF length(definition)-length(replace(definition,anchor,''))<>length(anchor)
  THEN RAISE EXCEPTION 'ROOT_PRECONFIGURE_SNAPSHOT_LOCATION_CONTRACT_CHANGED: %',anchor; END IF;
  definition:=replace(definition,anchor,patch);
 END LOOP;
 EXECUTE definition;
END $patch$;
NOTIFY pgrst,'reload schema';

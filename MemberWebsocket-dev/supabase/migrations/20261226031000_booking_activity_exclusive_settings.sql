-- #505: shop-local ordered designation list, retaining the first ID as a
-- compatibility projection. No external role receives a new write endpoint.
CREATE FUNCTION platform_private.booking_activity_exclusive_policy()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $fn$
DECLARE desired uuid[]; selected uuid; found_id uuid; changed boolean;
BEGIN
 IF TG_OP='INSERT' THEN
  -- Existing provisioning and management code still inserts the scalar.
  desired:=new.primary_technician_ids;
  IF coalesce(cardinality(desired),0)=0 AND new.primary_technician_id IS NOT NULL THEN
   desired:=ARRAY[new.primary_technician_id];
  END IF;
  changed:=true;
 ELSIF new.primary_technician_ids IS DISTINCT FROM old.primary_technician_ids THEN
  desired:=new.primary_technician_ids; changed:=true;
 ELSIF new.primary_technician_id IS DISTINCT FROM old.primary_technician_id THEN
  -- A real legacy scalar change is an explicit replacement; a common
  -- unrelated save or stale required checkbox cannot discard other IDs.
  desired:=CASE WHEN new.primary_technician_id IS NULL THEN ARRAY[]::uuid[]
                ELSE ARRAY[new.primary_technician_id] END;
  changed:=true;
 ELSE
  desired:=old.primary_technician_ids; changed:=false;
 END IF;
 IF desired IS NULL OR coalesce(array_ndims(desired),1)>1 OR cardinality(desired)>500
   OR cardinality(desired)<>(SELECT count(DISTINCT id) FROM unnest(desired) a(id))
 THEN RAISE EXCEPTION 'BOOKING_ACTIVITY_EXCLUSIVE_INVALID'; END IF;
 IF changed THEN
  FOREACH selected IN ARRAY desired LOOP
   found_id:=NULL;
   -- The table's own verified shop schema supplies the roster, never a
   -- caller-supplied merchant identifier or the public template roster.
   EXECUTE format('SELECT k.id FROM %I.booking_technicians k WHERE k.id=$1 AND k.is_active AND (to_jsonb(k)->>''removed_at'') IS NULL FOR SHARE',TG_TABLE_SCHEMA)
    INTO found_id USING selected;
   IF found_id IS NULL THEN RAISE EXCEPTION 'BOOKING_ACTIVITY_EXCLUSIVE_INVALID'; END IF;
  END LOOP;
 END IF;
 -- Normalize unusual array lower bounds; keep the original order.
 new.primary_technician_ids:=ARRAY(SELECT unnest(desired));
 new.primary_technician_id:=new.primary_technician_ids[1];
 new.require_primary_technician:=cardinality(new.primary_technician_ids)>0;
 RETURN new;
END;
$fn$;

CREATE FUNCTION platform_private.install_booking_activity_exclusive_settings(p_schema text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
BEGIN
 IF p_schema IS NULL OR (p_schema IS DISTINCT FROM 'public' AND NOT EXISTS(
  SELECT 1 FROM platform_private.tenants t
  WHERE t.runtime_schema=p_schema AND p_schema=('business_'||replace(t.id::text,'-',''))
 )) THEN RAISE EXCEPTION 'PLATFORM_INVALID_BUSINESS_SCHEMA'; END IF;
 EXECUTE format('ALTER TABLE %I.booking_settings ADD COLUMN IF NOT EXISTS primary_technician_ids uuid[]',p_schema);
 -- Preserve old inactive scalar designations as historical configuration: an
 -- inactive staff member still cannot be booked; it must not silently open
 -- booking for everybody. New selection writes validate active same-shop IDs.
 EXECUTE format('UPDATE %I.booking_settings SET primary_technician_ids=CASE WHEN primary_technician_id IS NULL THEN ARRAY[]::uuid[] ELSE ARRAY[primary_technician_id] END WHERE primary_technician_ids IS NULL OR (cardinality(primary_technician_ids)=0 AND primary_technician_id IS NOT NULL)',p_schema);
 EXECUTE format('ALTER TABLE %I.booking_settings ALTER COLUMN primary_technician_ids SET DEFAULT ARRAY[]::uuid[], ALTER COLUMN primary_technician_ids SET NOT NULL',p_schema);
 EXECUTE format('DROP TRIGGER IF EXISTS booking_settings_derive_primary_requirement ON %I.booking_settings',p_schema);
 EXECUTE format('DROP TRIGGER IF EXISTS booking_settings_protect_primary_technician ON %I.booking_settings',p_schema);
 EXECUTE format('DROP TRIGGER IF EXISTS booking_settings_activity_exclusive_policy ON %I.booking_settings',p_schema);
 EXECUTE format('CREATE TRIGGER booking_settings_activity_exclusive_policy BEFORE INSERT OR UPDATE OF primary_technician_id,primary_technician_ids,require_primary_technician ON %I.booking_settings FOR EACH ROW EXECUTE FUNCTION platform_private.booking_activity_exclusive_policy()',p_schema);
END;
$fn$;

CREATE FUNCTION platform_private.provision_booking_activity_exclusive_settings()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
BEGIN
 IF new.runtime_schema IS NOT NULL AND (TG_OP='INSERT' OR new.runtime_schema IS DISTINCT FROM old.runtime_schema) THEN
  PERFORM platform_private.install_booking_activity_exclusive_settings(new.runtime_schema);
 END IF;
 RETURN NULL;
END;
$fn$;

REVOKE ALL ON FUNCTION platform_private.booking_activity_exclusive_policy(),
 platform_private.install_booking_activity_exclusive_settings(text),
 platform_private.provision_booking_activity_exclusive_settings()
 FROM PUBLIC,anon,authenticated,service_role;

DO $install$
DECLARE merchant record;
BEGIN
 IF to_regclass('public.booking_settings') IS NOT NULL THEN
  PERFORM platform_private.install_booking_activity_exclusive_settings('public');
 END IF;
 FOR merchant IN SELECT runtime_schema FROM platform_private.tenants WHERE runtime_schema IS NOT NULL ORDER BY runtime_schema LOOP
  PERFORM platform_private.install_booking_activity_exclusive_settings(merchant.runtime_schema);
 END LOOP;
END;
$install$;

-- The earlier zz_booking_primary_selection_policy provisioning hook runs first;
-- this hook then applies the final compatible ordered-list trigger.
CREATE TRIGGER zzz_booking_activity_exclusive_settings AFTER INSERT OR UPDATE OF runtime_schema
 ON platform_private.tenants FOR EACH ROW EXECUTE FUNCTION platform_private.provision_booking_activity_exclusive_settings();
NOTIFY pgrst,'reload schema';

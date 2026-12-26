-- #505: root date-scoped management read must return the actual ordered
-- designation list from the already-authorized merchant, not only its old scalar.
DO $root_edit_read$
DECLARE d text; anchor text;
BEGIN
 d:=pg_get_functiondef('public.platform_root_native_booking_edit_list(text,text,date)'::regprocedure);
 IF strpos(d,'''primaryTechnicianIds''')=0 THEN
  anchor:=$a$   'primaryTechnicianId',(select primary_technician_id from %1$I.booking_settings where id=1),$a$;
  d:=platform_private.booking_roster_replace_once(d,anchor,anchor||$p$
   'primaryTechnicianIds',coalesce((select to_jsonb(primary_technician_ids) from %1$I.booking_settings where id=1),'[]'::jsonb),$p$);
  EXECUTE d;
 END IF;
END;
$root_edit_read$;

-- Existing management edit transactions already lock the actual roster plan
-- and persist its participant reservations. Use the same selected designation
-- for the booking header instead of resetting it to the merchant's first one.
-- Keep the legacy non-civil branch, stored eligibility and all original
-- actor/session, version, audit and notification checks intact.
CREATE FUNCTION platform_private.install_booking_activity_exclusive_admin_edits(p_schema text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE name text; d text; anchor text;
BEGIN
 IF p_schema IS NULL OR p_schema !~ '^business_[0-9a-f]{32}$' OR NOT EXISTS(
  SELECT 1 FROM platform_private.tenants t WHERE t.runtime_schema=p_schema
   AND p_schema=('business_'||replace(t.id::text,'-','')))
 THEN RAISE EXCEPTION 'INVALID_BOOKING_COMPANION'; END IF;
 FOREACH name IN ARRAY ARRAY['admin_update_booking_participant_technicians_request','root_booking_tech_command'] LOOP
  d:=pg_get_functiondef(format('%I.%I(uuid,timestamptz,text,jsonb)',p_schema,name)::regprocedure);
  IF strpos(d,'booking_activity_exclusive_admin_selected')=0 THEN
   anchor:='select case when cfg.require_primary_technician then cfg.primary_technician_id';
   d:=platform_private.booking_roster_replace_once(d,anchor,$actual$
    select case when cfg.require_primary_technician then coalesce(
      platform_private.booking_activity_exclusive_admin_selected(cfg.primary_technician_ids,v_roster.selections),
      cfg.primary_technician_id)$actual$);
   EXECUTE d;
  END IF;
 END LOOP;
END;
$fn$;
REVOKE ALL ON FUNCTION platform_private.install_booking_activity_exclusive_admin_edits(text)
 FROM PUBLIC,anon,authenticated,service_role;
DO $install$
DECLARE s text;
BEGIN
 FOR s IN SELECT runtime_schema FROM platform_private.tenants WHERE runtime_schema IS NOT NULL ORDER BY runtime_schema LOOP
  PERFORM platform_private.install_booking_activity_exclusive_admin_edits(s);
 END LOOP;
END;
$install$;
ALTER FUNCTION public.platform_provision_business(uuid) RENAME TO platform_provision_before_exclusive_admin_edits;
REVOKE ALL ON FUNCTION public.platform_provision_before_exclusive_admin_edits(uuid)
 FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.platform_provision_business(p_tenant_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE s text;
BEGIN
 PERFORM public.platform_provision_before_exclusive_admin_edits(p_tenant_id);
 SELECT runtime_schema INTO STRICT s FROM platform_private.tenants WHERE id=p_tenant_id;
 PERFORM platform_private.install_booking_activity_exclusive_admin_edits(s);
END;
$fn$;
REVOKE ALL ON FUNCTION public.platform_provision_business(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_provision_business(uuid) TO service_role;
NOTIFY pgrst,'reload schema';

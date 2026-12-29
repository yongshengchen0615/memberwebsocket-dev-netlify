-- #505: manual review shares the existing any-designated-participant
-- validation. Select the actual configured participant instead of requiring
-- the first ordered setting. The dedicated member first-person validator
-- was separately cloned before this migration and is intentionally untouched.
CREATE FUNCTION platform_private.install_booking_activity_exclusive_admin_review(p_schema text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE d text; anchor text;
BEGIN
 IF p_schema IS NULL OR p_schema !~ '^business_[0-9a-f]{32}$' OR NOT EXISTS(
  SELECT 1 FROM platform_private.tenants t WHERE t.runtime_schema=p_schema
   AND p_schema=('business_'||replace(t.id::text,'-','')))
 THEN RAISE EXCEPTION 'INVALID_BOOKING_COMPANION'; END IF;
 d:=pg_get_functiondef(format('%I.validate_group_booking_technicians(jsonb)',p_schema)::regprocedure);
 IF strpos(d,'booking_activity_exclusive_admin_selected')=0 THEN
  anchor:='if not found then raise exception ''BOOKING_SETTINGS_MISSING''; end if;';
  d:=platform_private.booking_roster_replace_once(d,anchor,anchor||$actual$
  if cardinality(v_settings.primary_technician_ids)>1 then
    v_settings.primary_technician_id:=coalesce(
      platform_private.booking_activity_exclusive_admin_selected(v_settings.primary_technician_ids,p_participants),
      v_settings.primary_technician_id);
  end if;$actual$);
  EXECUTE d;
 END IF;
 -- Both root and ordinary admin wrappers already share this private core.
 -- A flat legacy payload has no actor-selected technician. Preserve the
 -- exact single-designation/optional fallback, but do not guess for a
 -- required multi-designation receipt.
 d:=pg_get_functiondef(format('%I.private_register_accessible_receipt_with_benefits_request(text,timestamptz,text,uuid,date,time,jsonb,jsonb,text)',p_schema)::regprocedure);
 IF strpos(d,'exclusive_review_explicit_selection')=0 THEN
  anchor:='if (p_items->0) ? ''serviceId'' then';
  d:=platform_private.booking_roster_replace_once(d,anchor,anchor||$actual$
      -- exclusive_review_explicit_selection
      if settings.require_primary_technician and cardinality(settings.primary_technician_ids)>1 then
        raise exception 'BOOKING_PRIMARY_TECHNICIAN_REQUIRED';
      end if;$actual$);
  EXECUTE d;
 END IF;
END;
$fn$;
REVOKE ALL ON FUNCTION platform_private.install_booking_activity_exclusive_admin_review(text)
 FROM PUBLIC,anon,authenticated,service_role;
DO $install$
DECLARE s text;
BEGIN
 FOR s IN SELECT runtime_schema FROM platform_private.tenants WHERE runtime_schema IS NOT NULL ORDER BY runtime_schema LOOP
  PERFORM platform_private.install_booking_activity_exclusive_admin_review(s);
 END LOOP;
END;
$install$;
ALTER FUNCTION public.platform_provision_business(uuid) RENAME TO platform_provision_before_exclusive_admin_review;
REVOKE ALL ON FUNCTION public.platform_provision_before_exclusive_admin_review(uuid)
 FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.platform_provision_business(p_tenant_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE s text;
BEGIN
 PERFORM public.platform_provision_before_exclusive_admin_review(p_tenant_id);
 SELECT runtime_schema INTO STRICT s FROM platform_private.tenants WHERE id=p_tenant_id;
 PERFORM platform_private.install_booking_activity_exclusive_admin_review(s);
END;
$fn$;
REVOKE ALL ON FUNCTION public.platform_provision_business(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_provision_business(uuid) TO service_role;
NOTIFY pgrst,'reload schema';

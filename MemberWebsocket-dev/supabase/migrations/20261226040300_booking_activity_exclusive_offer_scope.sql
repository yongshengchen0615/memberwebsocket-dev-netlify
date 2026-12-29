-- #505 booking-linked offer scope uses the first/owner's actual configured
-- designation when available. A companion’s additional designation must not
-- expand the owner’s ticket. Keep existing scalar fallback, standalone/receipt
-- exception, item prices, service groups, amount limits and ticket issuance.
CREATE FUNCTION platform_private.install_booking_activity_exclusive_offer_scope(p_schema text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE d text;
BEGIN
 IF p_schema IS NULL OR (p_schema IS DISTINCT FROM 'public' AND NOT EXISTS(
   SELECT 1 FROM platform_private.tenants t WHERE t.runtime_schema=p_schema
    AND p_schema=('business_'||replace(t.id::text,'-',''))))
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_BUSINESS_SCHEMA'; END IF;
 d:=pg_get_functiondef(format('%I.booking_benefit_primary(uuid)',p_schema)::regprocedure);
 IF strpos(d,'cfg.primary_technician_ids')=0 THEN
  d:=platform_private.booking_roster_replace_once(d,'select cfg.primary_technician_id',
    format($scope$select coalesce(
      (select p.technician_id from %1$I.booking_participants p
       where p.booking_id=b.id and p.position=1
        and p.technician_id=any(cfg.primary_technician_ids)),
      case when not exists(select 1 from %1$I.booking_participants p where p.booking_id=b.id)
        and b.technician_id=any(cfg.primary_technician_ids) then b.technician_id end,
      cfg.primary_technician_id)$scope$,p_schema));
  EXECUTE d;
 END IF;
END;
$fn$;
REVOKE ALL ON FUNCTION platform_private.install_booking_activity_exclusive_offer_scope(text)
 FROM PUBLIC,anon,authenticated,service_role;

DO $install$
DECLARE s text;
BEGIN
 PERFORM platform_private.install_booking_activity_exclusive_offer_scope('public');
 FOR s IN SELECT runtime_schema FROM platform_private.tenants WHERE runtime_schema IS NOT NULL ORDER BY runtime_schema LOOP
  PERFORM platform_private.install_booking_activity_exclusive_offer_scope(s);
 END LOOP;
END;
$install$;

-- The older provisioning wrapper installs the original offer helper after
-- creating a tenant. Apply the narrow patch afterwards, avoiding a re-run or
-- wholesale replacement of its other ticket/activity/reconciliation functions.
ALTER FUNCTION public.platform_provision_business(uuid) RENAME TO platform_provision_before_activity_exclusive_offer_scope;
REVOKE ALL ON FUNCTION public.platform_provision_before_activity_exclusive_offer_scope(uuid)
 FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.platform_provision_business(p_tenant_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE s text;
BEGIN
 PERFORM public.platform_provision_before_activity_exclusive_offer_scope(p_tenant_id);
 SELECT runtime_schema INTO STRICT s FROM platform_private.tenants WHERE id=p_tenant_id;
 PERFORM platform_private.install_booking_activity_exclusive_offer_scope(s);
END;
$fn$;
REVOKE ALL ON FUNCTION public.platform_provision_business(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_provision_business(uuid) TO service_role;
NOTIFY pgrst,'reload schema';

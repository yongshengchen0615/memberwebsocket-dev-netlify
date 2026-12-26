-- #448, item 12. Apply only to offers tied to a booking. An unrestricted
-- standalone redemption has no booking ID. No ledger or issued ticket is edited.
CREATE FUNCTION platform_private.install_booking_owner_offer_scope(p_schema text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $install$
BEGIN
  IF p_schema IS NULL OR (p_schema <> 'public' AND NOT EXISTS (
    SELECT 1 FROM platform_private.tenants t
    WHERE t.runtime_schema=p_schema AND p_schema=('business_'||replace(t.id::text,'-',''))
  )) THEN RAISE EXCEPTION 'PLATFORM_INVALID_BUSINESS_SCHEMA'; END IF;

  -- Keep the existing signatures and grants. Do not fall back to a companion
  -- or a roster default if position one has no confirmed technician.
  EXECUTE format($ddl$
    CREATE OR REPLACE FUNCTION %1$I.booking_benefit_primary(p_booking_id uuid)
    RETURNS uuid LANGUAGE sql STABLE SET search_path='' AS $body$
      SELECT CASE WHEN assigned.id IS NULL THEN b.technician_id ELSE assigned.technician_id END
      FROM %1$I.bookings b
      JOIN %1$I.booking_settings cfg ON cfg.id=1
      LEFT JOIN %1$I.booking_participants assigned ON assigned.booking_id=b.id AND assigned.position=1
      WHERE b.id=p_booking_id AND (
        (assigned.id IS NOT NULL AND assigned.technician_id=ANY(cfg.primary_technician_ids))
        OR (assigned.id IS NULL AND b.technician_id=ANY(cfg.primary_technician_ids)
          AND NOT EXISTS (SELECT 1 FROM %1$I.booking_participants p WHERE p.booking_id=b.id))
      );
    $body$;

    CREATE OR REPLACE FUNCTION %1$I.booking_benefit_items(p_booking_id uuid)
    RETURNS TABLE(service_id uuid,unit_price_amount integer,quantity integer)
    LANGUAGE sql STABLE SET search_path='' AS $body$
      WITH scope AS MATERIALIZED (SELECT %1$I.booking_benefit_primary(p_booking_id) AS tech)
      SELECT i.service_id,i.unit_price_amount,i.quantity::integer
      FROM scope JOIN %1$I.booking_participants p ON p.booking_id=p_booking_id
        AND p.position=1 AND p.technician_id=scope.tech
      JOIN %1$I.booking_participant_items i ON i.participant_id=p.id
      WHERE i.service_id<>'00000000-0000-4000-8000-000000000010'::uuid
      UNION ALL
      SELECT i.service_id,i.unit_price_amount,i.quantity::integer
      FROM scope JOIN %1$I.booking_items i ON i.booking_id=p_booking_id
      WHERE scope.tech IS NOT NULL
        AND i.service_id<>'00000000-0000-4000-8000-000000000010'::uuid
        AND NOT EXISTS(SELECT 1 FROM %1$I.booking_participants p WHERE p.booking_id=p_booking_id);
    $body$;

    CREATE OR REPLACE FUNCTION %1$I.booking_benefit_in_scope(p_booking_id uuid)
    RETURNS boolean LANGUAGE sql STABLE SET search_path='' AS $body$
      SELECT p_booking_id IS NULL OR EXISTS (
        SELECT 1 FROM %1$I.booking_benefit_items(p_booking_id)
      );
    $body$;
  $ddl$,p_schema);
END;
$install$;
REVOKE ALL ON FUNCTION platform_private.install_booking_owner_offer_scope(text)
  FROM PUBLIC,anon,authenticated,service_role;

DO $apply$
DECLARE s text;
BEGIN
  PERFORM platform_private.install_booking_owner_offer_scope('public');
  FOR s IN SELECT runtime_schema FROM platform_private.tenants WHERE runtime_schema IS NOT NULL ORDER BY runtime_schema LOOP
    PERFORM platform_private.install_booking_owner_offer_scope(s);
  END LOOP;
END;
$apply$;

-- The older provisioning chain installs the compatibility helpers first.
ALTER FUNCTION public.platform_provision_business(uuid) RENAME TO platform_provision_before_owner_offer_scope;
REVOKE ALL ON FUNCTION public.platform_provision_before_owner_offer_scope(uuid)
  FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.platform_provision_business(p_tenant_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $provision$
DECLARE s text;
BEGIN
  PERFORM public.platform_provision_before_owner_offer_scope(p_tenant_id);
  SELECT runtime_schema INTO STRICT s FROM platform_private.tenants WHERE id=p_tenant_id;
  PERFORM platform_private.install_booking_owner_offer_scope(s);
END;
$provision$;
REVOKE ALL ON FUNCTION public.platform_provision_business(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_provision_business(uuid) TO service_role;
NOTIFY pgrst,'reload schema';

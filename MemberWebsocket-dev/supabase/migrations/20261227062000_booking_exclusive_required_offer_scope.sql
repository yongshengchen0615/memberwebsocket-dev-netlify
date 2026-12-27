-- #448: booking-linked offers require the owner's actual service technician to
-- be one of this merchant's configured, available activity-exclusive technicians.
-- Do not alter ordinary booking, base service-time rewards, standalone claims or
-- redemption, ticket amounts/limits, existing ledgers or correction snapshots.
CREATE FUNCTION platform_private.install_booking_exclusive_required_offer_scope(p_schema text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
BEGIN
 IF p_schema IS NULL OR (p_schema IS DISTINCT FROM 'public' AND NOT EXISTS(
   SELECT 1 FROM platform_private.tenants t WHERE t.runtime_schema=p_schema
    AND p_schema=('business_'||replace(t.id::text,'-',''))))
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_BUSINESS_SCHEMA'; END IF;
 EXECUTE format($ddl$
  CREATE OR REPLACE FUNCTION %1$I.booking_benefit_primary(p_booking_id uuid)
  RETURNS uuid LANGUAGE sql STABLE SET search_path='' AS $body$
   SELECT technician.id
   FROM %1$I.bookings b
   CROSS JOIN %1$I.booking_settings cfg
   JOIN %1$I.booking_technicians technician ON technician.id=CASE
     WHEN EXISTS(SELECT 1 FROM %1$I.booking_participants p WHERE p.booking_id=b.id)
       THEN (SELECT p.technician_id FROM %1$I.booking_participants p
             WHERE p.booking_id=b.id AND p.position=1)
     ELSE b.technician_id END
   WHERE b.id=p_booking_id AND cfg.id=1
     AND technician.id=ANY(cfg.primary_technician_ids)
     AND technician.is_active AND (to_jsonb(technician)->>'removed_at') IS NULL;
  $body$;

  CREATE OR REPLACE FUNCTION %1$I.booking_benefit_items(p_booking_id uuid)
  RETURNS TABLE(service_id uuid,unit_price_amount integer,quantity integer)
  LANGUAGE sql STABLE SET search_path='' AS $body$
   WITH scope AS (SELECT %1$I.booking_benefit_primary(p_booking_id) primary_id),
   assigned AS MATERIALIZED (
     SELECT p.id,p.position,p.technician_id FROM %1$I.booking_participants p
     WHERE p.booking_id=p_booking_id
   )
   SELECT i.service_id,i.unit_price_amount,i.quantity::integer
   FROM scope CROSS JOIN %1$I.booking_items i
   WHERE scope.primary_id IS NOT NULL AND i.booking_id=p_booking_id
     AND NOT EXISTS(SELECT 1 FROM assigned)
     AND i.service_id<>'00000000-0000-4000-8000-000000000010'::uuid
   UNION ALL
   SELECT i.service_id,i.unit_price_amount,i.quantity::integer
   FROM scope CROSS JOIN assigned p
   JOIN %1$I.booking_participant_items i ON i.participant_id=p.id
   WHERE p.position=1 AND p.technician_id=scope.primary_id
     AND i.service_id<>'00000000-0000-4000-8000-000000000010'::uuid;
  $body$;

  CREATE OR REPLACE FUNCTION %1$I.booking_benefit_in_scope(p_booking_id uuid)
  RETURNS boolean LANGUAGE sql STABLE SET search_path='' AS $body$
   -- An explicit no-booking operation keeps its existing standalone scope.
   -- A nonnull missing, foreign or unqualified booking can never qualify.
   SELECT p_booking_id IS NULL OR EXISTS(SELECT 1 FROM %1$I.booking_benefit_items(p_booking_id));
  $body$;
 $ddl$,p_schema);
END;
$fn$;
REVOKE ALL ON FUNCTION platform_private.install_booking_exclusive_required_offer_scope(text)
 FROM PUBLIC,anon,authenticated,service_role;

DO $install$
DECLARE s text;
BEGIN
 PERFORM platform_private.install_booking_exclusive_required_offer_scope('public');
 FOR s IN SELECT runtime_schema FROM platform_private.tenants
  WHERE runtime_schema IS NOT NULL ORDER BY runtime_schema LOOP
  PERFORM platform_private.install_booking_exclusive_required_offer_scope(s);
 END LOOP;
END;
$install$;

-- The previous provisioner installs the earlier scope. Apply this current
-- policy afterwards for new merchants; do not rewrite already posted rows.
ALTER FUNCTION public.platform_provision_business(uuid)
 RENAME TO platform_provision_before_exclusive_required_offers;
REVOKE ALL ON FUNCTION public.platform_provision_before_exclusive_required_offers(uuid)
 FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.platform_provision_business(p_tenant_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE s text;
BEGIN
 PERFORM public.platform_provision_before_exclusive_required_offers(p_tenant_id);
 SELECT runtime_schema INTO STRICT s FROM platform_private.tenants WHERE id=p_tenant_id;
 PERFORM platform_private.install_booking_exclusive_required_offer_scope(s);
END;
$fn$;
REVOKE ALL ON FUNCTION public.platform_provision_business(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_provision_business(uuid) TO service_role;
NOTIFY pgrst,'reload schema';

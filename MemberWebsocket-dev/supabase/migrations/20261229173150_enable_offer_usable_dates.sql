-- #449. Activate only the two original offer editors after their guards.
-- Rollback: set this function to SELECT false and offerDateWritesEnabled to
-- false in Edge. Keep the columns, service-day, Taipei-day and read guards
-- in place so a rollback cannot broaden an existing offer.
CREATE OR REPLACE FUNCTION platform_private.offer_usable_dates_enabled()
RETURNS boolean LANGUAGE sql STABLE SET search_path='' AS $$SELECT true$$;
REVOKE ALL ON FUNCTION platform_private.offer_usable_dates_enabled() FROM PUBLIC,anon,authenticated,service_role;

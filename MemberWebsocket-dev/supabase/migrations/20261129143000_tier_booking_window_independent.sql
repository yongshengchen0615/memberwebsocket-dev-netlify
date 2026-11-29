-- AC-011: The merchant minimum lead time and tier maximum are independent settings.
-- The actual booking dates remain protected by enforce_booking_advance_window.
-- No existing bookings, point ledger entries, tickets or member records change.
DO $retire_tier_window_guards$
DECLARE scope_name text;
BEGIN
  FOR scope_name IN SELECT nspname FROM pg_namespace
    WHERE nspname='public' OR nspname LIKE 'business_%' ORDER BY 1 LOOP
    IF to_regclass(format('%I.membership_tier_settings',scope_name)) IS NOT NULL THEN
      EXECUTE format('DROP TRIGGER IF EXISTS tier_window_tier_guard ON %I.membership_tier_settings',scope_name);
    END IF;
    IF to_regclass(format('%I.booking_settings',scope_name)) IS NOT NULL THEN
      EXECUTE format('DROP TRIGGER IF EXISTS tier_window_booking_guard ON %I.booking_settings',scope_name);
    END IF;
    -- No CASCADE: unexpected dependencies should block the migration for review.
    EXECUTE format('DROP FUNCTION IF EXISTS %I.guard_tier_booking_window()',scope_name);
  END LOOP;
END $retire_tier_window_guards$;

-- Future merchant templates must not recreate the retired triggers/function.
DO $update_window_blueprint$
DECLARE snapshot_value jsonb;
BEGIN
  SELECT snapshot INTO STRICT snapshot_value
  FROM platform_private.business_templates
  WHERE version='business-v1-20261019' FOR UPDATE;
  snapshot_value:=jsonb_set(snapshot_value,'{triggers}',coalesce((
    SELECT jsonb_agg(item ORDER BY ord)
    FROM jsonb_array_elements(snapshot_value->'triggers') WITH ORDINALITY AS entries(item,ord)
    WHERE item->>'name' NOT IN ('tier_window_tier_guard','tier_window_booking_guard')
  ),'[]'::jsonb));
  snapshot_value:=jsonb_set(snapshot_value,'{functions}',coalesce((
    SELECT jsonb_agg(item ORDER BY ord)
    FROM jsonb_array_elements(snapshot_value->'functions') WITH ORDINALITY AS entries(item,ord)
    WHERE item->>'name'<>'guard_tier_booking_window'
  ),'[]'::jsonb));
  UPDATE platform_private.business_templates SET snapshot=snapshot_value
  WHERE version='business-v1-20261019';
END $update_window_blueprint$;
NOTIFY pgrst,'reload schema';

-- #505 shared existing booked-only vacation rejection boundary: exclude
-- every designated activity-exclusive technician instead of only the first.
-- The existing callers still authorize the merchant and booking, validate
-- the chosen names, and write the rejection/audit/notification atomically.
DO $exclusive_vacation$
DECLARE d text;
BEGIN
 d:=pg_get_functiondef('platform_private.frontdesk_booked_vacation_candidates(text,uuid)'::regprocedure);
 d:=platform_private.booking_roster_replace_once(d,
 $old$where bs.id=1 and bt.id is distinct from bs.primary_technician_id$old$,
 $new$where bs.id=1 and not(bt.id=any(coalesce(bs.primary_technician_ids,'{}'::uuid[])))$new$);
 EXECUTE d;
END;
$exclusive_vacation$;
NOTIFY pgrst,'reload schema';

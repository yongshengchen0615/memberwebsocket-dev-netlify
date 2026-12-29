-- #505: a root draft is not yet a physical roster write, so the live
-- technician guard is insufficient until activation. Preserve native root
-- authorization, setup/version checks, locking, audit and activation semantics.
DO $guard$
DECLARE target regprocedure; d text; anchor constant text:='SELECT primary_technician_id=$1 FROM %I.booking_settings WHERE id=1 FOR SHARE';
BEGIN
 FOREACH target IN ARRAY ARRAY[
  'platform_private.save_root_closed_technician_roster(platform_private.tenants,text,timestamptz,uuid,timestamptz,jsonb)'::regprocedure,
  'platform_private.activate_root_technician_roster_drafts()'::regprocedure
 ] LOOP
  d:=pg_get_functiondef(target);
  d:=platform_private.booking_roster_replace_once(d,anchor,
   'SELECT $1=ANY(primary_technician_ids) FROM %I.booking_settings WHERE id=1 FOR SHARE');
  EXECUTE d;
 END LOOP;
END;
$guard$;
NOTIFY pgrst,'reload schema';

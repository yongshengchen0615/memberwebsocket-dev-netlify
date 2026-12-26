-- #505: ordinary and shared frontdesk editing retain the historical manual
-- policy (any explicitly selected activity-exclusive participant qualifies).
-- Use that exact selected technician for the civil-clock grid and persisted
-- header; never choose another configured technician by list order.
-- The 20261215155500 migration retained the core as an authorization wrapper;
-- the actual shared implementation is the scoped function below.
DO $frontdesk_exclusive$
DECLARE d text;
BEGIN
 d:=pg_get_functiondef('platform_private.frontdesk_booking_edit_scoped(uuid,text,text,timestamptz,text,jsonb,boolean,boolean)'::regprocedure);
 d:=platform_private.booking_roster_replace_once(d,
 $old$'primaryRequired',cfg.require_primary_technician,'primaryTechnicianId',cfg.primary_technician_id,'participants',$old$,
 $new$'primaryRequired',cfg.require_primary_technician,'primaryTechnicianId',cfg.primary_technician_id,
   'primaryTechnicianIds',cfg.primary_technician_ids,'participants',$new$);
 d:=platform_private.booking_roster_replace_once(d,
 $old$select jsonb_agg(x order by (x->>'position')::int) into edit_rows from jsonb_array_elements(edit_rows) x;$old$,
 $new$select jsonb_agg(x order by (x->>'position')::int) into edit_rows from jsonb_array_elements(edit_rows) x;
 -- The established same-shop planner and locks independently enforce service
 -- eligibility, gender, operating schedule, current reservations and holds.
 -- An absent designation is not replaced by an arbitrary selected outsider.
 if cfg.require_primary_technician and cardinality(cfg.primary_technician_ids)>1 then
  cfg.primary_technician_id:=coalesce(platform_private.booking_activity_exclusive_admin_selected(cfg.primary_technician_ids,edit_rows),cfg.primary_technician_id);
 end if;$new$);
 EXECUTE d;
END;
$frontdesk_exclusive$;
NOTIFY pgrst,'reload schema';

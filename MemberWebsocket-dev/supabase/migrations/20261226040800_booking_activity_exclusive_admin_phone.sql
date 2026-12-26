-- #505: manual nonmember booking still permits any participant to select
-- an activity-exclusive technician. Choose the actual first designated
-- participant in submitted order, not the first merchant configuration.
-- The dedicated member-self-booking planners keep their own first-person
-- and Member360 restrictions unchanged.
CREATE FUNCTION platform_private.booking_activity_exclusive_admin_selected(p_ids uuid[],p_people jsonb)
RETURNS uuid LANGUAGE sql IMMUTABLE SET search_path='' AS $fn$
 SELECT x.id
 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_people)='array' THEN p_people ELSE '[]'::jsonb END)
  WITH ORDINALITY AS p(person,position)
 CROSS JOIN LATERAL unnest(coalesce(p_ids,'{}'::uuid[])) x(id)
 WHERE p.person->>'technicianId'=x.id::text ORDER BY p.position LIMIT 1
$fn$;
REVOKE ALL ON FUNCTION platform_private.booking_activity_exclusive_admin_selected(uuid[],jsonb)
 FROM PUBLIC,anon,authenticated,service_role;

DO $admin_phone$
DECLARE d text; anchor text;
BEGIN
 -- The existing planner already owns service eligibility, gender,
 -- civil-date/overnight grids, actual occupied intervals and phone holds.
 -- Preserve all of that logic; substitute the actual named designation.
 d:=pg_get_functiondef('platform_private.booking_roster_candidate_plan(uuid,timestamp,jsonb,uuid,integer,uuid[],boolean,integer)'::regprocedure);
 anchor:='select slot_interval_minutes,require_primary_technician,primary_technician_id';
 d:=platform_private.booking_roster_replace_once(d,anchor,
  'select slot_interval_minutes,require_primary_technician,coalesce(platform_private.booking_activity_exclusive_admin_selected(primary_technician_ids,$3),primary_technician_id) as primary_technician_id');
 EXECUTE d;

 d:=pg_get_functiondef('platform_private.admin_register_roster_booking(uuid,text,text,date,time,text,text,text,jsonb,text)'::regprocedure);
 anchor:='if party>least(cfg.max_party_size,10) then raise exception ''INVALID_PARTY_SIZE'';end if;';
 d:=platform_private.booking_roster_replace_once(d,anchor,anchor||$actual$
 if cfg.require_primary_technician and cardinality(cfg.primary_technician_ids)>1 then
  cfg.primary_technician_id:=platform_private.booking_activity_exclusive_admin_selected(cfg.primary_technician_ids,selections);
 end if;$actual$);
 EXECUTE d;
END;
$admin_phone$;
REVOKE ALL ON FUNCTION platform_private.booking_roster_candidate_plan(uuid,timestamp,jsonb,uuid,integer,uuid[],boolean,integer)
 FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION platform_private.admin_register_roster_booking(uuid,text,text,date,time,text,text,text,jsonb,text)
 FROM PUBLIC,anon,authenticated,service_role;
NOTIFY pgrst,'reload schema';

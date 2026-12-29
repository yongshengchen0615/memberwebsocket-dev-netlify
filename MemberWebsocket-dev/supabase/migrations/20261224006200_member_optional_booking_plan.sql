-- Only member-specific optional transactions call these private variants.
-- Clone the current planner/lock source and alter the single trusted policy
-- input, preserving all current slot, occupancy, gap and phone guards. The
-- unchanged management and mandatory-member signatures remain authoritative.
DO $policy$
DECLARE d text;
BEGIN
 d:=pg_get_functiondef('platform_private.booking_roster_candidate_plan(uuid,timestamp,jsonb,uuid,integer,uuid[],boolean,integer)'::regprocedure);
 d:=platform_private.booking_roster_replace_once(d,'FUNCTION platform_private.booking_roster_candidate_plan(',
  'FUNCTION platform_private.booking_roster_optional_member_candidate_plan(p_member_id uuid, ');
 d:=platform_private.booking_roster_replace_once(d,'declare s text; result uuid[];', 'declare s text; result uuid[]; allowed uuid[];');
 d:=platform_private.booking_roster_replace_once(d,' execute format($sql$',
  E' select p.allowed_ids into strict allowed from platform_private.member_optional_calendar_scope(p_tenant_id,p_member_id) p;\n execute format($sql$');
 d:=platform_private.booking_roster_replace_once(d,'select slot_interval_minutes,require_primary_technician,primary_technician_id',
  'select slot_interval_minutes,false as require_primary_technician,primary_technician_id');
 d:=platform_private.booking_roster_replace_once(d,'where t.is_active and ($6 is null or t.id=any($6))',
  'where t.is_active and ($6 is null or t.id=any($6)) and ($9::uuid[] is null or t.id=any($9)) and not platform_private.member_booking_technician_suspended($1,t.id)');
 d:=platform_private.booking_roster_replace_once(d,'p_locked_technicians,p_snapshot_durations,p_store_minutes;',
  'p_locked_technicians,p_snapshot_durations,p_store_minutes,allowed;');
 EXECUTE d;

 d:=pg_get_functiondef('platform_private.booking_roster_lock_plan(uuid,timestamp,jsonb,uuid,boolean,integer)'::regprocedure);
 d:=platform_private.booking_roster_replace_once(d,'FUNCTION platform_private.booking_roster_lock_plan(',
  'FUNCTION platform_private.booking_roster_optional_member_lock_plan(p_member_id uuid, ');
 d:=platform_private.booking_roster_replace_once(d,'declare s text; staff_id uuid; slot_buffer integer; plan uuid[]; staff_ids uuid[];',
  'declare s text; staff_id uuid; slot_buffer integer; plan uuid[]; staff_ids uuid[]; optional_member boolean;');
 d:=platform_private.booking_roster_replace_once(d,' -- Freeze shared settings first.',
  $new$ -- Keep the preference stable for planning and persistence. Always lock
 -- the verified member before the shared settings and availability locks.
 execute format('select booking_require_primary_technician is false from %I.members where id=$1 and status=''active'' and membership_status=''active'' for share',s)
  into optional_member using p_member_id;
 if optional_member is distinct from true then raise exception 'MEMBER_PRIMARY_POLICY_CHANGED'; end if;
 -- Freeze shared settings first.$new$);
 d:=platform_private.booking_roster_replace_once(d,'plan:=platform_private.booking_roster_candidate_plan(p_tenant_id,',
   'plan:=platform_private.booking_roster_optional_member_candidate_plan(p_member_id,p_tenant_id,');
 EXECUTE d;
END $policy$;
REVOKE ALL ON FUNCTION platform_private.booking_roster_optional_member_candidate_plan(uuid,uuid,timestamp,jsonb,uuid,integer,uuid[],boolean,integer),
 platform_private.booking_roster_optional_member_lock_plan(uuid,uuid,timestamp,jsonb,uuid,boolean,integer) FROM PUBLIC,anon,authenticated,service_role;

-- #505: member-specific multi-exclusive slot and transaction plan. Reuse the
-- deployed planner and canonical phone/date/technician locks. The selected
-- first technician, not a merchant-wide scalar, supplies this booking clock.
CREATE FUNCTION platform_private.member_exclusive_plan_scope(p_tenant_id uuid,p_member_id uuid)
RETURNS TABLE(allowed_ids uuid[],exclusive_ids uuid[])
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $fn$
DECLARE s text; member_found uuid; member_override boolean; required boolean;
BEGIN
 SELECT t.runtime_schema INTO s FROM platform_private.tenants t
 JOIN platform_private.admin_qualifications q ON q.applicant_line_user_id=t.owner_line_user_id AND q.status='approved'
 WHERE t.id=p_tenant_id AND t.status='active' AND coalesce(t.expires_at,'infinity')>statement_timestamp()
   AND t.features->>'booking'='true';
 IF s IS NULL OR s IS DISTINCT FROM ('business_'||replace(p_tenant_id::text,'-','')) THEN
  RAISE EXCEPTION 'MEMBER_PRIMARY_POLICY_CHANGED'; END IF;
 EXECUTE format('select m.id,m.booking_require_primary_technician,m.booking_allowed_technician_ids from %I.members m
   where m.id=$1 and m.status=''active'' and m.membership_status=''active''',s)
  INTO member_found,member_override,allowed_ids USING p_member_id;
 IF member_found IS DISTINCT FROM p_member_id OR member_found IS NULL OR member_override IS FALSE THEN
  RAISE EXCEPTION 'MEMBER_PRIMARY_POLICY_CHANGED'; END IF;
 EXECUTE format('select c.require_primary_technician,c.primary_technician_ids from %I.booking_settings c where c.id=1',s)
  INTO required,exclusive_ids;
 IF required IS DISTINCT FROM true OR coalesce(cardinality(exclusive_ids),0)<2 THEN
  RAISE EXCEPTION 'MEMBER_PRIMARY_POLICY_CHANGED'; END IF;
 RETURN NEXT;
END;
$fn$;
REVOKE ALL ON FUNCTION platform_private.member_exclusive_plan_scope(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;

DO $policy$
DECLARE d text;
BEGIN
 -- Clone only the current planner's verified inputs, not its booking logic.
 -- A strict one-time replacement guards against upstream definition drift.
 d:=pg_get_functiondef('platform_private.booking_roster_candidate_plan(uuid,timestamp,jsonb,uuid,integer,uuid[],boolean,integer)'::regprocedure);
 d:=platform_private.booking_roster_replace_once(d,'FUNCTION platform_private.booking_roster_candidate_plan(',
  'FUNCTION platform_private.booking_roster_exclusive_member_candidate_plan(p_member_id uuid, ');
 d:=platform_private.booking_roster_replace_once(d,'declare s text; result uuid[];',
  'declare s text; result uuid[]; allowed uuid[]; configured uuid[]; first_tech uuid;');
 d:=platform_private.booking_roster_replace_once(d,' execute format($sql$',
  $verified$ SELECT x.allowed_ids,x.exclusive_ids INTO STRICT allowed,configured
  FROM platform_private.member_exclusive_plan_scope(p_tenant_id,p_member_id) x;
 first_tech:=nullif(p_participants->0->>'technicianId','')::uuid;
 IF (first_tech=ANY(configured)) IS NOT TRUE OR (allowed IS NOT NULL AND (first_tech=ANY(allowed)) IS NOT TRUE) THEN
  RETURN NULL;
 END IF;
 execute format($sql$$verified$);
 d:=platform_private.booking_roster_replace_once(d,'select slot_interval_minutes,require_primary_technician,primary_technician_id',
  'select slot_interval_minutes,true as require_primary_technician,$10::uuid as primary_technician_id');
 d:=platform_private.booking_roster_replace_once(d,'where t.is_active and ($6 is null or t.id=any($6))',
  'where t.is_active and ($6 is null or t.id=any($6)) and ($9::uuid[] is null or t.id=any($9)) and not platform_private.member_booking_technician_suspended($1,t.id) and (to_jsonb(t)->>''removed_at'') is null');
 d:=platform_private.booking_roster_replace_once(d,'p_locked_technicians,p_snapshot_durations,p_store_minutes;',
  'p_locked_technicians,p_snapshot_durations,p_store_minutes,allowed,first_tech;');
 EXECUTE d;

 -- Preserve the shared member-before-settings order from the optional path,
 -- then use the existing deterministic date and technician advisory locks.
 d:=pg_get_functiondef('platform_private.booking_roster_lock_plan(uuid,timestamp,jsonb,uuid,boolean,integer)'::regprocedure);
 d:=platform_private.booking_roster_replace_once(d,'FUNCTION platform_private.booking_roster_lock_plan(',
  'FUNCTION platform_private.booking_roster_exclusive_member_lock_plan(p_member_id uuid, ');
 d:=platform_private.booking_roster_replace_once(d,'declare s text; staff_id uuid; slot_buffer integer; plan uuid[]; staff_ids uuid[];',
  'declare s text; staff_id uuid; slot_buffer integer; plan uuid[]; staff_ids uuid[]; required_member boolean;');
 d:=platform_private.booking_roster_replace_once(d,' -- Freeze shared settings first.',
  $verified$ -- Freeze the verified membership preference before the shared
 -- settings, and recompute the exact list and selected worker under locks.
 execute format('select booking_require_primary_technician is distinct from false from %I.members where id=$1 and status=''active'' and membership_status=''active'' for share',s)
  into required_member using p_member_id;
 if required_member is distinct from true then raise exception 'MEMBER_PRIMARY_POLICY_CHANGED'; end if;
 -- Freeze shared settings first.$verified$);
 d:=platform_private.booking_roster_replace_once(d,'plan:=platform_private.booking_roster_candidate_plan(p_tenant_id,',
  'plan:=platform_private.booking_roster_exclusive_member_candidate_plan(p_member_id,p_tenant_id,');
 EXECUTE d;
END $policy$;
REVOKE ALL ON FUNCTION platform_private.booking_roster_exclusive_member_candidate_plan(uuid,uuid,timestamp,jsonb,uuid,integer,uuid[],boolean,integer),
 platform_private.booking_roster_exclusive_member_lock_plan(uuid,uuid,timestamp,jsonb,uuid,boolean,integer)
 FROM PUBLIC,anon,authenticated,service_role;

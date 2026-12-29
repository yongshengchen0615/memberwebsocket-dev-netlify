-- #505 The booking overview has an explicit scope independent of the existing
-- scalar primary calendar and the full roster in the technician workspace.
-- Only the service adapter supplies the authenticated tenant.
CREATE FUNCTION public.platform_admin_booking_activity_exclusive_leave_calendar(
 p_tenant_id uuid,p_start_date date,p_end_date date
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $fn$
DECLARE s text; result jsonb;
BEGIN
 IF p_start_date IS NULL OR p_end_date IS NULL OR NOT isfinite(p_start_date) OR NOT isfinite(p_end_date)
    OR p_end_date<p_start_date OR p_end_date-p_start_date>365
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;

 SELECT t.runtime_schema INTO s
 FROM platform_private.tenants t
 JOIN platform_private.admin_qualifications q ON q.applicant_line_user_id=t.owner_line_user_id AND q.status='approved'
 WHERE t.id=p_tenant_id AND t.status='active' AND (t.expires_at IS NULL OR t.expires_at>clock_timestamp())
   AND t.features->'booking'='true'::jsonb AND t.features->'technician' IS DISTINCT FROM 'false'::jsonb;
 IF s IS NULL OR s IS DISTINCT FROM ('business_'||replace(p_tenant_id::text,'-','')) THEN
  RETURN '{"scope":"activity-exclusive","technicianIds":[],"technicianLeaves":[]}'::jsonb;
 END IF;

 -- Read IDs and civil leave dates in one snapshot. A technician without a
 -- leave entry remains designated. Personal shifts and reasons stay private.
 EXECUTE format($calendar$
  WITH designated AS MATERIALIZED (
   -- A roster entry can be manually maintained without LINE. As in
   -- 20261205164400, a route change pauses login, not the roster position.
   -- Only an approved current pairing can authorize self-entered leave.
   SELECT k.id,k.name,d.ordinal,a.status='approved' AS approved
   FROM %1$I.booking_settings cfg
   CROSS JOIN LATERAL unnest(cfg.primary_technician_ids) WITH ORDINALITY d(id,ordinal)
   JOIN %1$I.booking_technicians k ON k.id=d.id
   LEFT JOIN platform_private.technician_applications a ON a.tenant_id=$1 AND a.technician_id=k.id
   WHERE cfg.id=1 AND k.is_active AND k.removed_at IS NULL
     AND (a.technician_id IS NULL OR a.status='approved' OR (a.status='suspended' AND a.reapply_allowed))
  ), leaves AS (
   SELECT DISTINCT d.id,d.name,d.ordinal,greatest(v.start_date,$2) AS first_day,least(v.end_date,$3) AS last_day
   FROM designated d JOIN platform_private.technician_vacations v ON v.tenant_id=$1 AND v.technician_id=d.id
   WHERE v.archived_at IS NULL AND v.start_date<=$3 AND v.end_date>=$2
     -- Only explicit admin writes are valid without a current approval.
     -- Legacy rows lack reliable authorship, so apply the technician rule.
     AND (v.source='admin' OR d.approved)
  )
  SELECT jsonb_build_object(
   'scope','activity-exclusive',
   'technicianIds',ARRAY(SELECT id FROM designated ORDER BY ordinal),
   'technicianLeaves',ARRAY(
    SELECT jsonb_build_object('technicianId',id,'displayName',name,'startDate',first_day,'endDate',last_day)
    FROM leaves ORDER BY first_day,ordinal,last_day))
 $calendar$,s) INTO result USING p_tenant_id,p_start_date,p_end_date;
 RETURN result;
END $fn$;
REVOKE ALL ON FUNCTION public.platform_admin_booking_activity_exclusive_leave_calendar(uuid,date,date)
 FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_admin_booking_activity_exclusive_leave_calendar(uuid,date,date)
 TO service_role;

-- Preserve the workbench's session, merchant and booking checks before
-- dispatch. Existing primaryOnly and full-calendar inputs remain unchanged.
DO $native$
DECLARE d text;
BEGIN
 d:=pg_get_functiondef('public.platform_root_native_booking_settings(text,text,text,jsonb)'::regprocedure);
 d:=platform_private.booking_roster_replace_once(d,
 $old$ IF p_action='admin.booking.technician-leave.calendar' THEN$old$,
 $new$ IF p_action='admin.booking.technician-leave.calendar' THEN
  IF p_input ? 'scope' THEN
   IF p_input->>'scope' IS DISTINCT FROM 'activity-exclusive'
      OR p_input->'primaryOnly' IS DISTINCT FROM 'false'::jsonb
   THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
   RETURN public.platform_admin_booking_activity_exclusive_leave_calendar(t.id,
    (p_input->>'startDate')::date,(p_input->>'endDate')::date);
  END IF;$new$);
 EXECUTE d;
END $native$;
NOTIFY pgrst,'reload schema';

-- Give the date filter stable roster IDs without treating on-duty staff as
-- available slots. The original names projection remains compatible.
DO $duty$
DECLARE d text;
BEGIN
 d:=pg_get_functiondef('platform_private.member_working_technician_date_names(uuid,text,date,date)'::regprocedure);
 d:=platform_private.booking_roster_replace_once(d,
  'FUNCTION platform_private.member_working_technician_date_names(',
  'FUNCTION platform_private.member_working_technician_date_staff(');
 d:=platform_private.booking_roster_replace_once(d,
  $old$select d,jsonb_agg(k.name order by k.sort_order,k.name,k.id) names$old$,
  $new$select d,jsonb_agg(k.name order by k.sort_order,k.name,k.id) names,
       jsonb_agg(k.id order by k.sort_order,k.name,k.id) ids$new$);
 d:=platform_private.booking_roster_replace_once(d,
  $old$select coalesce(jsonb_object_agg(d,names),'{}'::jsonb) from by_day$old$,
  $new$select jsonb_build_object('working',coalesce(jsonb_object_agg(d,names),'{}'::jsonb),
       'workingIds',coalesce(jsonb_object_agg(d,ids),'{}'::jsonb)) from by_day$new$);
 EXECUTE d;
 d:=pg_get_functiondef('public.platform_member_booking_date_technicians(uuid,date,date)'::regprocedure);
 d:=platform_private.booking_roster_replace_once(d,
  $old$'selectable','{}'::jsonb,'working','{}'::jsonb);$old$,
  $new$'selectable','{}'::jsonb,'working','{}'::jsonb,'workingIds','{}'::jsonb);$new$);
 d:=platform_private.booking_roster_replace_once(d,
  $old$return jsonb_build_object('leave',leaves,'available',available,'selectable',selectable,
   'working',platform_private.member_working_technician_date_names(p_tenant_id,s,p_start_date,p_end_date));$old$,
  $new$return jsonb_build_object('leave',leaves,'available',available,'selectable',selectable)
   || platform_private.member_working_technician_date_staff(p_tenant_id,s,p_start_date,p_end_date);$new$);
 EXECUTE d;
END;
$duty$;
REVOKE ALL ON FUNCTION platform_private.member_working_technician_date_staff(uuid,text,date,date)
 FROM public,anon,authenticated,service_role;
NOTIFY pgrst,'reload schema';

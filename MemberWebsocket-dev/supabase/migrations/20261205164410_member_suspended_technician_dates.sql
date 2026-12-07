-- Keep management's hours and shared capacity contracts unchanged. In member
-- dates the suspended row cannot supply either a worker or a clock anchor.
do $install_member_dates$
declare d text;
begin
 d:=pg_get_functiondef('platform_private.merchant_bookable_roster_day_staff(uuid,text,date,date,boolean)'::regprocedure);
 d:=platform_private.booking_roster_replace_once(d,'FUNCTION platform_private.merchant_bookable_roster_day_staff(',
   'FUNCTION platform_private.member_bookable_roster_day_staff(');
 d:=platform_private.booking_roster_replace_once(d,'where k.is_active and h.work_start_time<>h.work_end_time',
   'where k.is_active and not platform_private.member_booking_technician_suspended($1,k.id) and h.work_start_time<>h.work_end_time');
 execute d;

 -- For the old shop clock preserve its no-roster policy, except when the
 -- merchant has explicitly required the individually suspended primary.
 d:=pg_get_functiondef('public.platform_member_booking_closed_dates_before_roster_hours(uuid,date,date)'::regprocedure);
 d:=platform_private.booking_roster_replace_once(d,'primary_required boolean;','primary_required boolean; primary_id uuid;');
 d:=platform_private.booking_roster_replace_once(d,'s is null or s !~ ''^business_[a-f0-9]{32}$''',
   's is null or s is distinct from (''business_''||replace(p_tenant_id::text,''-'',''''))');
 d:=platform_private.booking_roster_replace_once(d,
   'select require_primary_technician from %I.booking_settings where id=1'',s) into primary_required;',
   'select require_primary_technician,primary_technician_id from %I.booking_settings where id=1'',s) into primary_required,primary_id;');
 d:=platform_private.booking_roster_replace_once(d,' if primary_required is true then',
   E' if primary_required is true and platform_private.member_booking_technician_suspended(p_tenant_id,primary_id) then
  select jsonb_agg(p_start_date+i order by i) into primary_dates from generate_series(0,p_end_date-p_start_date) i;
 elsif primary_required is true then');
 execute d;

 d:=pg_get_functiondef('public.platform_member_booking_technician_closed_dates(uuid,date,date)'::regprocedure);
 d:=platform_private.booking_roster_replace_once(d,'platform_private.merchant_bookable_roster_day_staff(',
   'platform_private.member_bookable_roster_day_staff(');
 execute d;

 d:=pg_get_functiondef('public.platform_member_booking_date_technicians(uuid,date,date)'::regprocedure);
 d:=platform_private.booking_roster_replace_once(d,'platform_private.merchant_bookable_roster_day_staff(',
   'platform_private.member_bookable_roster_day_staff(');
 d:=platform_private.booking_roster_replace_once(d,'join %1$I.booking_technicians k on k.is_active',
   'join %1$I.booking_technicians k on k.is_active and not platform_private.member_booking_technician_suspended($1,k.id)');
 d:=platform_private.booking_roster_replace_once(d,'s is null or s !~ ''^business_[0-9a-f]{32}$''',
   's is null or s is distinct from (''business_''||replace(p_tenant_id::text,''-'',''''))');
 -- Preserve a narrow caller ACL for the existing projection while delegating
 -- the private lookup and date helper only for its checked tenant schema.
 d:=platform_private.booking_roster_replace_once(d,' STABLE',E' STABLE SECURITY DEFINER');
 execute d;
end
$install_member_dates$;
revoke all on function platform_private.member_bookable_roster_day_staff(uuid,text,date,date,boolean)
 from public,anon,authenticated,service_role;
revoke all on function public.platform_member_booking_date_technicians(uuid,date,date) from public,anon,authenticated;
grant execute on function public.platform_member_booking_date_technicians(uuid,date,date) to service_role;

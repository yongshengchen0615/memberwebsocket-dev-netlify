-- The new projection remains inactive until the coordinated tenant write contract.
create or replace function public.platform_member_booking_date_technicians(
 p_tenant_id uuid,p_start_date date,p_end_date date
) returns jsonb
language plpgsql stable security invoker set search_path='' as $fn$
declare s text; leaves jsonb; available jsonb;
begin
 if p_start_date is null or p_end_date is null or not isfinite(p_start_date) or not isfinite(p_end_date)
    or p_end_date < p_start_date or p_end_date-p_start_date>30
 then raise exception 'PLATFORM_INVALID_INPUT';end if;
 select t.runtime_schema into s
 from platform_private.tenants t
 join platform_private.admin_qualifications q on q.applicant_line_user_id=t.owner_line_user_id and q.status='approved'
 where t.id=p_tenant_id and t.status='active' and (t.expires_at is null or t.expires_at>clock_timestamp())
   and t.features->>'booking'='true';
 if s is null or s !~ '^business_[0-9a-f]{32}$' then
   return jsonb_build_object('leave','[]'::jsonb,'available','{}'::jsonb);
 end if;
 leaves:=public.platform_booking_technician_leave_calendar(p_tenant_id,p_start_date,p_end_date);
 execute format($sql$
   with settings as (
     select cfg.work_start_time opens,cfg.work_end_time closes,
            (to_jsonb(cfg)->'technician_hours_enabled' = 'true'::jsonb) is true uses_roster
     from %1$I.booking_settings cfg where id=1 and require_primary_technician is false
   ), roster as (
     select k.id,k.name,k.sort_order,h.work_start_time staff_open,h.work_end_time staff_close
     from settings
     join %1$I.booking_technicians k on k.is_active
     join platform_private.technician_applications a
       on a.tenant_id=$1 and a.technician_id=k.id and a.status='approved'
     left join platform_private.technician_schedules h
       on h.tenant_id=$1 and h.technician_id=k.id and h.archived_at is null
   ), dates as (
     select $2+n as d from generate_series(0,$3-$2) as g(n)
   ), closed_days as (
     select v.technician_id,v.start_date,v.end_date
     from platform_private.technician_vacations v join roster k on k.id=v.technician_id
     where v.tenant_id=$1 and v.archived_at is null and v.start_date<=$3+1 and v.end_date>=$2
   ), by_day as (
     select dates.d,jsonb_agg(k.name order by k.sort_order,k.name,k.id) as names
     from dates cross join settings b cross join roster k
     where not exists (select 1 from closed_days v where v.technician_id=k.id and dates.d between v.start_date and v.end_date)
     and (case when b.uses_roster then
       -- A Taipei calendar card uses the portions of a technician's own
       -- shift that intersect that civil date. No shop-hour fallback.
       k.staff_open is not null and k.staff_close is not null and k.staff_open<>k.staff_close
       else exists (
       -- Check the calendar-day slices of an overnight business day. A
       -- technician without a personal shift follows the merchant's hours.
       select 1 from generate_series(0,case when b.closes<b.opens then 1 else 0 end) as c(day_offset)
       cross join generate_series(-1,1) as h(shift_offset)
       where not exists (select 1 from closed_days v where v.technician_id=k.id
                    and dates.d+c.day_offset between v.start_date and v.end_date)
       and greatest(dates.d+b.opens,(dates.d+c.day_offset)::timestamp,
                    (dates.d+h.shift_offset)+coalesce(k.staff_open,b.opens))
           < least((dates.d+case when b.closes<b.opens then 1 else 0 end)+b.closes,
                    (dates.d+c.day_offset+1)::timestamp,
                    (dates.d+h.shift_offset+case when coalesce(k.staff_close,b.closes)<coalesce(k.staff_open,b.opens) then 1 else 0 end)+coalesce(k.staff_close,b.closes))
     ) end)
     group by dates.d
   )
   select coalesce(jsonb_object_agg(d,names),'{}'::jsonb) from by_day
 $sql$,s) into available using p_tenant_id,p_start_date,p_end_date;
 return jsonb_build_object('leave',leaves,'available',available);
end $fn$;
revoke all on function public.platform_member_booking_date_technicians(uuid,date,date) from public,anon,authenticated;
grant execute on function public.platform_member_booking_date_technicians(uuid,date,date) to service_role;
notify pgrst,'reload schema';

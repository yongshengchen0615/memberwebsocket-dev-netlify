-- Return only the dates that are closed by the scheduling policy. Existing
-- public roster lists and the actual slot/booking guards remain independent.
create function public.platform_member_booking_technician_closed_dates(
 p_tenant_id uuid,p_start_date date,p_end_date date
) returns jsonb language plpgsql stable security invoker set search_path='' as $f$
declare s text; primary_required boolean; primary_dates jsonb:='[]'; all_off jsonb:='[]';
begin
 if p_start_date is null or p_end_date is null or not isfinite(p_start_date) or not isfinite(p_end_date)
    or p_end_date<p_start_date or p_end_date-p_start_date>30 then raise exception 'PLATFORM_INVALID_INPUT';end if;
 select t.runtime_schema into s from platform_private.tenants t
 join platform_private.admin_qualifications q on q.applicant_line_user_id=t.owner_line_user_id and q.status='approved'
 where t.id=p_tenant_id and t.status='active' and coalesce(t.expires_at,'infinity')>clock_timestamp()
  and t.features->>'booking'='true';
 if s is null or s !~ '^business_[a-f0-9]{32}$' then
  return jsonb_build_object('primaryDates',primary_dates,'allDates',all_off);
 end if;
 execute format('select require_primary_technician from %I.booking_settings where id=1',s) into primary_required;
 if primary_required is true then
  select coalesce(jsonb_agg(x.d order by x.d),'[]'::jsonb) into primary_dates
  from (
   select distinct p_start_date+i as d
   from generate_series(0,p_end_date-p_start_date) i
   join lateral jsonb_array_elements(public.platform_admin_booking_primary_technician_leave_calendar(
     p_tenant_id,p_start_date,p_end_date)) j on true
   where p_start_date+i between (j->>'startDate')::date and (j->>'endDate')::date
  ) x;
 elsif primary_required is false then
  execute format($sql$
   with cfg as (
    select m.work_start_time opens,m.work_end_time closes,m.technician_hours_enabled roster
    from %1$I.booking_settings m where m.id=1
   ), staff as (
    select k.id,h.work_start_time staff_open,h.work_end_time staff_close
    from %1$I.booking_technicians k left join platform_private.technician_schedules h
      on h.tenant_id=$1 and h.technician_id=k.id and h.archived_at is null
    where k.is_active and (k.allowed_service_ids is null or exists (
      select 1 from %1$I.booking_services svc where svc.is_active and svc.deleted_at is null
       and svc.id=any(k.allowed_service_ids)))
   ), days as (
    select $2+i as d from generate_series(0,$3-$2) i
   ), windows as (
    -- Modern mode uses the Taipei civil date. On-site business-day mode
    -- uses all portions of the shop/technician session, including midnight.
    select distinct d,k.id,d+slice.day_part as civil_date
    from days cross join cfg c cross join staff k
    cross join generate_series(0,case when not c.roster and c.closes<c.opens then 1 else 0 end) slice(day_part)
    where case when c.roster then
      k.staff_open is not null and k.staff_close is not null and k.staff_open<>k.staff_close
    else
      c.opens is not null and c.closes is not null and c.opens<>c.closes and exists(
      select 1 from generate_series(-1,1) shift(n)
      where greatest(d+c.opens,(d+slice.day_part)::timestamp,
          (d+shift.n)+coalesce(k.staff_open,c.opens))
       < least((d+case when c.closes<c.opens then 1 else 0 end)+c.closes,
          (d+slice.day_part+1)::timestamp,
          (d+shift.n+case when coalesce(k.staff_close,c.closes)<coalesce(k.staff_open,c.opens) then 1 else 0 end)
           +coalesce(k.staff_close,c.closes)))
    end
   ), fully_closed as (
    -- No rows means no known active roster/work window, not affirmative
    -- proof of collective leave. A single open portion retains the date.
    select w.d from windows w group by w.d having bool_and(exists(
      select 1 from platform_private.technician_vacations v
      where v.tenant_id=$1 and v.technician_id=w.id and v.archived_at is null
       and w.civil_date between v.start_date and v.end_date))
   )
   select coalesce(jsonb_agg(d order by d),'[]'::jsonb) from fully_closed
  $sql$,s) into all_off using p_tenant_id,p_start_date,p_end_date;
 end if;
 return jsonb_build_object('primaryDates',primary_dates,'allDates',all_off);
end $f$;
revoke all on function public.platform_member_booking_technician_closed_dates(uuid,date,date) from public,anon,authenticated;
grant execute on function public.platform_member_booking_technician_closed_dates(uuid,date,date) to service_role;
notify pgrst,'reload schema';

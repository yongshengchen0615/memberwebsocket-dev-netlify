-- Public date names come from the active booking roster, not from LINE applications.
-- Personal shifts are still required in roster-clock mode; older shops retain
-- their existing merchant-hour fallback. Leave and planning rules are unchanged.
-- Probe the actual write-side grid at the shift's own opening minute. This
-- determines who can provide clock ticks, not who can accept an assignment.
create function platform_private.technician_shift_has_booking_grid(p_open time,p_close time,p_step integer)
returns boolean language sql immutable strict security definer set search_path='' as $f$
 select extract(hour from p_open)<24 and extract(hour from p_close)<24
   and platform_private.booking_roster_start_on_grid(date '2000-01-01'+p_open,p_open,p_close,p_step)
$f$;
revoke all on function platform_private.technician_shift_has_booking_grid(time,time,integer)
 from public,anon,authenticated;
grant execute on function platform_private.technician_shift_has_booking_grid(time,time,integer) to service_role;

-- Clock anchors and assignment candidates differ. Without a configured
-- primary, any active schedule can anchor the common grid (even an off-duty
-- or non-serving technician); only the worker accepting the slot must be
-- on duty and serve at least one item. This mirrors the slot planner.
create function platform_private.merchant_bookable_roster_day_staff(
 tid uuid,s text,first_day date,last_day date,ignore_leave boolean default false
) returns table(day date,technician_id uuid)
language plpgsql stable security invoker set search_path='' as $f$
begin
 if s is distinct from ('business_'||replace(tid::text,'-','')) then return;end if;
 return query execute format($sql$
  with settings as (
   select cfg.slot_interval_minutes step,cfg.primary_technician_id main_id,
     cfg.require_primary_technician primary_required
   from %1$I.booking_settings cfg where cfg.id=1
    and cfg.slot_interval_minutes between 5 and 120
  ), roster as materialized (
   select k.id,h.work_start_time staff_open,h.work_end_time staff_close,
     exists(select 1 from %1$I.booking_services svc where svc.is_active and svc.deleted_at is null
       and svc.id<>'00000000-0000-4000-8000-000000000010' and (k.allowed_service_ids is null or svc.id=any(k.allowed_service_ids))) can_serve
   from %1$I.booking_technicians k join platform_private.technician_schedules h
     on h.tenant_id=$1 and h.technician_id=k.id and h.archived_at is null
   where k.is_active and h.work_start_time<>h.work_end_time
     and extract(hour from h.work_start_time)<24 and extract(hour from h.work_end_time)<24
  ), windows as materialized (
   -- Overnight starts retain the preceding day's grid origin, rather than
   -- restarting from midnight. Neither worker nor anchor may use a tick
   -- outside the displayed Taipei civil day.
   select days.d,k.id,shift.opens,shift.closes,k.can_serve,
     platform_private.technician_shift_has_booking_grid(k.staff_open,k.staff_close,cfg.step) owns_grid,
     $4 or not exists(select 1 from platform_private.technician_vacations v
       where v.tenant_id=$1 and v.technician_id=k.id and v.archived_at is null
         and days.d between v.start_date and v.end_date) on_duty
   from (select $2+n d from generate_series(0,$3-$2) n) days
   cross join settings cfg cross join roster k cross join generate_series(-1,0) a(n)
   cross join lateral (select days.d+a.n d) anchor
   cross join lateral (select anchor.d+k.staff_open opens,
      (anchor.d+case when k.staff_close<k.staff_open then 1 else 0 end)+k.staff_close closes) shift
   where shift.opens<(days.d+1)::timestamp and shift.closes>days.d::timestamp
  )
  select distinct worker.d,worker.id
   from windows worker cross join settings cfg
   where worker.can_serve and worker.on_duty
    and (not cfg.primary_required or worker.id=cfg.main_id)
    and exists(select 1 from windows provider
     cross join lateral (select greatest(worker.d::timestamp,worker.opens,provider.opens) lower_bound,
       least((worker.d+1)::timestamp,worker.closes,provider.closes) upper_bound) overlap
     where provider.d=worker.d and provider.owns_grid
       and (cfg.main_id is null or (provider.id=cfg.main_id and provider.on_duty))
       and overlap.lower_bound<overlap.upper_bound
       and provider.opens+make_interval(mins=>cfg.step*ceil(
         extract(epoch from (overlap.lower_bound-provider.opens))/nullif(60*cfg.step,0))::int)
         <overlap.upper_bound)
 $sql$,s) using tid,first_day,last_day,ignore_leave;
end $f$;
revoke all on function platform_private.merchant_bookable_roster_day_staff(uuid,text,date,date,boolean)
 from public,anon,authenticated;
grant execute on function platform_private.merchant_bookable_roster_day_staff(uuid,text,date,date,boolean)
 to service_role;

create or replace function platform_private.merchant_booking_shift_windows(tid uuid,s text,primary_id uuid)
returns table(technician_id uuid,opens time,closes time)
language plpgsql stable security invoker set search_path='' as $f$
begin
 if s is distinct from ('business_'||replace(tid::text,'-','')) then return;end if;
 return query execute format($query$
   with staffed as materialized (
    select t.technician_id from platform_private.merchant_bookable_roster_day_staff($1,%1$L,date '2000-01-01',date '2000-01-01',true) t
   )
   select h.technician_id,h.work_start_time,h.work_end_time from platform_private.technician_schedules h
    where h.tenant_id=$1 and h.archived_at is null
      and (case when $2::uuid is null then h.technician_id in (select staff.technician_id from staffed staff)
           else h.technician_id=$2 and exists(select 1 from staffed) end)
 $query$,s) using tid,primary_id;
end $f$;
revoke all on function platform_private.merchant_booking_shift_windows(uuid,text,uuid) from public,anon,authenticated,service_role;

create or replace function public.platform_member_booking_technician_closed_dates(
 p_tenant_id uuid,p_start_date date,p_end_date date
) returns jsonb language plpgsql stable security definer set search_path='' as $f$
declare s text; main_id uuid; summary jsonb; closed jsonb;
begin
 if p_start_date is null or p_end_date is null or not isfinite(p_start_date) or not isfinite(p_end_date)
    or p_end_date<p_start_date or p_end_date-p_start_date>30 then raise exception 'PLATFORM_INVALID_INPUT';end if;
 summary:=public.platform_booking_roster_hours_summary(p_tenant_id);
 if summary is null then
  return public.platform_member_booking_closed_dates_before_roster_hours(p_tenant_id,p_start_date,p_end_date);
 end if;
 s:='business_'||replace(p_tenant_id::text,'-','');
 execute format('select primary_technician_id from %I.booking_settings where id=1',s) into main_id;
 with staffed as materialized (
  select distinct staff.day from platform_private.merchant_bookable_roster_day_staff(p_tenant_id,s,p_start_date,p_end_date,false) staff
 ), days as (select p_start_date+i d from generate_series(0,p_end_date-p_start_date) i)
 select coalesce(jsonb_agg(d order by d),'[]'::jsonb) into closed from days
  where not exists(select 1 from staffed where staffed.day=days.d);
 return jsonb_build_object('primaryDates',case when main_id is not null then closed else '[]'::jsonb end,
  'allDates',case when main_id is null then closed else '[]'::jsonb end,'rosterHours',summary);
end $f$;
revoke all on function public.platform_member_booking_technician_closed_dates(uuid,date,date) from public,anon,authenticated;
grant execute on function public.platform_member_booking_technician_closed_dates(uuid,date,date) to service_role;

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
     left join platform_private.technician_schedules h
       on h.tenant_id=$1 and h.technician_id=k.id and h.archived_at is null
     where exists (
       select 1 from %1$I.booking_services svc
       where svc.is_active and svc.deleted_at is null
         and svc.id<>'00000000-0000-4000-8000-000000000010'
         and (k.allowed_service_ids is null or svc.id=any(k.allowed_service_ids))
     )
   ), dates as (
     select $2+n as d from generate_series(0,$3-$2) as g(n)
   ), closed_days as (
     select v.technician_id,v.start_date,v.end_date
     from platform_private.technician_vacations v join roster k on k.id=v.technician_id
     where v.tenant_id=$1 and v.archived_at is null and v.start_date<=$3+1 and v.end_date>=$2
   ), roster_staff as materialized (
     select day,technician_id
       from settings b cross join lateral platform_private.merchant_bookable_roster_day_staff($1,%1$L,$2,$3,false)
       where b.uses_roster
   ), by_day as (
     select dates.d,jsonb_agg(k.name order by k.sort_order,k.name,k.id) as names
     from dates cross join settings b cross join roster k
     where not exists (select 1 from closed_days v where v.technician_id=k.id and dates.d between v.start_date and v.end_date)
     and (case when b.uses_roster then exists (
       select 1 from roster_staff eligible where eligible.day=dates.d and eligible.technician_id=k.id
       )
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

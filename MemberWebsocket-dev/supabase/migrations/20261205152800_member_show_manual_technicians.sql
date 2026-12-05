-- Public date names come from the active booking roster, not from LINE applications.
-- Personal shifts are still required in roster-clock mode; older shops retain
-- their existing merchant-hour fallback. Leave and planning rules are unchanged.
-- Probe the actual write-side grid at the shift's own opening minute. This
-- pure check is shared by names, month closure and the displayed hour bounds.
create function platform_private.technician_shift_has_booking_grid(p_open time,p_close time,p_step integer)
returns boolean language sql immutable strict security definer set search_path='' as $f$
 select extract(hour from p_open)<24 and extract(hour from p_close)<24
   and platform_private.booking_roster_start_on_grid(date '2000-01-01'+p_open,p_open,p_close,p_step)
$f$;
revoke all on function platform_private.technician_shift_has_booking_grid(time,time,integer)
 from public,anon,authenticated;
grant execute on function platform_private.technician_shift_has_booking_grid(time,time,integer) to service_role;

create or replace function platform_private.merchant_booking_shift_windows(tid uuid,s text,primary_id uuid)
returns table(technician_id uuid,opens time,closes time)
language plpgsql stable security invoker set search_path='' as $f$
begin
 if s is distinct from ('business_'||replace(tid::text,'-','')) then return;end if;
 return query execute format($query$
   select k.id,h.work_start_time,h.work_end_time from %1$I.booking_technicians k
    join platform_private.technician_schedules h on h.tenant_id=$1 and h.technician_id=k.id and h.archived_at is null
    join %1$I.booking_settings cfg on cfg.id=1
   where k.is_active and ($2::uuid is null or k.id=$2)
    and platform_private.technician_shift_has_booking_grid(h.work_start_time,h.work_end_time,cfg.slot_interval_minutes)
    and exists(select 1 from %1$I.booking_services svc where svc.is_active and svc.deleted_at is null
       and svc.id<>'00000000-0000-4000-8000-000000000010' and (k.allowed_service_ids is null or svc.id=any(k.allowed_service_ids)))
 $query$,s) using tid,primary_id;
end $f$;
revoke all on function platform_private.merchant_booking_shift_windows(uuid,text,uuid) from public,anon,authenticated,service_role;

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
     select cfg.work_start_time opens,cfg.work_end_time closes,cfg.slot_interval_minutes,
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
   ), by_day as (
     select dates.d,jsonb_agg(k.name order by k.sort_order,k.name,k.id) as names
     from dates cross join settings b cross join roster k
     where not exists (select 1 from closed_days v where v.technician_id=k.id and dates.d between v.start_date and v.end_date)
     and (case when b.uses_roster then
       -- A Taipei calendar card uses the portions of a technician's own
       -- shift that intersect that civil date. No shop-hour fallback.
       platform_private.technician_shift_has_booking_grid(k.staff_open,k.staff_close,b.slot_interval_minutes)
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

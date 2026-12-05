-- The merchant's booking clock is supplied by its technicians. Preserve the
-- old columns and historical reservations for old clients and reports.
create function platform_private.activate_merchant_roster_clock(tid uuid,s text)
returns void language plpgsql security invoker set search_path='' as $f$
declare enabled boolean;
begin
 if s is distinct from ('business_'||replace(tid::text,'-','')) then
  raise exception 'PLATFORM_INVALID_BUSINESS_SCHEMA';
 end if;
 select t.features->>'technician' is distinct from 'false' into enabled
  from platform_private.tenants t where t.id=tid and t.runtime_schema=s;
 if not found then raise exception 'PLATFORM_INVALID_BUSINESS_SCHEMA';end if;
 execute format('update %I.booking_settings set technician_hours_enabled=$1,
    require_primary_technician=case when $1 and primary_technician_id is null then false else require_primary_technician end
    where id=1 and (technician_hours_enabled is distinct from $1
      or ($1 and require_primary_technician and primary_technician_id is null))',s) using enabled;
end $f$;
revoke all on function platform_private.activate_merchant_roster_clock(uuid,text) from public,anon,authenticated,service_role;

create function platform_private.merchant_booking_shift_windows(tid uuid,s text,primary_id uuid)
returns table(technician_id uuid,opens time,closes time)
language plpgsql stable security invoker set search_path='' as $f$
begin
 if s is distinct from ('business_'||replace(tid::text,'-','')) then return;end if;
 return query execute format($query$
   select k.id,h.work_start_time,h.work_end_time from %1$I.booking_technicians k
    join platform_private.technician_schedules h on h.tenant_id=$1 and h.technician_id=k.id and h.archived_at is null
   where k.is_active and ($2::uuid is null or k.id=$2) and h.work_start_time<>h.work_end_time
    and exists(select 1 from %1$I.booking_services svc where svc.is_active and svc.deleted_at is null
       and svc.id<>'00000000-0000-4000-8000-000000000010' and (k.allowed_service_ids is null or svc.id=any(k.allowed_service_ids)))
 $query$,s) using tid,primary_id;
end $f$;
revoke all on function platform_private.merchant_booking_shift_windows(uuid,text,uuid) from public,anon,authenticated,service_role;

create function public.platform_booking_roster_hours_summary(p_tenant_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $f$
declare s text; p uuid; roster boolean; opens time; closes time; closing_minutes integer;
begin
 select t.runtime_schema into s from platform_private.tenants t
 join platform_private.admin_qualifications q on q.applicant_line_user_id=t.owner_line_user_id and q.status='approved'
 where t.id=p_tenant_id and t.status='active' and (t.expires_at is null or t.expires_at>statement_timestamp())
  and t.features->>'booking'='true';
 if s is null or s is distinct from ('business_'||replace(p_tenant_id::text,'-','')) then return null;end if;
 execute format('select technician_hours_enabled,primary_technician_id from %I.booking_settings where id=1',s) into roster,p;
 if roster is distinct from true then return null;end if;
 select min(w.opens),max((extract(epoch from w.closes)/60)::int+case when w.closes<w.opens then 1440 else 0 end)
  into opens,closing_minutes from platform_private.merchant_booking_shift_windows(p_tenant_id,s,p) w;
 if closing_minutes is not null then closes:=time '00:00'+make_interval(mins=>closing_minutes%1440);end if;
 return jsonb_build_object('source',case when p is null then 'roster' else 'primary' end,
  'startTime',left(opens::text,5),'endTime',left(closes::text,5),'endsNextDay',coalesce(closing_minutes>=1440,false));
end $f$;
revoke all on function public.platform_booking_roster_hours_summary(uuid) from public,anon,authenticated;
grant execute on function public.platform_booking_roster_hours_summary(uuid) to service_role;

-- Retain legacy month behavior where old settings still apply; the roster
-- branch returns only whole unavailable civil days and the public aggregate.
alter function public.platform_member_booking_technician_closed_dates(uuid,date,date)
 rename to platform_member_booking_closed_dates_before_roster_hours;
revoke all on function public.platform_member_booking_closed_dates_before_roster_hours(uuid,date,date)
 from public,anon,authenticated,service_role;
create function public.platform_member_booking_technician_closed_dates(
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
 with shifts as materialized (select * from platform_private.merchant_booking_shift_windows(p_tenant_id,s,main_id)),
 days as (select p_start_date+i d from generate_series(0,p_end_date-p_start_date) i)
 select coalesce(jsonb_agg(d order by d),'[]'::jsonb) into closed from days
 where not exists(select 1 from shifts h
   where not exists(select 1 from platform_private.technician_vacations v
     where v.tenant_id=p_tenant_id and v.technician_id=h.technician_id and v.archived_at is null
      and d between v.start_date and v.end_date));
 return jsonb_build_object('primaryDates',case when main_id is not null then closed else '[]'::jsonb end,
  'allDates',case when main_id is null then closed else '[]'::jsonb end,'rosterHours',summary);
end $f$;
revoke all on function public.platform_member_booking_technician_closed_dates(uuid,date,date) from public,anon,authenticated;
grant execute on function public.platform_member_booking_technician_closed_dates(uuid,date,date) to service_role;

-- Use exactly the same designated-primary boundary on writes and slot reads.
-- Optional assignment remains optional, but the designated primary's shift
-- still controls the common clock. The roster lock serializes this check.
do $patch$
declare d text; anchor text;
begin
 select pg_get_functiondef('platform_private.booking_roster_candidate_plan(uuid,timestamp,jsonb,uuid,integer,uuid[],boolean,integer)'::regprocedure) into strict d;
 anchor:='where exists (select 1 from roster t where (not cfg.require_primary_technician or t.id=cfg.primary_technician_id)';
 if position(anchor in d)=0 then raise exception 'BOOKING_ROSTER_PRIMARY_WINDOW_CONTRACT';end if;
 d:=replace(d,anchor,$code$where exists (select 1 from roster t where (cfg.primary_technician_id is null or t.id=cfg.primary_technician_id)
          and (cfg.primary_technician_id is null or (
             platform_private.technician_shift_contains($2,
              $2+make_interval(mins=>(select max(duration) from requested_services)+coalesce($8,(
                 select duration_minutes from %1$I.booking_services where id='00000000-0000-4000-8000-000000000010'),0)),
              t.work_start_time,t.work_end_time)
             and not exists(select 1 from platform_private.technician_vacations v
              where v.tenant_id=$1 and v.technician_id=t.id and v.archived_at is null
               and v.start_date::timestamp<$2+make_interval(mins=>(select max(duration) from requested_services)+coalesce($8,(
                 select duration_minutes from %1$I.booking_services where id='00000000-0000-4000-8000-000000000010'),0))
               and (v.end_date+1)::timestamp>$2)))$code$);
 anchor:='and (not cfg.require_primary_technician or exists(select 1 from group_rows where requested=cfg.primary_technician_id))';
 if position(anchor in d)=0 then raise exception 'BOOKING_ROSTER_ALL_STAFF_WINDOW_CONTRACT';end if;
 d:=replace(d,anchor,$cover$
    and (cfg.primary_technician_id is not null or coalesce((
      select range_agg(tsrange(w.starts,w.ends,'[)')) @> tsrange($2,$2+make_interval(mins=>
        (select max(duration) from requested_services)+coalesce($8,(
          select duration_minutes from %1$I.booking_services where id='00000000-0000-4000-8000-000000000010'),0)),'[)')
      from roster t cross join generate_series(-1,1) shift(n)
       cross join generate_series(0,1) day_slice(n)
       cross join lateral (select $2::date+day_slice.n d, $2::date+shift.n anchor) x
       cross join lateral (select greatest(x.d::timestamp,x.anchor+t.work_start_time) starts,
        least((x.d+1)::timestamp,(x.anchor+case when t.work_end_time<t.work_start_time then 1 else 0 end)+t.work_end_time) ends) w
      where w.starts<w.ends and t.work_start_time<>t.work_end_time
       and not exists(select 1 from platform_private.technician_vacations v
        where v.tenant_id=$1 and v.technician_id=t.id and v.archived_at is null and x.d between v.start_date and v.end_date)
    ),false))
    $cover$||anchor);
 execute d;
end $patch$;

-- Enable only the isolated merchant clock, not the legacy public tables.
-- No bookings, receipts, times or existing technician schedules are rewritten.
alter function public.platform_provision_business(uuid) rename to platform_provision_business_before_managed_clock;
revoke all on function public.platform_provision_business_before_managed_clock(uuid) from public,anon,authenticated,service_role;
create function public.platform_provision_business(p_tenant_id uuid)
returns void language plpgsql security definer set search_path='' as $f$
declare s text;
begin
 perform public.platform_provision_business_before_managed_clock(p_tenant_id);
 select runtime_schema into strict s from platform_private.tenants where id=p_tenant_id;
 perform platform_private.activate_merchant_roster_clock(p_tenant_id,s);
end $f$;
revoke all on function public.platform_provision_business(uuid) from public,anon,authenticated;
grant execute on function public.platform_provision_business(uuid) to service_role;
do $enable$
declare t record;
begin
 for t in select id,runtime_schema from platform_private.tenants where runtime_schema is not null order by runtime_schema loop
  perform platform_private.activate_merchant_roster_clock(t.id,t.runtime_schema);
 end loop;
end $enable$;
notify pgrst,'reload schema';

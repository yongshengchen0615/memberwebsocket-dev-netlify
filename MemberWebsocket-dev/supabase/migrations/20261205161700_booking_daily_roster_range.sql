-- An optional primary technician does not gate dates, grid origins, or writes.
-- Keep all capacity, booking buffer, and explicit assignment checks in place.
do $policy$
declare d text; old text; new text;
begin
 select pg_get_functiondef('platform_private.booking_roster_candidate_plan(uuid,timestamp,jsonb,uuid,integer,uuid[],boolean,integer)'::regprocedure) into strict d;
 old:='(cfg.primary_technician_id is null or t.id=cfg.primary_technician_id)';
 new:='(not cfg.require_primary_technician or cfg.primary_technician_id is null or t.id=cfg.primary_technician_id)';
 d:=platform_private.booking_roster_replace_once(d,old,new);
 old:='and (cfg.primary_technician_id is null or (';
 d:=platform_private.booking_roster_replace_once(d,old,'and (not cfg.require_primary_technician or cfg.primary_technician_id is null or (');
 old:='and (cfg.primary_technician_id is not null or coalesce((';
 d:=platform_private.booking_roster_replace_once(d,old,'and ((cfg.require_primary_technician and cfg.primary_technician_id is not null) or coalesce((');
 execute d;

 select pg_get_functiondef('platform_private.merchant_bookable_roster_day_staff(uuid,text,date,date,boolean)'::regprocedure) into strict d;
 old:='(cfg.main_id is null or (provider.id=cfg.main_id and provider.on_duty))';
 d:=platform_private.booking_roster_replace_once(d,old,'(not cfg.primary_required or cfg.main_id is null or (provider.id=cfg.main_id and provider.on_duty))');
 execute d;

 select pg_get_functiondef('public.platform_booking_roster_hours_summary(uuid)'::regprocedure) into strict d;
 old:='select technician_hours_enabled,primary_technician_id from %I.booking_settings';
 d:=platform_private.booking_roster_replace_once(d,old,'select technician_hours_enabled,case when require_primary_technician then primary_technician_id end from %I.booking_settings');
 execute d;
end $policy$;

create or replace function public.platform_member_booking_technician_closed_dates(
 p_tenant_id uuid,p_start_date date,p_end_date date
) returns jsonb language plpgsql stable security definer set search_path='' as $f$
declare s text; main_id uuid; summary jsonb; closed jsonb; day_hours jsonb;
begin
 if p_start_date is null or p_end_date is null or not isfinite(p_start_date) or not isfinite(p_end_date)
    or p_end_date<p_start_date or p_end_date-p_start_date>30 then raise exception 'PLATFORM_INVALID_INPUT';end if;
 summary:=public.platform_booking_roster_hours_summary(p_tenant_id);
 if summary is null then
  return public.platform_member_booking_closed_dates_before_roster_hours(p_tenant_id,p_start_date,p_end_date);
 end if;
 s:='business_'||replace(p_tenant_id::text,'-','');
 execute format('select case when require_primary_technician then primary_technician_id end from %I.booking_settings where id=1',s) into main_id;

 -- Report a nominal work-hours envelope, not a promise of a continuous
 -- free slot. Use absolute timestamps before formatting overnight closing.
 with staff as materialized (
   select candidate.day,candidate.technician_id
     from platform_private.merchant_bookable_roster_day_staff(p_tenant_id,s,p_start_date,p_end_date,false) candidate
 ), days as (select p_start_date+i d from generate_series(0,p_end_date-p_start_date) i),
 bounds as (
   select staff.day,
     min(case when origin.anchor_date<staff.day then staff.day::timestamp else origin.anchor_date+h.work_start_time end) opens,
     max(shift.closes) closes
   from staff
   join platform_private.technician_schedules h on h.tenant_id=p_tenant_id and h.technician_id=staff.technician_id and h.archived_at is null
   cross join generate_series(-1,0) previous(n)
   cross join lateral (select staff.day+previous.n as anchor_date) origin
   cross join lateral (select (origin.anchor_date+case when h.work_end_time<h.work_start_time then 1 else 0 end)+h.work_end_time closes) shift
   where shift.closes>staff.day::timestamp
   group by staff.day
 )
 select coalesce(jsonb_agg(days.d order by days.d) filter(where b.day is null),'[]'::jsonb),
        coalesce(jsonb_object_agg(b.day,jsonb_build_object(
          'startTime',to_char(b.opens,'HH24:MI'),'endTime',to_char(b.closes,'HH24:MI'),
          'endsNextDay',b.closes::date>b.day)) filter(where b.day is not null),'{}'::jsonb)
  into closed,day_hours
  from days left join bounds b on b.day=days.d;
 return jsonb_build_object('primaryDates',case when main_id is not null then closed else '[]'::jsonb end,
  'allDates',case when main_id is null then closed else '[]'::jsonb end,'rosterHours',summary,'hoursByDate',day_hours);
end $f$;
revoke all on function public.platform_member_booking_technician_closed_dates(uuid,date,date) from public,anon,authenticated;
grant execute on function public.platform_member_booking_technician_closed_dates(uuid,date,date) to service_role;
notify pgrst,'reload schema';

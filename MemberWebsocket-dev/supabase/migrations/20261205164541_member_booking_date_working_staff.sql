-- A date-card badge describes who works that day, not appointment inventory.
-- Only optional-primary merchants expose it. The established booking roster,
-- shop/date closures, primary requirement and actual slot planner stay intact.
create or replace function platform_private.member_working_technician_date_names(
 tid uuid,s text,first_day date,last_day date
) returns jsonb language plpgsql stable security invoker set search_path='' as $duty$
declare names jsonb;
begin
 if s is distinct from ('business_'||replace(tid::text,'-','')) then return '{}'::jsonb;end if;
 execute format($sql$
  with cfg as (
   select (to_jsonb(b)->'technician_hours_enabled' = 'true'::jsonb) is true uses_roster,b.work_start_time opens,b.work_end_time closes
   from %1$I.booking_settings b where b.id=1 and b.require_primary_technician is false
  ), people as materialized (
   select k.id,k.name,k.sort_order,
    case when cfg.uses_roster then h.work_start_time else coalesce(h.work_start_time,cfg.opens) end opens,
    case when cfg.uses_roster then h.work_end_time else coalesce(h.work_end_time,cfg.closes) end closes
   from cfg join %1$I.booking_technicians k on k.is_active
   left join platform_private.technician_schedules h on h.tenant_id=$1 and h.technician_id=k.id and h.archived_at is null
   where not platform_private.member_booking_technician_suspended($1,k.id)
  ), days as (
   select $2+i as d from generate_series(0,$3-$2) as g(i)
  ), by_day as (
   select d,jsonb_agg(k.name order by k.sort_order,k.name,k.id) names
   from days cross join people k
   where k.opens is distinct from k.closes and extract(hour from k.opens)<24 and extract(hour from k.closes)<24
    and exists (select 1 from generate_series(-1,0) as shifts(i)
     where (days.d+i)+k.opens<(days.d+1)::timestamp
       and (days.d+i+case when k.closes<k.opens then 1 else 0 end)+k.closes>days.d::timestamp)
    and not exists(select 1 from platform_private.technician_vacations v
      where v.tenant_id=$1 and v.technician_id=k.id and v.archived_at is null
        and days.d between v.start_date and v.end_date)
   group by d
  )
  select coalesce(jsonb_object_agg(d,names),'{}'::jsonb) from by_day
 $sql$,s) into names using tid,first_day,last_day;
 return names;
end $duty$;
revoke all on function platform_private.member_working_technician_date_names(uuid,text,date,date)
 from public,anon,authenticated,service_role;

do $duty_projection$
declare src text;
begin
 src:=pg_get_functiondef('public.platform_member_booking_date_technicians(uuid,date,date)'::regprocedure);
 if position('platform_private.member_working_technician_date_names(' in src)=0 then
  src:=platform_private.booking_roster_replace_once(src,
   $old$return jsonb_build_object('leave','[]'::jsonb,'available','{}'::jsonb,'selectable','{}'::jsonb);$old$,
   $new$return jsonb_build_object('leave','[]'::jsonb,'available','{}'::jsonb,'selectable','{}'::jsonb,'working','{}'::jsonb);$new$);
  src:=platform_private.booking_roster_replace_once(src,
   $old$return jsonb_build_object('leave',leaves,'available',available,'selectable',selectable);$old$,
   $new$return jsonb_build_object('leave',leaves,'available',available,'selectable',selectable,
   'working',platform_private.member_working_technician_date_names(p_tenant_id,s,p_start_date,p_end_date));$new$);
  execute src;
 end if;
end $duty_projection$;
notify pgrst,'reload schema';

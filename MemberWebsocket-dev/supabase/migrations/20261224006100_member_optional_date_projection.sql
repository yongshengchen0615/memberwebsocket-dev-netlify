-- Optional-primary date queries are separate from the unchanged merchant and
-- mandatory-appointment projections. No caller can choose another member's
-- allowance or mutate a tenant-global booking setting. All input comes from
-- the authenticated member route; the service-only SQL revalidates the row.
CREATE FUNCTION platform_private.member_optional_calendar_scope(p_tenant_id uuid,p_member_id uuid)
RETURNS TABLE(runtime_schema text,allowed_ids uuid[]) LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $f$
DECLARE permitted boolean;
BEGIN
 SELECT t.runtime_schema INTO runtime_schema FROM platform_private.tenants t
 JOIN platform_private.admin_qualifications q ON q.applicant_line_user_id=t.owner_line_user_id AND q.status='approved'
 WHERE t.id=p_tenant_id AND t.status='active' AND coalesce(t.expires_at,'infinity')>statement_timestamp()
   AND t.features->>'booking'='true';
 IF runtime_schema IS NULL OR runtime_schema IS DISTINCT FROM ('business_'||replace(p_tenant_id::text,'-','')) THEN
  RAISE EXCEPTION 'MEMBER_PRIMARY_POLICY_CHANGED'; END IF;
 EXECUTE format('select booking_require_primary_technician is false,booking_allowed_technician_ids from %I.members where id=$1 and status=''active'' and membership_status=''active''',runtime_schema)
  INTO permitted,allowed_ids USING p_member_id;
 IF permitted IS DISTINCT FROM true THEN RAISE EXCEPTION 'MEMBER_PRIMARY_POLICY_CHANGED'; END IF;
 RETURN NEXT;
END $f$;
REVOKE ALL ON FUNCTION platform_private.member_optional_calendar_scope(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;

create function platform_private.member_optional_roster_day_staff(
 tid uuid,s text,first_day date,last_day date,ignore_leave boolean, allowed uuid[]
) returns table(day date,technician_id uuid)
language plpgsql stable security invoker set search_path='' as $f$
begin
 if s is distinct from ('business_'||replace(tid::text,'-','')) then return;end if;
 return query execute format($sql$
  with settings as (
   select cfg.slot_interval_minutes step
   from %1$I.booking_settings cfg where cfg.id=1
    and cfg.slot_interval_minutes between 5 and 120
  ), roster as materialized (
   select k.id,h.work_start_time staff_open,h.work_end_time staff_close,h.early_booking_minutes,
     exists(select 1 from %1$I.booking_services svc where svc.is_active and svc.deleted_at is null
       and svc.id<>'00000000-0000-4000-8000-000000000010' and (k.allowed_service_ids is null or svc.id=any(k.allowed_service_ids))) can_serve
   from %1$I.booking_technicians k join platform_private.technician_schedules h
     on h.tenant_id=$1 and h.technician_id=k.id and h.archived_at is null
   where k.is_active and not platform_private.member_booking_technician_suspended($1,k.id) and ($5::uuid[] is null or k.id=any($5)) and h.work_start_time<>h.work_end_time
     and extract(hour from h.work_start_time)<24 and extract(hour from h.work_end_time)<24
  ), windows as materialized (
   -- Overnight starts retain the preceding day's grid origin, rather than
   -- restarting from midnight. Neither worker nor anchor may use a tick
   -- outside the displayed Taipei civil day.
   select days.d,k.id,shift.opens,shift.closes,shift.grid_origin,k.can_serve,
     platform_private.technician_shift_has_booking_grid(k.staff_open,k.staff_close,cfg.step) owns_grid,
     $4 or not exists(select 1 from platform_private.technician_vacations v
       where v.tenant_id=$1 and v.technician_id=k.id and v.archived_at is null
         and days.d between v.start_date and v.end_date) on_duty
   from (select $2+n d from generate_series(0,$3-$2) n) days
   cross join settings cfg cross join roster k cross join generate_series(-1,0) a(n)
   cross join lateral (select days.d+a.n d) anchor
   cross join lateral (select platform_private.technician_early_open(anchor.d,k.staff_open,k.early_booking_minutes) opens,anchor.d+k.staff_open grid_origin,
      (anchor.d+case when k.staff_close<k.staff_open then 1 else 0 end)+k.staff_close closes) shift
   where shift.opens<(days.d+1)::timestamp and shift.closes>days.d::timestamp
  )
  select distinct worker.d,worker.id
   from windows worker cross join settings cfg
   where worker.can_serve and worker.on_duty
    and exists(select 1 from windows provider
     cross join lateral (select greatest(worker.d::timestamp,worker.opens,provider.opens) lower_bound,
       least((worker.d+1)::timestamp,worker.closes,provider.closes) upper_bound) overlap
     where provider.d=worker.d and provider.owns_grid
       and overlap.lower_bound<overlap.upper_bound
       and provider.grid_origin+make_interval(mins=>cfg.step*ceil(
         extract(epoch from (overlap.lower_bound-provider.grid_origin))/nullif(60*cfg.step,0))::int)
         <overlap.upper_bound)
 $sql$,s) using tid,first_day,last_day,ignore_leave,allowed;
end $f$;
REVOKE ALL ON FUNCTION platform_private.member_optional_roster_day_staff(uuid,text,date,date,boolean,uuid[]) FROM PUBLIC,anon,authenticated,service_role;

create or replace function platform_private.member_optional_working_staff(
 tid uuid,s text,first_day date,last_day date,allowed uuid[]
) returns jsonb language plpgsql stable security invoker set search_path='' as $duty$
declare names jsonb;
begin
 if s is distinct from ('business_'||replace(tid::text,'-','')) then return '{}'::jsonb;end if;
 execute format($sql$
  with cfg as (
   select (to_jsonb(b)->'technician_hours_enabled' = 'true'::jsonb) is true uses_roster,b.work_start_time opens,b.work_end_time closes
   from %1$I.booking_settings b where b.id=1
  ), people as materialized (
   select k.id,k.name,k.sort_order,
    case when cfg.uses_roster then h.work_start_time else coalesce(h.work_start_time,cfg.opens) end opens,
    case when cfg.uses_roster then h.work_end_time else coalesce(h.work_end_time,cfg.closes) end closes
   from cfg join %1$I.booking_technicians k on k.is_active
   left join platform_private.technician_schedules h on h.tenant_id=$1 and h.technician_id=k.id and h.archived_at is null
   where ($4::uuid[] is null or k.id=any($4)) and not platform_private.member_booking_technician_suspended($1,k.id)
  ), days as (
   select $2+i as d from generate_series(0,$3-$2) as g(i)
  ), by_day as (
   select d,jsonb_agg(k.name order by k.sort_order,k.name,k.id) names,
       jsonb_agg(k.id order by k.sort_order,k.name,k.id) ids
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
  select jsonb_build_object('working',coalesce(jsonb_object_agg(d,names),'{}'::jsonb),
       'workingIds',coalesce(jsonb_object_agg(d,ids),'{}'::jsonb)) from by_day
 $sql$,s) into names using tid,first_day,last_day,allowed;
 return names;
end $duty$;
REVOKE ALL ON FUNCTION platform_private.member_optional_working_staff(uuid,text,date,date,uuid[]) FROM PUBLIC,anon,authenticated,service_role;

create or replace function public.platform_member_optional_booking_date_technicians(
 p_tenant_id uuid,p_member_id uuid,p_start_date date,p_end_date date
) returns jsonb
language plpgsql stable security definer set search_path='' as $fn$
declare s text; allowed uuid[]; available jsonb; selectable jsonb;
begin
 if p_start_date is null or p_end_date is null or not isfinite(p_start_date) or not isfinite(p_end_date)
    or p_end_date < p_start_date or p_end_date-p_start_date>30
 then raise exception 'PLATFORM_INVALID_INPUT';end if;
 select p.runtime_schema,p.allowed_ids into strict s,allowed
 from platform_private.member_optional_calendar_scope(p_tenant_id,p_member_id) p;
 execute format($sql$
   with settings as (
     select cfg.work_start_time opens,cfg.work_end_time closes,
            (to_jsonb(cfg)->'technician_hours_enabled' = 'true'::jsonb) is true uses_roster
     from %1$I.booking_settings cfg where id=1
   ), roster as (
     select k.id,k.name,k.sort_order,h.work_start_time staff_open,h.work_end_time staff_close
     from settings
     join %1$I.booking_technicians k on k.is_active and not platform_private.member_booking_technician_suspended($1,k.id) and ($4::uuid[] is null or k.id=any($4))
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
       from settings b cross join lateral platform_private.member_optional_roster_day_staff($1,%1$L,$2,$3,false,$4)
       where b.uses_roster
   ), by_day as (
     select dates.d,jsonb_agg(k.name order by k.sort_order,k.name,k.id) as names,
       jsonb_agg(k.id order by k.sort_order,k.name,k.id) as ids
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
   select coalesce(jsonb_object_agg(d,names),'{}'::jsonb),coalesce(jsonb_object_agg(d,ids),'{}'::jsonb) from by_day
 $sql$,s) into available,selectable using p_tenant_id,p_start_date,p_end_date,allowed;
 return jsonb_build_object('leave','[]'::jsonb,'available',available,'selectable',selectable)
   || platform_private.member_optional_working_staff(p_tenant_id,s,p_start_date,p_end_date,allowed);
end $fn$;
REVOKE ALL ON FUNCTION public.platform_member_optional_booking_date_technicians(uuid,uuid,date,date) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_member_optional_booking_date_technicians(uuid,uuid,date,date) TO service_role;
NOTIFY pgrst,'reload schema';

-- Date-card hours use the same authorized, non-suspended and bookable roster.
-- The merchant setting and other members retain the original projection.
CREATE FUNCTION public.platform_member_optional_booking_closed_dates(
 p_tenant_id uuid,p_member_id uuid,p_start_date date,p_end_date date
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $f$
DECLARE s text; allowed uuid[]; roster boolean; opens time; closes time; closing_minutes integer;
 summary jsonb; closed jsonb; day_hours jsonb; projection jsonb; has_staff boolean;
BEGIN
 IF p_start_date IS NULL OR p_end_date IS NULL OR NOT isfinite(p_start_date) OR NOT isfinite(p_end_date)
    OR p_end_date<p_start_date OR p_end_date-p_start_date>30 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 SELECT p.runtime_schema,p.allowed_ids INTO STRICT s,allowed FROM platform_private.member_optional_calendar_scope(p_tenant_id,p_member_id) p;
 EXECUTE format('select technician_hours_enabled from %I.booking_settings where id=1',s) INTO roster;
 IF roster IS DISTINCT FROM true THEN
  projection:=public.platform_member_optional_booking_date_technicians(p_tenant_id,p_member_id,p_start_date,p_end_date);
  -- Preserve the legacy meaning that no known roster does not prove every
  -- technician is on leave. An explicit restriction, however, is never widened.
  EXECUTE format($q$SELECT EXISTS(SELECT 1 FROM %1$I.booking_technicians k WHERE k.is_active
    AND NOT platform_private.member_booking_technician_suspended($1,k.id)
    AND EXISTS(SELECT 1 FROM %1$I.booking_services svc WHERE svc.is_active AND svc.deleted_at IS NULL
      AND svc.id<>'00000000-0000-4000-8000-000000000010' AND (k.allowed_service_ids IS NULL OR svc.id=ANY(k.allowed_service_ids))))$q$,s)
   INTO has_staff USING p_tenant_id;
  SELECT coalesce(jsonb_agg(d ORDER BY d),'[]'::jsonb) INTO closed
    FROM (SELECT p_start_date+i d FROM generate_series(0,p_end_date-p_start_date) i) days
    WHERE (allowed IS NOT NULL OR has_staff) AND jsonb_array_length(coalesce(projection->'selectable'->(d::text),'[]'::jsonb))=0;
  RETURN jsonb_build_object('primaryDates','[]'::jsonb,'allDates',closed);
 END IF;
 WITH eligible AS MATERIALIZED (
  SELECT t.technician_id FROM platform_private.member_optional_roster_day_staff(p_tenant_id,s,date '2000-01-01',date '2000-01-01',true,allowed) t
 ) SELECT min(platform_private.technician_early_open(date '2000-01-01',h.work_start_time,coalesce(h.early_booking_minutes,0))::time),max((extract(epoch from h.work_end_time)/60)::int+CASE WHEN h.work_end_time<h.work_start_time THEN 1440 ELSE 0 END)
  INTO opens,closing_minutes FROM platform_private.technician_schedules h
  WHERE h.tenant_id=p_tenant_id AND h.archived_at IS NULL AND h.technician_id IN(SELECT e.technician_id FROM eligible e);
 IF closing_minutes IS NOT NULL THEN closes:=time '00:00'+make_interval(mins=>closing_minutes%1440); END IF;
 summary:=jsonb_build_object('source','roster','startTime',left(opens::text,5),'endTime',left(closes::text,5),'endsNextDay',coalesce(closing_minutes>=1440,false));
 WITH staff AS MATERIALIZED (
   SELECT candidate.day,candidate.technician_id
     FROM platform_private.member_optional_roster_day_staff(p_tenant_id,s,p_start_date,p_end_date,false,allowed) candidate
 ), days AS (SELECT p_start_date+i d FROM generate_series(0,p_end_date-p_start_date) i),
 bounds AS (
   SELECT staff.day,
     min(CASE WHEN origin.anchor_date<staff.day THEN staff.day::timestamp ELSE origin.anchor_date+h.work_start_time END) opens,
     max(shift.closes) closes
   FROM staff JOIN platform_private.technician_schedules h ON h.tenant_id=p_tenant_id AND h.technician_id=staff.technician_id AND h.archived_at IS NULL
   CROSS JOIN generate_series(-1,0) previous(n)
   CROSS JOIN LATERAL (SELECT staff.day+previous.n AS anchor_date) origin
   CROSS JOIN LATERAL (SELECT (origin.anchor_date+CASE WHEN h.work_end_time<h.work_start_time THEN 1 ELSE 0 END)+h.work_end_time closes) shift
   WHERE shift.closes>staff.day::timestamp GROUP BY staff.day
 ) SELECT coalesce(jsonb_agg(days.d ORDER BY days.d) FILTER(WHERE b.day IS NULL),'[]'::jsonb),
        coalesce(jsonb_object_agg(b.day,jsonb_build_object('startTime',to_char(b.opens,'HH24:MI'),'endTime',to_char(b.closes,'HH24:MI'),'endsNextDay',b.closes::date>b.day)) FILTER(WHERE b.day IS NOT NULL),'{}'::jsonb)
  INTO closed,day_hours FROM days LEFT JOIN bounds b ON b.day=days.d;
 RETURN jsonb_build_object('primaryDates','[]'::jsonb,'allDates',closed,'rosterHours',summary,'hoursByDate',day_hours,
  'technicianLeaveMonthReady',platform_private.booking_technician_leave_month_ready(p_tenant_id,s,p_start_date));
END $f$;
REVOKE ALL ON FUNCTION public.platform_member_optional_booking_closed_dates(uuid,uuid,date,date) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_member_optional_booking_closed_dates(uuid,uuid,date,date) TO service_role;
NOTIFY pgrst,'reload schema';

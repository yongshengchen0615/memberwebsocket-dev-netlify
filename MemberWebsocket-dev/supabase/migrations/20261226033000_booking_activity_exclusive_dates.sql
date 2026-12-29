-- #505: the verified member's allowed roster and merchant's configured exclusive
-- set determine date eligibility. A single designation or an explicit
-- Member360 exemption retains the existing route. No user-supplied shop ID
-- or alternate member ID is accepted by the authenticated Edge request.
CREATE FUNCTION public.platform_member_exclusive_booking_dates(
 p_tenant_id uuid,p_member_id uuid,p_start_date date,p_end_date date
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE s text; allowed uuid[]; configured uuid[]; designated uuid[]; member_override boolean; member_found uuid;
 roster boolean; opens time; closes time; closing_minutes integer; summary jsonb; day_hours jsonb;
 raw_available jsonb; raw_selectable jsonb; available jsonb; selectable jsonb; working jsonb;
 working_names jsonb; working_ids jsonb; closed jsonb;
BEGIN
 IF p_start_date IS NULL OR p_end_date IS NULL OR NOT isfinite(p_start_date) OR NOT isfinite(p_end_date)
    OR p_end_date<p_start_date OR p_end_date-p_start_date>30 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 SELECT t.runtime_schema INTO s FROM platform_private.tenants t
 JOIN platform_private.admin_qualifications q ON q.applicant_line_user_id=t.owner_line_user_id AND q.status='approved'
 WHERE t.id=p_tenant_id AND t.status='active' AND coalesce(t.expires_at,'infinity')>statement_timestamp()
   AND t.features->>'booking'='true';
 IF s IS NULL OR s IS DISTINCT FROM ('business_'||replace(p_tenant_id::text,'-','')) THEN
  RAISE EXCEPTION 'MEMBER_PRIMARY_POLICY_CHANGED'; END IF;
 EXECUTE format('select id,booking_require_primary_technician,booking_allowed_technician_ids from %I.members where id=$1 and status=''active'' and membership_status=''active''',s)
  INTO member_found,member_override,allowed USING p_member_id;
 IF member_found IS DISTINCT FROM p_member_id OR member_found IS NULL THEN RAISE EXCEPTION 'MEMBER_PRIMARY_POLICY_CHANGED'; END IF;
 EXECUTE format('select primary_technician_ids,technician_hours_enabled from %I.booking_settings where id=1',s) INTO configured,roster;
 IF coalesce(cardinality(configured),0)<2 OR member_override IS FALSE THEN RETURN NULL; END IF;
 -- Even unrestricted membership projects only active, nonremoved, nonsuspended
 -- technicians in this exact shop. Keep permitted nonserving coworkers as
 -- clock-grid anchors, matching the existing verified optional algorithm.
 EXECUTE format($q$select coalesce(array_agg(k.id),'{}'::uuid[]) from %I.booking_technicians k
 WHERE k.is_active AND (to_jsonb(k)->>'removed_at') IS NULL
  AND NOT platform_private.member_booking_technician_suspended($1,k.id)
  AND ($2::uuid[] IS NULL OR k.id=ANY($2))$q$,s)
 INTO allowed USING p_tenant_id,allowed;
 SELECT coalesce(array_agg(v),'{}'::uuid[]) INTO designated FROM unnest(configured) v WHERE v=ANY(allowed);

 -- The existing optional-member roster algorithm already handles overnight
 -- windows, active services, nominal grid and tenant-scoped leave correctly.
 -- Its candidates are then narrowed to days with an eligible exclusive.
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
 $sql$,s) into raw_available,raw_selectable using p_tenant_id,p_start_date,p_end_date,allowed;
 SELECT coalesce(jsonb_object_agg(d.key,d.value),'{}'::jsonb),
        coalesce(jsonb_object_agg(d.key,raw_available->d.key),'{}'::jsonb)
 INTO selectable,available FROM jsonb_each(raw_selectable) d
 WHERE EXISTS(SELECT 1 FROM jsonb_array_elements_text(d.value) x(id) WHERE x.id::uuid=ANY(designated));
 working:=platform_private.member_optional_working_staff(p_tenant_id,s,p_start_date,p_end_date,allowed);
 SELECT coalesce(jsonb_object_agg(d.key,d.value),'{}'::jsonb),
        coalesce(jsonb_object_agg(d.key,working->'working'->d.key),'{}'::jsonb)
 INTO working_ids,working_names FROM jsonb_each(coalesce(working->'workingIds','{}'::jsonb)) d
 WHERE selectable ? d.key;
 SELECT coalesce(jsonb_agg(d ORDER BY d),'[]'::jsonb) INTO closed
 FROM (SELECT p_start_date+i d FROM generate_series(0,p_end_date-p_start_date) i) days
 WHERE NOT(selectable ? d::text);

 IF roster IS DISTINCT FROM true THEN
  RETURN jsonb_build_object('leave','[]'::jsonb,'available',available,'selectable',selectable,
   'working',working_names,'workingIds',working_ids,'primaryDates',closed,'allDates','[]'::jsonb);
 END IF;
 WITH eligible AS MATERIALIZED (
  SELECT t.technician_id FROM platform_private.member_optional_roster_day_staff(p_tenant_id,s,date '2000-01-01',date '2000-01-01',true,allowed) t
  WHERE t.technician_id=ANY(designated)
 ) SELECT min(platform_private.technician_early_open(date '2000-01-01',h.work_start_time,coalesce(h.early_booking_minutes,0))::time),
  max((extract(epoch from h.work_end_time)/60)::int+CASE WHEN h.work_end_time<h.work_start_time THEN 1440 ELSE 0 END)
 INTO opens,closing_minutes FROM platform_private.technician_schedules h
 WHERE h.tenant_id=p_tenant_id AND h.archived_at IS NULL AND h.technician_id IN(SELECT e.technician_id FROM eligible e);
 IF closing_minutes IS NOT NULL THEN closes:=time '00:00'+make_interval(mins=>closing_minutes%1440); END IF;
 summary:=jsonb_build_object('source','roster','startTime',left(opens::text,5),'endTime',left(closes::text,5),'endsNextDay',coalesce(closing_minutes>=1440,false));
 WITH staff AS MATERIALIZED (
  SELECT candidate.day,candidate.technician_id
   FROM platform_private.member_optional_roster_day_staff(p_tenant_id,s,p_start_date,p_end_date,false,allowed) candidate
  WHERE candidate.technician_id=ANY(designated)
 ), bounds AS (
  SELECT staff.day,min(CASE WHEN origin.anchor_date<staff.day THEN staff.day::timestamp ELSE origin.anchor_date+h.work_start_time END) opens,
   max(shift.closes) closes
  FROM staff JOIN platform_private.technician_schedules h ON h.tenant_id=p_tenant_id AND h.technician_id=staff.technician_id AND h.archived_at IS NULL
  CROSS JOIN generate_series(-1,0) previous(n)
  CROSS JOIN LATERAL (SELECT staff.day+previous.n AS anchor_date) origin
  CROSS JOIN LATERAL (SELECT (origin.anchor_date+CASE WHEN h.work_end_time<h.work_start_time THEN 1 ELSE 0 END)+h.work_end_time closes) shift
  WHERE shift.closes>staff.day::timestamp GROUP BY staff.day
 ) SELECT coalesce(jsonb_object_agg(b.day,jsonb_build_object('startTime',to_char(b.opens,'HH24:MI'),'endTime',to_char(b.closes,'HH24:MI'),'endsNextDay',b.closes::date>b.day)),'{}'::jsonb)
 INTO day_hours FROM bounds b WHERE selectable ? b.day::text;
 RETURN jsonb_build_object('leave','[]'::jsonb,'available',available,'selectable',selectable,
  'working',working_names,'workingIds',working_ids,'primaryDates',closed,'allDates','[]'::jsonb,
  'rosterHours',summary,'hoursByDate',day_hours,
  'technicianLeaveMonthReady',platform_private.booking_technician_leave_month_ready(p_tenant_id,s,p_start_date));
END;
$fn$;

-- Four-argument overloads keep the existing parallel edge call shape while
-- binding a verified member. Cached three-argument callers remain intact.
CREATE FUNCTION public.platform_member_booking_date_technicians(p_tenant_id uuid,p_member_id uuid,p_start_date date,p_end_date date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE v jsonb;
BEGIN
 v:=public.platform_member_exclusive_booking_dates(p_tenant_id,p_member_id,p_start_date,p_end_date);
 IF v IS NULL THEN RETURN public.platform_member_booking_date_technicians(p_tenant_id,p_start_date,p_end_date); END IF;
 RETURN jsonb_build_object('leave',v->'leave','available',v->'available','selectable',v->'selectable','working',v->'working','workingIds',v->'workingIds');
END;
$fn$;

CREATE FUNCTION public.platform_member_booking_technician_closed_dates(p_tenant_id uuid,p_member_id uuid,p_start_date date,p_end_date date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE v jsonb;
BEGIN
 v:=public.platform_member_exclusive_booking_dates(p_tenant_id,p_member_id,p_start_date,p_end_date);
 IF v IS NULL THEN RETURN public.platform_member_booking_technician_closed_dates(p_tenant_id,p_start_date,p_end_date); END IF;
 RETURN v-ARRAY['leave','available','selectable','working','workingIds'];
END;
$fn$;

REVOKE ALL ON FUNCTION public.platform_member_exclusive_booking_dates(uuid,uuid,date,date),
 public.platform_member_booking_date_technicians(uuid,uuid,date,date),
 public.platform_member_booking_technician_closed_dates(uuid,uuid,date,date) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_member_exclusive_booking_dates(uuid,uuid,date,date),
 public.platform_member_booking_date_technicians(uuid,uuid,date,date),
 public.platform_member_booking_technician_closed_dates(uuid,uuid,date,date) TO service_role;
NOTIFY pgrst,'reload schema';

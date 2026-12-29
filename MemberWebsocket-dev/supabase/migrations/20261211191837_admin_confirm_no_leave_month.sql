-- Admin-only confirmation reuses the authorized technician availability
-- mutation, its per-technician transaction lock and version check.
create function platform_private.admin_technician_confirm_no_leave_month(
 t platform_private.tenants,tech_id uuid,input jsonb
) returns void language plpgsql security invoker set search_path='' as $f$
declare
 today date:=(statement_timestamp() at time zone 'Asia/Taipei')::date;
 first_day date; next_month date; active_schedule uuid; roster_active boolean; changed integer;
begin
 if t.runtime_schema is distinct from ('business_'||replace(t.id::text,'-',''))
  or coalesce(input->>'month','') !~ '^[0-9]{4}-(0[1-9]|1[012])$'
  or jsonb_typeof(input->'confirmed') is distinct from 'boolean'
  or input-array['month','confirmed','expectedVersion']<>'{}'::jsonb
 then raise exception 'PLATFORM_INVALID_INPUT';end if;
 begin first_day:=((input->>'month')||'-01')::date;
 exception when datetime_field_overflow or invalid_datetime_format then raise exception 'PLATFORM_INVALID_INPUT';end;
 if first_day<date_trunc('month',today::timestamp)::date or first_day>today+730
 then raise exception 'PLATFORM_INVALID_INPUT';end if;
 next_month:=(first_day+interval '1 month')::date;
 execute format('select k.is_active from %I.booking_technicians k
  where k.id=$1 and to_jsonb(k)->>''removed_at'' is null',t.runtime_schema)
 into roster_active using tech_id;
 select h.id into active_schedule from platform_private.technician_schedules h
  where h.tenant_id=t.id and h.technician_id=tech_id and h.archived_at is null;
 if roster_active is distinct from true or active_schedule is null then raise exception 'TECHNICIAN_UNAVAILABLE';end if;
 if input->'confirmed'='true'::jsonb then
  if exists(select 1 from platform_private.technician_vacations v
   where v.tenant_id=t.id and v.technician_id=tech_id and v.archived_at is null
     and v.start_date<next_month and v.end_date>=first_day)
  then raise exception 'TECHNICIAN_VACATION_OVERLAP';end if;
  insert into platform_private.technician_no_leave_months(schedule_id,month_start)
   values(active_schedule,first_day) on conflict do nothing;
 else
  delete from platform_private.technician_no_leave_months
   where schedule_id=active_schedule and month_start=first_day;
 end if;
 get diagnostics changed=row_count;
 if changed>0 then
  execute format('select %I.emit_realtime_invalidation($1,$2)',t.runtime_schema)
   using array['member','admin']::text[],'booking.technician.availability.changed'::text;
 end if;
end $f$;
revoke all on function platform_private.admin_technician_confirm_no_leave_month(platform_private.tenants,uuid,jsonb) from public,anon,authenticated;
grant execute on function platform_private.admin_technician_confirm_no_leave_month(platform_private.tenants,uuid,jsonb) to service_role;

do $patch$
declare d text;
begin
 d:=pg_get_functiondef('platform_private.technician_availability_state(platform_private.tenants,uuid,boolean)'::regprocedure);
 d:=platform_private.booking_roster_replace_once(d,
  'return jsonb_build_object(''schedule'',hrs,''vacations'',vacations);',
  $state$return jsonb_build_object('schedule',hrs,'vacations',vacations) ||
   case when include_notes then '{}'::jsonb else jsonb_build_object('noLeaveMonths',(
    select coalesce(jsonb_agg(to_char(m.month_start,'YYYY-MM') order by m.month_start),'[]'::jsonb)
    from platform_private.technician_schedules h
     join platform_private.technician_no_leave_months m on m.schedule_id=h.id
    where h.tenant_id=t.id and h.technician_id=tech_id and h.archived_at is null
     and m.month_start>=date_trunc('month',now_local)::date
   )) end;$state$);
 execute d;
end $patch$;

-- The ordinary merchant route keeps its existing tenant authorization.
do $operator_patch$
declare d text;
begin
 d:=pg_get_functiondef('public.platform_admin_technician_availability(text,uuid,timestamptz,uuid,text,jsonb)'::regprocedure);
 d:=platform_private.booking_roster_replace_once(d,
  $actions$'get','schedule.save','vacation.add','vacation.save','vacation.remove'$actions$,
  $actions$'get','schedule.save','vacation.add','vacation.save','vacation.remove','vacation.month-confirm'$actions$);
 d:=platform_private.booking_roster_replace_once(d,
  $anchor$if p_action='vacation.save' and (p_body ? 'addDates' or p_body ? 'removeDates') then$anchor$,
  $hook$if p_action='vacation.month-confirm' then
   perform platform_private.admin_technician_confirm_no_leave_month(t,p_technician_id,p_body);
  elsif p_action='vacation.save' and (p_body ? 'addDates' or p_body ? 'removeDates') then$hook$);
 execute d;
end $operator_patch$;
notify pgrst,'reload schema';

-- The native root route keeps its own scoped workbench authorization. Closed
-- merchants still cannot write this live monthly declaration.
do $root_patch$
declare d text;
begin
 d:=pg_get_functiondef('public.platform_root_native_technician_availability(text,text,text,uuid,jsonb)'::regprocedure);
 d:=platform_private.booking_roster_replace_once(d,
  $before$'vacation.add','vacation.remove','vacation.discard-draft')$before$,
  $after$'vacation.add','vacation.remove','vacation.discard-draft','vacation.month-confirm')$after$);
 d:=platform_private.booking_roster_replace_once(d,
  $before$IF p_action='vacation.save' AND (p_input ? 'addDates' OR p_input ? 'removeDates') THEN$before$,
  $after$IF p_action='vacation.month-confirm' THEN
     PERFORM platform_private.admin_technician_confirm_no_leave_month(t,p_technician,p_input);
   ELSIF p_action='vacation.save' AND (p_input ? 'addDates' OR p_input ? 'removeDates') THEN$after$);
 execute d;
end $root_patch$;
notify pgrst,'reload schema';

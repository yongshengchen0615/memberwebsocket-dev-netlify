-- Early availability is opt-in per technician and confined to the same
-- calendar day. Gap and closing allowances are separate per-technician values.
-- Neither setting moves the roster grid or removes leave.
alter table platform_private.technician_schedules
 add column early_booking_minutes smallint not null default 0
 check (early_booking_minutes between 0 and 180),
 add column booking_buffer_minutes smallint check (booking_buffer_minutes between 0 and 120),
 add column max_end_overrun_minutes smallint check (max_end_overrun_minutes between 0 and 180);

create function platform_private.technician_early_open(p_day date,p_open time,p_early integer)
returns timestamp language sql immutable strict set search_path='' as $fn$
 select greatest(p_day::timestamp,p_day+p_open-make_interval(mins=>least(180,greatest(0,p_early))))
$fn$;

create function platform_private.technician_shift_contains(
 p_start timestamp,p_end timestamp,p_open time,p_close time,p_early integer,p_overrun integer
) returns boolean language sql immutable set search_path='' as $fn$
 select case when (coalesce(p_early,0)=0 and coalesce(p_overrun,0)=0) or p_open is null or p_close is null
   then platform_private.technician_shift_contains(p_start,p_end,p_open,p_close)
   else exists(select 1 from (values (p_start::date),(p_start::date-1)) d(day)
    cross join lateral (select d.day+p_close+case when p_close<p_open then interval '1 day' else interval '0 days' end nominal_close) w
    where p_start>=platform_private.technician_early_open(d.day,p_open,coalesce(p_early,0))
     and p_start<w.nominal_close
     and p_end<=w.nominal_close+make_interval(mins=>coalesce(p_overrun,0)))
   end
$fn$;

create function platform_private.booking_roster_start_on_grid(
 p_start timestamp,p_open time,p_close time,p_step integer,p_early integer
) returns boolean language sql immutable strict set search_path='' as $fn$
 select coalesce(p_step between 5 and 120 and p_step%5=0 and p_open<>p_close
  and extract(second from p_open)=0 and extract(minute from p_open)::int%5=0
  and exists(select 1 from (values (p_start::date),(p_start::date-1)) d(day)
   where p_start>=platform_private.technician_early_open(d.day,p_open,p_early)
    and p_start<d.day+p_close+case when p_close<p_open then interval '1 day' else interval '0 days' end
    and mod(extract(epoch from (p_start-(d.day+p_open))),nullif(p_step*60::numeric,0))=0
  ),false)
$fn$;

revoke all on function platform_private.technician_early_open(date,time,integer),
 platform_private.technician_shift_contains(timestamp,timestamp,time,time,integer,integer),
 platform_private.booking_roster_start_on_grid(timestamp,time,time,integer,integer) from public,anon,authenticated;
grant execute on function platform_private.technician_early_open(date,time,integer),
 platform_private.technician_shift_contains(timestamp,timestamp,time,time,integer,integer),
 platform_private.booking_roster_start_on_grid(timestamp,time,time,integer,integer) to service_role;

-- Preserve the deployed authorization, conflict scan, read shape and write
-- fence; only add the early-opening parameter to the existing authorities.
create function platform_private.technician_early_replace(definition text,from_text text,to_text text)
returns text language plpgsql immutable strict set search_path='' as $fn$
begin
 if strpos(definition,from_text)=0 then raise exception 'TECHNICIAN_EARLY_BOOKING_CONTRACT';end if;
 return replace(definition,from_text,to_text);
end $fn$;

do $early$
declare d text; phone_fence text;
begin
 select pg_get_functiondef('platform_private.technician_availability_write_by_authority(platform_private.tenants,uuid,text,jsonb,boolean)'::regprocedure)
  into strict d;
 d:=platform_private.technician_early_replace(d,'v_id uuid; now_local','v_id uuid; v_early integer; v_buffer integer; v_overrun integer; v_uses_roster boolean; now_local');
 d:=platform_private.technician_early_replace(d,
  'v_open:=(p_body->>''workStartTime'')::time;v_close:=(p_body->>''workEndTime'')::time;',
  $save$v_open:=(p_body->>'workStartTime')::time;v_close:=(p_body->>'workEndTime')::time;
   -- Only the technician changes their own early option. Old clients and
   -- manager schedule edits preserve it under the same availability lock.
   select h.early_booking_minutes,h.booking_buffer_minutes,h.max_end_overrun_minutes into v_early,v_buffer,v_overrun
    from platform_private.technician_schedules h where h.tenant_id=t.id and h.technician_id=tech_id and h.archived_at is null;
   v_early:=coalesce(v_early,0);
   if not p_admin and p_body ? 'earlyBookingMinutes' then
    if jsonb_typeof(p_body->'earlyBookingMinutes') is distinct from 'number'
      or coalesce(p_body->>'earlyBookingMinutes','') !~ '^(0|[1-9][0-9]{0,2})$'
     then raise exception 'PLATFORM_INVALID_INPUT';end if;
    v_early:=(p_body->>'earlyBookingMinutes')::integer;
    if v_early>180 then raise exception 'PLATFORM_INVALID_INPUT';end if;
   end if;
   if not p_admin and p_body ? 'bookingBufferMinutes' then
    if jsonb_typeof(p_body->'bookingBufferMinutes') is distinct from 'number'
      or coalesce(p_body->>'bookingBufferMinutes','') !~ '^(0|[1-9][0-9]{0,2})$'
     then raise exception 'PLATFORM_INVALID_INPUT';end if;
    v_buffer:=(p_body->>'bookingBufferMinutes')::integer;
    if v_buffer>120 then raise exception 'PLATFORM_INVALID_INPUT';end if;
   end if;
   if not p_admin and p_body ? 'maxEndOverrunMinutes' then
    if jsonb_typeof(p_body->'maxEndOverrunMinutes') is distinct from 'number'
      or coalesce(p_body->>'maxEndOverrunMinutes','') !~ '^(0|[1-9][0-9]{0,2})$'
     then raise exception 'PLATFORM_INVALID_INPUT';end if;
    v_overrun:=(p_body->>'maxEndOverrunMinutes')::integer;
    if v_overrun>180 then raise exception 'PLATFORM_INVALID_INPUT';end if;
   end if;
   -- Preferences are retained in legacy mode, but cannot widen eligibility
   -- or allow a schedule change that conflicts with an existing appointment.
   execute format('select technician_hours_enabled from %I.booking_settings where id=1',t.runtime_schema)
    into v_uses_roster;$save$);
 d:=platform_private.technician_early_replace(d,
  'technician_shift_contains(b.start_at,b.end_at,$3,$4))',
  'technician_shift_contains(b.start_at,b.end_at,$3,$4,$5,$6))');
 d:=platform_private.technician_early_replace(d,'using tech_id,now_local,v_open,v_close;',
  'using tech_id,now_local,v_open,v_close,case when v_uses_roster then v_early else 0 end,case when v_uses_roster then v_overrun else 0 end;');
 d:=platform_private.technician_early_replace(d,
  'technician_schedules(tenant_id,technician_id,work_start_time,work_end_time)',
  'technician_schedules(tenant_id,technician_id,work_start_time,work_end_time,early_booking_minutes,booking_buffer_minutes,max_end_overrun_minutes)');
 d:=platform_private.technician_early_replace(d,'values(t.id,tech_id,v_open,v_close) on conflict',
  'values(t.id,tech_id,v_open,v_close,v_early,v_buffer,v_overrun) on conflict');
 d:=platform_private.technician_early_replace(d,
  'set work_start_time=excluded.work_start_time,work_end_time=excluded.work_end_time;',
  'set work_start_time=excluded.work_start_time,work_end_time=excluded.work_end_time,early_booking_minutes=excluded.early_booking_minutes,booking_buffer_minutes=excluded.booking_buffer_minutes,max_end_overrun_minutes=excluded.max_end_overrun_minutes;');
 execute d;

 select pg_get_functiondef('platform_private.technician_availability_state(platform_private.tenants,uuid,boolean)'::regprocedure)
  into strict d;
 d:=platform_private.technician_early_replace(d,
  $time$'workEndTime',to_char(h.work_end_time,'HH24:MI'))$time$,
  $time$'workEndTime',to_char(h.work_end_time,'HH24:MI'),'earlyBookingMinutes',h.early_booking_minutes,'bookingBufferMinutes',h.booking_buffer_minutes,'maxEndOverrunMinutes',coalesce(h.max_end_overrun_minutes,0))$time$);
 d:=platform_private.technician_early_replace(d,
  $time$''workEndTime'',to_char(work_end_time,''HH24:MI''))$time$,
  $time$''workEndTime'',to_char(work_end_time,''HH24:MI''),''earlyBookingMinutes'',0,''bookingBufferMinutes'',coalesce((to_jsonb(booking_settings)->>''slot_buffer_minutes'')::integer,0),''maxEndOverrunMinutes'',0)$time$);
 d:=platform_private.technician_early_replace(d,'  if hrs is null then',
  $state$  if hrs is not null and hrs->'bookingBufferMinutes'='null'::jsonb then
   execute format('select $1 || jsonb_build_object(''bookingBufferMinutes'',coalesce((to_jsonb(booking_settings)->>''slot_buffer_minutes'')::integer,0)) from %I.booking_settings where id=1',t.runtime_schema)
    into hrs using hrs;
  end if;
  if hrs is null then$state$);
 execute d;

 select pg_get_functiondef('public.platform_technician_booking_availability(uuid,uuid[],date)'::regprocedure) into strict d;
 d:=platform_private.technician_early_replace(d,
  $time$'workEndTime',to_char(h.work_end_time,'HH24:MI'))$time$,
  $time$'workEndTime',to_char(h.work_end_time,'HH24:MI'),'earlyBookingMinutes',h.early_booking_minutes,'bookingBufferMinutes',h.booking_buffer_minutes,'maxEndOverrunMinutes',coalesce(h.max_end_overrun_minutes,0))$time$);
 execute d;

 select pg_get_functiondef('platform_private.technician_booking_guard()'::regprocedure) into strict d;
 d:=platform_private.technician_early_replace(d,
  'v_tech uuid; v_start timestamp; v_end timestamp;',
  'v_tech uuid; v_start timestamp; v_end timestamp; v_uses_roster boolean;');
 d:=platform_private.technician_early_replace(d,
  'if not platform_private.technician_shift_contains(v_start,v_end,h.work_start_time,h.work_end_time)',
  $guard$execute format('select technician_hours_enabled from %I.booking_settings where id=1',tg_table_schema)
  into v_uses_roster;
 -- Keep the ordinary shift and legacy merchant-wide clock when roster mode
 -- is disabled, including tenants that previously saved personal preferences.
 if not platform_private.technician_shift_contains(v_start,v_end,h.work_start_time,h.work_end_time,
  case when v_uses_roster then h.early_booking_minutes else 0 end,
  case when v_uses_roster then h.max_end_overrun_minutes else 0 end)$guard$);
 execute d;

 select pg_get_functiondef('platform_private.booking_roster_candidate_plan(uuid,timestamp,jsonb,uuid,integer,uuid[],boolean,integer)'::regprocedure)
  into strict d;
 d:=platform_private.technician_early_replace(d,
  'select t.id,t.gender,t.allowed_service_ids,h.work_start_time,h.work_end_time',
  'select t.id,t.gender,t.allowed_service_ids,h.work_start_time,h.work_end_time,h.early_booking_minutes,h.booking_buffer_minutes,h.max_end_overrun_minutes');
 d:=platform_private.technician_early_replace(d,
  'technician_shift_contains($2,clock.ends,t.work_start_time,t.work_end_time)',
  'technician_shift_contains($2,clock.ends,t.work_start_time,t.work_end_time,t.early_booking_minutes,t.max_end_overrun_minutes)');
 d:=platform_private.technician_early_replace(d,
  't.work_start_time,t.work_end_time)',
  't.work_start_time,t.work_end_time,t.early_booking_minutes,t.max_end_overrun_minutes)');
 d:=platform_private.technician_early_replace(d,
  'booking_roster_start_on_grid($2,t.work_start_time,t.work_end_time,cfg.slot_interval_minutes)',
  'booking_roster_start_on_grid($2,t.work_start_time,t.work_end_time,cfg.slot_interval_minutes,t.early_booking_minutes)');
 d:=platform_private.technician_early_replace(d,'x.anchor+t.work_start_time',
  'platform_private.technician_early_open(x.anchor,t.work_start_time,t.early_booking_minutes)');
 d:=platform_private.technician_early_replace(d,
  'least((x.d+1)::timestamp,(x.anchor+case when t.work_end_time<t.work_start_time then 1 else 0 end)+t.work_end_time) ends',
  $span$least((x.d+1)::timestamp,(x.anchor+case when t.work_end_time<t.work_start_time then 1 else 0 end)+t.work_end_time+
    case when $2<(x.anchor+case when t.work_end_time<t.work_start_time then 1 else 0 end)+t.work_end_time
      then make_interval(mins=>coalesce(t.max_end_overrun_minutes,0)) else interval '0 minutes' end) ends$span$);
 -- Keep the upcoming bookings and reserved parent overlap checks tied to the
 -- buffer of the candidate assignee, not a different technician on the roster.
 d:=platform_private.technician_early_replace(d,'make_interval(mins=>$5)',
  'make_interval(mins=>coalesce(t.booking_buffer_minutes,$5))');
 d:=platform_private.technician_early_replace(d,'make_interval(mins=>$5+',
  'make_interval(mins=>coalesce(t.booking_buffer_minutes,$5)+');
 d:=platform_private.technician_early_replace(d,'make_interval(mins=>total.total_minutes+$5)',
  'make_interval(mins=>total.total_minutes+coalesce(t.booking_buffer_minutes,$5))');
 phone_fence:=substring(d from $pattern$and not exists \(\s*select 1 from %1\$I\.bookings b\s*cross join lateral \([\s\S]*?\) total[\s\S]*?b\.end_at>\$2-make_interval\(mins=>coalesce\(t\.booking_buffer_minutes,\$5\)\)\s*\)$pattern$);
 if phone_fence is null then raise exception 'TECHNICIAN_EARLY_BOOKING_PHONE_CONTRACT';end if;
 d:=platform_private.technician_early_replace(d,phone_fence,'');
 d:=platform_private.technician_early_replace(d,'   ), choices as (',phone_fence||E'\n   ), choices as (');
 execute d;

 select pg_get_functiondef('platform_private.booking_roster_lock_plan(uuid,timestamp,jsonb,uuid,boolean,integer)'::regprocedure)
  into strict d;
 d:=platform_private.technician_early_replace(d,'p_start+interval ''1439 minutes'',slot_buffer)',
  'p_start+interval ''1439 minutes'',greatest(slot_buffer,120))');
 execute d;

 select pg_get_functiondef('public.platform_booking_roster_hours_summary(uuid)'::regprocedure) into strict d;
 d:=platform_private.technician_early_replace(d,'select min(w.opens),',
  'select min(platform_private.technician_early_open(date ''2000-01-01'',w.opens,coalesce(h.early_booking_minutes,0))::time),');
 d:=platform_private.technician_early_replace(d,
  'from platform_private.merchant_booking_shift_windows(p_tenant_id,s,p) w;',
  'from platform_private.merchant_booking_shift_windows(p_tenant_id,s,p) w left join platform_private.technician_schedules h
    on h.tenant_id=p_tenant_id and h.technician_id=w.technician_id and h.archived_at is null;');
 execute d;

 -- The member date and name projection uses the same common clock as the
 -- slot planner. Move the lower eligibility bound, not the grid's phase
 -- (its nominal opening) or nominal closing. Overrun creates no start.
 select pg_get_functiondef('platform_private.merchant_bookable_roster_day_staff(uuid,text,date,date,boolean)'::regprocedure) into strict d;
 d:=platform_private.technician_early_replace(d,'h.work_end_time staff_close,',
  'h.work_end_time staff_close,h.early_booking_minutes,');
 d:=platform_private.technician_early_replace(d,'shift.opens,shift.closes,k.can_serve,',
  'shift.opens,shift.closes,shift.grid_origin,k.can_serve,');
 d:=platform_private.technician_early_replace(d,'select anchor.d+k.staff_open opens,',
  'select platform_private.technician_early_open(anchor.d,k.staff_open,k.early_booking_minutes) opens,anchor.d+k.staff_open grid_origin,');
 d:=platform_private.technician_early_replace(d,'provider.opens+make_interval(mins=>cfg.step*ceil(',
  'provider.grid_origin+make_interval(mins=>cfg.step*ceil(');
 d:=platform_private.technician_early_replace(d,'overlap.lower_bound-provider.opens',
  'overlap.lower_bound-provider.grid_origin');
 execute d;
end $early$;

drop function platform_private.technician_early_replace(text,text,text);
notify pgrst,'reload schema';

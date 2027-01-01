-- #452. Additive changes only. Existing date-specific policies and approved
-- vacations remain intact. A shift is its exact pair of local work times,
-- not any schedule overlapping those hours. The key date is the day of leave.
create function platform_private.technician_leave_through(today date, months integer)
returns date language sql immutable strict set search_path='' as $fn$
 select (date_trunc('month',today::timestamp)+make_interval(months=>months+1))::date - 1
$fn$;

-- Preserve the legacy bound for uncapped policies. Month 24 includes its
-- last day even across a leap year. The policy check below enforces shorter
-- windows for additions and still allows removal after a policy change.
create function platform_private.technician_leave_absolute_horizon(tid uuid,today date)
returns date language sql stable set search_path='' as $fn$
 select greatest(today+730,(platform_private.technician_leave_public_state(tid)->>'latestDate')::date)
$fn$;

create function platform_private.technician_leave_roster(t platform_private.tenants)
returns table (id uuid,opens time,closes time) language plpgsql stable set search_path='' as $fn$
begin
 if t.runtime_schema is distinct from 'business_'||replace(t.id::text,'-','')
 then raise exception 'TECHNICIAN_UNAVAILABLE';end if;
 return query execute format($query$
   select k.id,coalesce(h.work_start_time,case when not cfg.technician_hours_enabled then cfg.work_start_time end),
    coalesce(h.work_end_time,case when not cfg.technician_hours_enabled then cfg.work_end_time end)
   from %1$I.booking_technicians k cross join %1$I.booking_settings cfg
   left join platform_private.technician_schedules h
    on h.tenant_id=$1 and h.technician_id=k.id and h.archived_at is null
   where cfg.id=1 and k.is_active and k.removed_at is null
 $query$,t.runtime_schema) using t.id;
end $fn$;

create function platform_private.technician_leave_shifts(t platform_private.tenants)
returns jsonb language sql stable set search_path='' as $fn$
 select coalesce(jsonb_agg(jsonb_build_object('startTime',to_char(opens,'HH24:MI'),
   'endTime',to_char(closes,'HH24:MI')) order by opens,closes),'[]'::jsonb)
 from (select distinct opens,closes from platform_private.technician_leave_roster(t)
       where opens<>closes) hours
$fn$;

-- Only expose the caller's applicable shift. The hours returned in the
-- schedule editor can be form defaults even when no shift is assigned.
create function platform_private.technician_leave_profile(t platform_private.tenants,tech uuid)
returns jsonb language sql stable set search_path='' as $fn$
 with inputs as (
   select platform_private.technician_leave_policy_read(t.id) as policy,
     (select jsonb_build_object('startTime',to_char(opens,'HH24:MI'),'endTime',to_char(closes,'HH24:MI'))
      from platform_private.technician_leave_roster(t) where id=tech and opens<>closes) as shift
 )
 select (policy-'quotas'-'shiftQuotas')
     ||platform_private.technician_leave_public_state(t.id)
     ||jsonb_build_object('revision',coalesce((select version from platform_private.technician_self_leave_policies
          where tenant_id=t.id),0),'shift',shift,'shiftQuotas',
       coalesce((select jsonb_agg(q) from jsonb_array_elements(policy->'shiftQuotas') q
         where q @> shift),'[]'::jsonb))
 from inputs
$fn$;

-- Notify the private store topic only on a committed policy change.
-- Browser sessions cannot subscribe to the topic or receive database rows.
create function platform_private.technician_leave_policy_changed()
returns trigger language plpgsql security definer set search_path='' set lock_timeout='40ms' as $fn$
declare tid uuid;
begin
 if tg_op='DELETE' then tid:=old.tenant_id;else tid:=new.tenant_id;end if;
 begin
  perform realtime.send('{}'::jsonb,'invalidate',
   'technician-leave:'||encode(sha256(convert_to(tid::text,'UTF8')),'hex'),true);
 exception when others then
  -- A missing or busy transport must never roll back the actual setting.
  -- Reconnection reads the active revision again after subscribing.
  raise log 'TECHNICIAN_LEAVE_BROADCAST_SKIPPED';
 end;
 return null;
end $fn$;
revoke all on function platform_private.technician_leave_policy_changed() from public,anon,authenticated,service_role;
create trigger technician_leave_policy_changed after insert or update of policy,version or delete
 on platform_private.technician_self_leave_policies for each row
 execute function platform_private.technician_leave_policy_changed();

-- Keep the previous window and legacy quota contract. Do not synthesize
-- one shift rule from possibly different daily limits.
alter function platform_private.technician_leave_validate_policy(jsonb)
 rename to technician_leave_validate_legacy;
create function platform_private.technician_leave_validate_policy(p jsonb)
returns void language plpgsql immutable set search_path='' as $fn$
declare q jsonb; seen text[]:='{}'; k text;
begin
 perform platform_private.technician_leave_validate_legacy(p-'shiftQuotas');
 if not (p ? 'shiftQuotas') then return;end if;
 if jsonb_typeof(p->'shiftQuotas') is distinct from 'array'
 then raise exception 'TECHNICIAN_LEAVE_INVALID_POLICY';end if;
 if jsonb_array_length(p->'shiftQuotas')>128 then raise exception 'TECHNICIAN_LEAVE_INVALID_POLICY';end if;
 for q in select value from jsonb_array_elements(p->'shiftQuotas') loop
  if jsonb_typeof(q) is distinct from 'object' or q-array['startTime','endTime','maxPeople']<>'{}'::jsonb
    or coalesce(q->>'startTime','') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
    or coalesce(q->>'endTime','') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
    or q->>'startTime'=q->>'endTime' or jsonb_typeof(q->'maxPeople') is distinct from 'number'
    or coalesce(q->>'maxPeople','') !~ '^(0|[1-9][0-9]{0,2})$'
  then raise exception 'TECHNICIAN_LEAVE_INVALID_POLICY';end if;
  k:=(q->>'startTime')||'/'||(q->>'endTime');
  if k=any(seen) then raise exception 'TECHNICIAN_LEAVE_INVALID_POLICY';end if;
  seen:=array_append(seen,k);
 end loop;
end $fn$;

-- Run inside the merchant lock for all three settings writers. A stored
-- shift may disappear from the roster; allow it to survive unchanged.
create function platform_private.guard_technician_leave_shifts()
returns trigger language plpgsql set search_path='' as $fn$
declare t platform_private.tenants; shifts jsonb; q jsonb;
begin
 if tg_op='UPDATE' and old.policy ? 'shiftQuotas' and not (new.policy ? 'shiftQuotas')
 then raise exception 'PLATFORM_CONFLICT';end if;
 if not (new.policy ? 'shiftQuotas') then return new;end if;
 perform platform_private.technician_leave_validate_policy(new.policy);
 if tg_op='UPDATE' and old.policy->'quotas' is distinct from new.policy->'quotas'
 then raise exception 'TECHNICIAN_LEAVE_INVALID_POLICY';end if;
 select * into strict t from platform_private.tenants where id=new.tenant_id;
 shifts:=platform_private.technician_leave_shifts(t);
 for q in select value from jsonb_array_elements(new.policy->'shiftQuotas') loop
  if not (shifts @> jsonb_build_array(q-'maxPeople'))
    and not (tg_op='UPDATE' and coalesce(old.policy->'shiftQuotas','[]') @> jsonb_build_array(q))
  then raise exception 'TECHNICIAN_LEAVE_INVALID_POLICY';end if;
 end loop;
 return new;
end $fn$;
create trigger validate_technician_leave_shifts after insert or update on platform_private.technician_self_leave_policies
 for each row execute function platform_private.guard_technician_leave_shifts();

-- Both the calendar and the write path use the same exact-shift counts.
-- For a schedule change, check only existing leave that joins a new group.
create function platform_private.technician_full_shift_dates(t platform_private.tenants, tech uuid,
 first_day date, last_day date, new_open time default null, new_close time default null)
returns table (day_off date) language plpgsql stable set search_path='' as $fn$
declare policy jsonb:=platform_private.technician_leave_policy_read(t.id);
begin
 if not (policy->>'enabled')::boolean or coalesce(jsonb_array_length(policy->'shiftQuotas'),0)=0 then return;end if;
 return query
 with roster as materialized (select * from platform_private.technician_leave_roster(t)),
 own as (
  select coalesce(new_open,opens) as starts,coalesce(new_close,closes) as ends
  from roster where id=tech and (new_open is null or (opens,closes) is distinct from (new_open,new_close))
 ), rules as (
  select own.*,(q->>'maxPeople')::int as quota
  from own join lateral jsonb_array_elements(policy->'shiftQuotas') q
    on (q->>'startTime')::time=starts and (q->>'endTime')::time=ends
 ), days as (
  select d::date as dt from generate_series(first_day::timestamp,last_day::timestamp,interval '1 day') d
  union
  select d::date from platform_private.technician_vacations v
   cross join lateral generate_series(greatest(v.start_date,first_day)::timestamp,v.end_date::timestamp,interval '1 day') d
   where new_open is not null and v.tenant_id=t.id and v.technician_id=tech and v.archived_at is null and v.end_date>=first_day
 )
 select d.dt from days d cross join rules r
 where (select count(distinct k.id) from roster k
        join platform_private.technician_vacations v on v.tenant_id=t.id and v.technician_id=k.id
         and v.archived_at is null and d.dt between v.start_date and v.end_date
        where k.id<>tech and k.opens=r.starts and k.closes=r.ends)>=r.quota;
end $fn$;

create function platform_private.technician_leave_day_state(t platform_private.tenants,tech uuid,month_start date)
returns jsonb language plpgsql stable set search_path='' as $fn$
declare stop_at date:=(month_start+interval '1 month')::date; busy jsonb; full_days jsonb;
begin
 if t.runtime_schema is distinct from 'business_'||replace(t.id::text,'-','')
 then raise exception 'TECHNICIAN_UNAVAILABLE';end if;
 -- Do not expose historical assignments preceding the authorized pairing.
 month_start:=greatest(month_start,(clock_timestamp() at time zone 'Asia/Taipei')::date);
 if month_start>=stop_at then return '{"blockedDates":[],"fullDates":[]}'::jsonb;end if;
 -- Only days, never another participant's identity or an unapproved
 -- booking's details. Half-open service intervals include overnight work.
 execute format($q$
   with assigned as (
    select b.start_at,b.end_at from %1$I.bookings b where b.technician_id=$1
     and b.status in ('pending','confirmed') and b.party_size=1 and b.start_at<$3 and b.end_at>$2
     and not exists(select 1 from %1$I.booking_participant_reservations r
         where r.booking_id=b.id and r.technician_id=b.technician_id and r.is_active and r.start_at=b.start_at)
    union all
    select start_at,end_at from %1$I.booking_participant_reservations
     where technician_id=$1 and is_active and start_at<$3 and end_at>$2
   )
   select coalesce(jsonb_agg(distinct d::date order by d::date),'[]'::jsonb) from assigned b
    cross join lateral generate_series(date_trunc('day',greatest(b.start_at,$2)),
     least(b.end_at,$3)-interval '1 microsecond',interval '1 day') d
 $q$,t.runtime_schema) into busy using tech,month_start::timestamp,stop_at::timestamp;
 select coalesce(jsonb_agg(day_off order by day_off),'[]'::jsonb) into full_days
  from platform_private.technician_full_shift_dates(t,tech,month_start,stop_at-1);
 return jsonb_build_object('blockedDates',busy,'fullDates',full_days);
end $fn$;

-- One outstanding opportunity tied to the current approved pairing, not a
-- counter of available uses. Keep a monotone revision to reject delayed saves.
create table platform_private.technician_leave_exceptions(
 tenant_id uuid not null references platform_private.tenants(id) on delete cascade,
 technician_id uuid not null,
 application_id uuid not null,
 application_version integer not null,
 revision integer not null check (revision>0),
 granted_at timestamptz not null,
 used_at timestamptz,
 primary key(tenant_id,technician_id)
);
alter table platform_private.technician_leave_exceptions enable row level security;
revoke all on platform_private.technician_leave_exceptions from public,anon,authenticated,service_role;

create function platform_private.technician_leave_exception_state(tid uuid,tech uuid)
returns jsonb language sql stable security definer set search_path='' as $fn$
 select jsonb_build_object('temporaryEditVersion',coalesce(e.revision,0),
   'temporaryEditOpen',coalesce(a.id=e.application_id and a.version=e.application_version and e.used_at is null,false),
   'canGrantTemporaryEdit',a.id is not null)
 from (values(1)) as x(i)
 left join platform_private.technician_leave_exceptions e on e.tenant_id=tid and e.technician_id=tech
 left join platform_private.technician_applications a
   on a.tenant_id=tid and a.technician_id=tech and a.status='approved'
$fn$;

create function platform_private.technician_grant_leave_exception(t platform_private.tenants,tech uuid,actor text,input jsonb)
returns void language plpgsql security definer set search_path='' as $fn$
declare a platform_private.technician_applications; state jsonb; rev integer;
begin
 if jsonb_typeof(input->'temporaryEditVersion') is distinct from 'number'
    or coalesce(input->>'temporaryEditVersion','') !~ '^(0|[1-9][0-9]{0,8})$'
 then raise exception 'PLATFORM_INVALID_INPUT';end if;
 select * into a from platform_private.technician_applications
  where tenant_id=t.id and technician_id=tech and status='approved' for share;
 if not found then raise exception 'TECHNICIAN_LINK_REQUIRED';end if;
 state:=platform_private.technician_leave_exception_state(t.id,tech);
 if state->'temporaryEditOpen'='true'::jsonb
   or state->'temporaryEditVersion' is distinct from input->'temporaryEditVersion'
 then raise exception 'PLATFORM_CONFLICT';end if;
 insert into platform_private.technician_leave_exceptions as e
   (tenant_id,technician_id,application_id,application_version,revision,granted_at)
 values(t.id,tech,a.id,a.version,1,clock_timestamp())
 on conflict(tenant_id,technician_id) do update set
   application_id=excluded.application_id,application_version=excluded.application_version,
   revision=e.revision+1,granted_at=excluded.granted_at,used_at=null
 returning revision into rev;
 insert into platform_private.audit_events(actor,tenant_id,action,detail)
  values(actor,t.id,'TECHNICIAN_TEMPORARY_LEAVE_GRANTED',jsonb_build_object('technicianId',tech,'revision',rev));
end $fn$;

create function platform_private.technician_consume_leave_exception(tid uuid,tech uuid,actor text,input jsonb)
returns void language plpgsql security definer set search_path='' as $fn$
declare state jsonb;
begin
 state:=platform_private.technician_leave_exception_state(tid,tech);
 if input ? 'temporaryEditVersion' and state->'temporaryEditVersion' is distinct from input->'temporaryEditVersion'
 then raise exception 'PLATFORM_CONFLICT';end if;
 if state->'temporaryEditOpen'='true'::jsonb then
   if state->'temporaryEditVersion' is distinct from input->'temporaryEditVersion'
   then raise exception 'PLATFORM_CONFLICT';end if;
   update platform_private.technician_leave_exceptions set used_at=clock_timestamp(),revision=revision+1
    where tenant_id=tid and technician_id=tech and used_at is null and revision=(state->>'temporaryEditVersion')::int;
   if not found then raise exception 'PLATFORM_CONFLICT';end if;
   insert into platform_private.audit_events(actor,tenant_id,action,detail)
    values(actor,tid,'TECHNICIAN_TEMPORARY_LEAVE_USED',
      jsonb_build_object('technicianId',tech,'revision',state->'temporaryEditVersion'));
 end if;
end $fn$;

-- This path accepts no work hours, vacation list or global settings from
-- the caller. Reuse the locked schedule writer and its live booking check.
create function platform_private.set_technician_booking_parameters(t platform_private.tenants,
 tech uuid,input jsonb,current_schedule jsonb)
returns void language plpgsql set search_path='' as $fn$
begin
 if input-array['earlyBookingMinutes','bookingBufferMinutes','maxEndOverrunMinutes','expectedVersion']<>'{}'::jsonb
    or not (input ? 'maxEndOverrunMinutes')
    or current_schedule->>'workStartTime' is null or current_schedule->>'workEndTime' is null
 then raise exception 'PLATFORM_INVALID_INPUT';end if;
 -- A parameter-only operator must never create or restore a work shift.
 if not exists(select 1 from platform_private.technician_schedules
   where tenant_id=t.id and technician_id=tech and archived_at is null)
 then raise exception 'TECHNICIAN_SCHEDULE_REQUIRED';end if;
 -- The read model resolves NULL to the current shop default. Do not
 -- persist that derived value when the form retains inheritance.
 if not (input ? 'bookingBufferMinutes') and exists(
   select 1 from platform_private.technician_schedules where tenant_id=t.id
    and technician_id=tech and archived_at is null and booking_buffer_minutes is not null)
 then raise exception 'PLATFORM_INVALID_INPUT';end if;
 perform platform_private.technician_availability_write_by_authority(t,tech,'schedule.save',
   (current_schedule-'bookingBufferMinutes')||(input-'expectedVersion'),false);
end $fn$;

create function platform_private.technician_parameter_grant(actor text,t platform_private.tenants,issued timestamptz)
returns boolean language plpgsql stable security definer set search_path='' as $fn$
declare grants jsonb;
begin
 if actor=t.owner_line_user_id then
   select m.action_grants into grants from platform_private.merchant_owner_permissions m
     where m.tenant_id=t.id and m.owner_line_user_id=actor and m.feature_grants->'booking'='true'::jsonb;
 else
   grants:=public.platform_operator_authorization(actor,t.id,issued)->'_actionGrants';
 end if;
 return coalesce(grants ? 'booking.technician-parameters',false);
end $fn$;

-- Give a parameter-only operator only the booking fields and lock token.
-- Roster grants alone still cannot see or change the added controls.
create function platform_private.technician_admin_schedule_view(tid uuid,tech uuid,payload jsonb,
 token text,may_schedule boolean,may_parameters boolean,setup jsonb)
returns jsonb language plpgsql stable set search_path='' as $fn$
declare result jsonb;
begin
 result:=jsonb_build_object('version',token,'canEditParameters',may_parameters);
 if not may_schedule and may_parameters then
   return result||jsonb_build_object('inheritsBookingBuffer',payload->'inheritsBookingBuffer',
    'schedule',jsonb_build_object(
    'earlyBookingMinutes',payload#>'{schedule,earlyBookingMinutes}',
    'bookingBufferMinutes',payload#>'{schedule,bookingBufferMinutes}',
    'maxEndOverrunMinutes',payload#>'{schedule,maxEndOverrunMinutes}'));
 end if;
 if not may_parameters then
   payload:=(payload-'inheritsBookingBuffer')#-'{schedule,earlyBookingMinutes}'#-'{schedule,bookingBufferMinutes}'#-'{schedule,maxEndOverrunMinutes}';
 end if;
 return result||payload||jsonb_build_object('profileSetup',setup)
   ||case when may_schedule then platform_private.technician_leave_exception_state(tid,tech)
     ||jsonb_build_object('vacationHorizon',platform_private.technician_leave_absolute_horizon(tid,
       (statement_timestamp() at time zone 'Asia/Taipei')::date)) else '{}'::jsonb end;
end $fn$;

-- Protect new internal routines even where the database's default privileges
-- still grant function execution to public.
do $grants$
declare f regprocedure;
begin
 foreach f in array array[
  'platform_private.technician_leave_through(date,integer)'::regprocedure,
  'platform_private.technician_leave_absolute_horizon(uuid,date)'::regprocedure,
  'platform_private.technician_leave_roster(platform_private.tenants)'::regprocedure,
  'platform_private.technician_leave_shifts(platform_private.tenants)'::regprocedure,
  'platform_private.technician_leave_profile(platform_private.tenants,uuid)'::regprocedure,
  'platform_private.technician_leave_validate_policy(jsonb)'::regprocedure,
  'platform_private.guard_technician_leave_shifts()'::regprocedure,
  'platform_private.technician_full_shift_dates(platform_private.tenants,uuid,date,date,time,time)'::regprocedure,
  'platform_private.technician_leave_day_state(platform_private.tenants,uuid,date)'::regprocedure,
  'platform_private.technician_leave_exception_state(uuid,uuid)'::regprocedure,
  'platform_private.technician_grant_leave_exception(platform_private.tenants,uuid,text,jsonb)'::regprocedure,
  'platform_private.technician_consume_leave_exception(uuid,uuid,text,jsonb)'::regprocedure,
  'platform_private.set_technician_booking_parameters(platform_private.tenants,uuid,jsonb,jsonb)'::regprocedure,
  'platform_private.technician_parameter_grant(text,platform_private.tenants,timestamptz)'::regprocedure,
  'platform_private.technician_admin_schedule_view(uuid,uuid,jsonb,text,boolean,boolean,jsonb)'::regprocedure
 ] loop
   execute format('revoke all on function %s from public,anon,authenticated',f);
   execute format('grant execute on function %s to service_role',f);
 end loop;
end $grants$;

-- Patch the current audited RPCs rather than diverging copies of their
-- authorization, booking, approval and session checks. Abort on drift.
do $patch$
declare r record; d text; needle text; n integer;
begin
 for r in select * from (values
 ('platform_private.technician_availability_state(platform_private.tenants,uuid,boolean)',
  $a$declare hrs jsonb;$a$,
  $b$declare hrs jsonb; inherited boolean:=false;$b$),
 ('platform_private.technician_availability_state(platform_private.tenants,uuid,boolean)',
  $a$if hrs is not null and hrs->'bookingBufferMinutes'='null'::jsonb then$a$,
  $b$if hrs is not null and hrs->'bookingBufferMinutes'='null'::jsonb then
   inherited:=true;$b$),
 ('platform_private.technician_availability_state(platform_private.tenants,uuid,boolean)',
  $a$return jsonb_build_object('schedule',hrs,'vacations',vacations)$a$,
  $b$return jsonb_build_object('schedule',hrs,'vacations',vacations,'inheritsBookingBuffer',inherited)$b$),
 -- Include the roster binding in the internal technician snapshot used
 -- for optimistic concurrency. The public response projects only the
 -- schedule, vacations and opaque version. Admin versions are unchanged.
 ('platform_private.technician_availability_state(platform_private.tenants,uuid,boolean)',
  $a$case when include_notes then '{}'::jsonb else jsonb_build_object('noLeaveMonths',$a$,
  $b$case when include_notes then jsonb_build_object('binding',jsonb_build_array(t.id,tech_id))
    else jsonb_build_object('noLeaveMonths',$b$),
 ('platform_private.apply_admin_technician_setup(platform_private.tenants,uuid,jsonb)',
  $a$ PERFORM platform_private.technician_availability_write_by_authority(t,tech,'schedule.save',setup,true);
 IF jsonb_array_length(setup->'vacationDates')+jsonb_array_length(removals)>0 THEN
  snapshot:=platform_private.technician_availability_state(t,tech,false);
  PERFORM platform_private.technician_availability_edit_dates(t,tech,jsonb_build_object(
   'expectedVersion',encode(sha256(convert_to(snapshot::text,'UTF8')),'hex'),
   'addDates',setup->'vacationDates','removeDates',removals),true);
 END IF;$a$,
  $b$ -- Check the final shift against retained days only. An invalid addition
 -- still rolls the removal and shift back in this same transaction.
 IF jsonb_array_length(removals)>0 THEN
  IF EXISTS(SELECT value FROM jsonb_array_elements(removals)
    INTERSECT SELECT value FROM jsonb_array_elements(setup->'vacationDates'))
  THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
  PERFORM platform_private.technician_availability_edit_dates(t,tech,jsonb_build_object(
   'expectedVersion',setup->'expectedVersion','addDates','[]'::jsonb,'removeDates',removals),true);
 END IF;
 PERFORM platform_private.technician_availability_write_by_authority(t,tech,'schedule.save',setup,true);
 IF jsonb_array_length(setup->'vacationDates')>0 THEN
  snapshot:=platform_private.technician_availability_state(t,tech,false);
  PERFORM platform_private.technician_availability_edit_dates(t,tech,jsonb_build_object(
   'expectedVersion',encode(sha256(convert_to(snapshot::text,'UTF8')),'hex'),
   'addDates',setup->'vacationDates','removeDates','[]'::jsonb),true);
 END IF;$b$),
 ('platform_private.technician_leave_public_state(uuid)',
  $a$least(n::date+730,(n::date+make_interval(months=>(p->>'maxMonths')::int))::date)$a$,
  $b$platform_private.technician_leave_through(n::date,(p->>'maxMonths')::int)$b$),
 ('platform_private.technician_leave_policy_check(platform_private.tenants,uuid,date,date,time,time)',
  $a$least(n::date+730,(n::date+make_interval(months=>(p->>'maxMonths')::int))::date)$a$,
  $b$platform_private.technician_leave_through(n::date,(p->>'maxMonths')::int)$b$),
 ('public.platform_admin_technician_availability(text,uuid,timestamptz,uuid,text,jsonb)',
  $a$d>today+730$a$,
  $b$d>platform_private.technician_leave_absolute_horizon(t.id,today)$b$),
 ('public.platform_root_native_technician_availability(text,text,text,uuid,jsonb)',
  $a$d>today+730$a$,
  $b$d>platform_private.technician_leave_absolute_horizon(t.id,today)$b$),
 ('platform_private.technician_availability_write_by_authority(platform_private.tenants,uuid,text,jsonb,boolean)',
  $a$if not p_admin and p_body ? 'earlyBookingMinutes' then$a$,
  $b$if p_admin and p_body ?| array['earlyBookingMinutes','bookingBufferMinutes','maxEndOverrunMinutes']
    then raise exception 'PLATFORM_INVALID_INPUT';end if;
   if not p_admin and p_body ? 'earlyBookingMinutes' then$b$),
 ('platform_private.technician_availability_write_by_authority(platform_private.tenants,uuid,text,jsonb,boolean)',
  $a$v_start>now_local::date+730$a$,
  $b$v_start>platform_private.technician_leave_absolute_horizon(t.id,now_local::date)$b$),
 ('platform_private.technician_availability_edit_dates(platform_private.tenants,uuid,jsonb,boolean)',
  $a$day_value>today+730$a$,
  $b$(operation='addDates' and day_value>platform_private.technician_leave_absolute_horizon(t.id,today))$b$),
 ('public.platform_technician_vacations_add_batch(uuid,text,text,timestamptz,jsonb)',
  $a$day_value>today+730$a$,
  $b$day_value>platform_private.technician_leave_absolute_horizon(p_tenant_id,today)$b$),
 ('platform_private.technician_availability_write_by_authority(platform_private.tenants,uuid,text,jsonb,boolean)',
  $a$   insert into platform_private.technician_schedules(tenant_id,technician_id,work_start_time,work_end_time$a$,
  $b$   if exists(select 1 from platform_private.technician_full_shift_dates(t,tech_id,now_local::date,null,v_open,v_close))
   then raise exception 'TECHNICIAN_SCHEDULE_LEAVE_QUOTA_EXCEEDED';end if;
   insert into platform_private.technician_schedules(tenant_id,technician_id,work_start_time,work_end_time$b$),
 ('platform_private.technician_availability_write_by_authority(platform_private.tenants,uuid,text,jsonb,boolean)',
  $a$   if not p_admin then perform platform_private.technician_leave_policy_check(t,tech_id,v_start,v_end);end if;$a$,
  $b$   if not p_admin then perform platform_private.technician_leave_policy_check(t,tech_id,v_start,v_end);end if;
   if exists(select 1 from platform_private.technician_full_shift_dates(t,tech_id,v_start,v_end))
   then raise exception 'TECHNICIAN_LEAVE_QUOTA_EXCEEDED';end if;$b$),
 ('platform_private.technician_availability_edit_dates(platform_private.tenants,uuid,jsonb,boolean)',
  $a$if not p_admin and existing.source<>'technician' then$a$,
  $b$if not p_admin and existing.source<>'technician'
    and not (existing.source='admin' and platform_private.technician_leave_exception_state(t.id,tech_id) @> jsonb_build_object(
      'temporaryEditOpen',true,'temporaryEditVersion',p_body->'temporaryEditVersion')) then$b$),
 ('public.platform_technician_request(uuid,text,text,timestamptz,text,jsonb)',
  $a$  if p_action='vacation.edit' then$a$,
  $b$  perform pg_advisory_xact_lock(hashtextextended('technician:availability:'||t.id::text||':'||tech_id::text,0));
  projection:=platform_private.technician_availability_state(t,tech_id);
  if p_action='schedule.save' and p_body ? 'expectedVersion'
    and p_body->>'expectedVersion' is distinct from encode(sha256(convert_to(projection::text,'UTF8')),'hex')
  then raise exception 'PLATFORM_CONFLICT';end if;
  if p_action='vacation.edit' then$b$),
 ('public.platform_technician_request(uuid,text,text,timestamptz,text,jsonb)',
  $a$   perform platform_private.technician_availability_write(t,tech_id,p_action,p_body);
  end if;$a$,
  $b$   perform platform_private.technician_availability_write(t,tech_id,p_action,p_body);
  end if;
  if p_action like 'vacation.%' and projection->'vacations' is distinct from
     platform_private.technician_availability_state(t,tech_id)->'vacations' then
    perform platform_private.technician_consume_leave_exception(t.id,tech_id,p_actor,p_body);
  end if;$b$),
 ('public.platform_technician_request(uuid,text,text,timestamptz,text,jsonb)',
  $a$then platform_private.technician_leave_public_state(t.id) end$a$,
  $b$then platform_private.technician_leave_profile(t,tech_id)
      ||platform_private.technician_leave_exception_state(t.id,tech_id) end$b$),
 ('public.platform_technician_booking_workspace(uuid,text,text,timestamptz,text,jsonb)',
  $a$return platform_private.technician_booking_month(s,app.technician_id,app.booking_access_started_at,(p_body->>'month')::date);$a$,
  $b$return platform_private.technician_booking_month(s,app.technician_id,app.booking_access_started_at,(p_body->>'month')::date)
    ||platform_private.technician_leave_day_state(t,app.technician_id,(p_body->>'month')::date);$b$),
 ('public.platform_admin_technician_leave_policy(text,uuid,timestamptz,text,jsonb)',
  $a$'canSave',may_write,'policy'$a$,
  $b$'canSave',may_write,'shifts',platform_private.technician_leave_shifts(t),'policy'$b$),
 ('public.platform_root_native_technician_availability(text,text,text,uuid,jsonb)',
  $a$'canSave',true,'policy'$a$,
  $b$'canSave',true,'shifts',platform_private.technician_leave_shifts(t),'policy'$b$),
 ('platform_private.root_closed_technician_leave_policy(platform_private.tenants,text,timestamptz,text,jsonb)',
  $a$'pendingActivation',true,$a$,
  $b$'pendingActivation',true,'shifts',platform_private.technician_leave_shifts(t),$b$),
 ('public.platform_root_merchant_settings_leave_save(text,text,timestamptz,integer,uuid,text,jsonb)',
  $a$'version',v,'policy',settings$a$,
  $b$'version',v,'shifts',platform_private.technician_leave_shifts(t),'policy',settings$b$),
 ('public.platform_root_merchant_settings_get(text,text,timestamptz,text)',
  $a$'technicianLeave',leave_settings,$a$,
  $b$'technicianLeave',case when leave_settings is not null then leave_settings||
      jsonb_build_object('shifts',platform_private.technician_leave_shifts(t)) end,$b$),
 ('public.platform_admin_technician_availability(text,uuid,timestamptz,uuid,text,jsonb)',
  $a$declare t platform_private.tenants; present boolean;$a$,
  $b$declare can_parameters boolean; may_roster boolean; t platform_private.tenants; present boolean;$b$),
 ('public.platform_admin_technician_availability(text,uuid,timestamptz,uuid,text,jsonb)',
  $a$'vacation.remove','vacation.month-confirm')$a$,
  $b$'vacation.remove','vacation.month-confirm','parameters.save','vacation.grant')$b$),
 ('public.platform_admin_technician_availability(text,uuid,timestamptz,uuid,text,jsonb)',
  $a$if p_action<>'get' and not platform_private.merchant_owner_permission_allows($a$,
  $b$if p_action not in ('get','parameters.save') and not platform_private.merchant_owner_permission_allows($b$),
 ('public.platform_admin_technician_availability(text,uuid,timestamptz,uuid,text,jsonb)',
  $a$ perform platform_private.require_operator_action(p_actor,p_tenant_id,p_issued_at,case when p_action<>'get' then 'booking.roster' end);$a$,
  $b$ can_parameters:=platform_private.technician_parameter_grant(p_actor,t,p_issued_at);
 may_roster:=case when p_actor=t.owner_line_user_id then
   platform_private.merchant_owner_permission_allows(p_actor,t.id,array['booking'],array['booking.roster'])
  else coalesce(public.platform_operator_authorization(p_actor,t.id,p_issued_at)->'_actionGrants' ? 'booking.roster',true) end;
 if p_action='parameters.save' then
   if not can_parameters then raise exception 'BUSINESS_FORBIDDEN';end if;
   perform platform_private.require_operator_action(p_actor,t.id,p_issued_at,'booking.technician-parameters');
 elsif p_action<>'get' then
   perform platform_private.require_operator_action(p_actor,t.id,p_issued_at,'booking.roster');
 end if;$b$),
 ('public.platform_admin_technician_availability(text,uuid,timestamptz,uuid,text,jsonb)',
  $a$  if p_action='vacation.month-confirm' then$a$,
  $b$  if p_action='parameters.save' then
   perform platform_private.set_technician_booking_parameters(t,p_technician_id,p_body,payload->'schedule');
  elsif p_action='vacation.grant' then
   perform platform_private.technician_grant_leave_exception(t,p_technician_id,p_actor,p_body);
  elsif p_action='vacation.month-confirm' then$b$),
 ('public.platform_admin_technician_availability(text,uuid,timestamptz,uuid,text,jsonb)',
  $a$return payload||jsonb_build_object('version',fingerprint,'profileSetup',platform_private.admin_technician_setup_state(t,p_technician_id));$a$,
  $b$return platform_private.technician_admin_schedule_view(t.id,p_technician_id,payload,fingerprint,
  may_roster,can_parameters,platform_private.admin_technician_setup_state(t,p_technician_id));$b$),
 ('public.platform_root_native_technician_availability(text,text,text,uuid,jsonb)',
  $a$'vacation.discard-draft','vacation.month-confirm')$a$,
  $b$'vacation.discard-draft','vacation.month-confirm','parameters.save','vacation.grant')$b$),
 ('public.platform_root_native_technician_availability(text,text,text,uuid,jsonb)',
  $a$   IF p_action='vacation.month-confirm' THEN$a$,
  $b$   IF p_action='parameters.save' THEN
     PERFORM platform_private.set_technician_booking_parameters(t,p_technician,p_input,payload->'schedule');
   ELSIF p_action='vacation.grant' THEN
     PERFORM platform_private.technician_grant_leave_exception(t,p_technician,actor,p_input);
   ELSIF p_action='vacation.month-confirm' THEN$b$),
 ('public.platform_root_native_technician_availability(text,text,text,uuid,jsonb)',
  $a$RETURN payload||jsonb_build_object('version',fingerprint,'profileSetup',platform_private.admin_technician_setup_state(t,p_technician));$a$,
  $b$RETURN platform_private.technician_admin_schedule_view(t.id,p_technician,payload,fingerprint,true,true,
   platform_private.admin_technician_setup_state(t,p_technician));$b$),
 ('public.platform_root_merchant_technician_schedule(text,text,timestamptz,text,uuid,text,jsonb)',
  $a$('list','get','schedule.save','vacation.save')$a$,
  $b$('list','get','schedule.save','vacation.save','parameters.save','vacation.grant')$b$),
 ('public.platform_root_merchant_technician_schedule(text,text,timestamptz,text,uuid,text,jsonb)',
  $a$    IF p_command='schedule.save' THEN$a$,
  $b$    IF p_command='parameters.save' THEN
       PERFORM platform_private.set_technician_booking_parameters(t,p_technician,p_body,state->'schedule');
    ELSIF p_command='vacation.grant' THEN
       PERFORM platform_private.technician_grant_leave_exception(t,p_technician,p_actor,p_body);
    ELSIF p_command='schedule.save' THEN$b$),
 ('public.platform_root_merchant_technician_schedule(text,text,timestamptz,text,uuid,text,jsonb)',
  $a$RETURN state||jsonb_build_object('business',t.slug,'technicianId',p_technician,'version',v);$a$,
  $b$RETURN state||jsonb_build_object('business',t.slug,'technicianId',p_technician,'version',v,'canEditParameters',true,
      'vacationHorizon',platform_private.technician_leave_absolute_horizon(t.id,
       (statement_timestamp() at time zone 'Asia/Taipei')::date))
   ||platform_private.technician_leave_exception_state(t.id,p_technician);$b$)
 ) as changes(sig,before_sql,after_sql) loop
   d:=pg_get_functiondef(r.sig::regprocedure);
   if length(d)-length(replace(d,r.before_sql,''))<>length(r.before_sql)
    then raise exception 'TECHNICIAN_CALENDAR_CONTRACT_CHANGED: % %',r.sig,r.before_sql;end if;
   execute replace(d,r.before_sql,r.after_sql);
 end loop;

 -- A null action list remains a legacy grant, not an opt-in to the new right.
 needle:='''booking.technician-profile'',''booking.technician-services''';
 for r in select unnest(array[
   'public.platform_root_review_merchant_operator(text,uuid,text,integer,text,jsonb)',
   'public.platform_root_save_merchant_owner_permissions(text,uuid,text,integer,jsonb,jsonb)']) as sig loop
   d:=pg_get_functiondef(r.sig::regprocedure);
   n:=(length(d)-length(replace(d,needle,'')))/length(needle);
   if n<>2 then raise exception 'TECHNICIAN_PARAMETER_GRANT_DRIFT: %',r.sig;end if;
   execute replace(d,needle,needle||',''booking.technician-parameters''');
 end loop;
end $patch$;
notify pgrst,'reload schema';

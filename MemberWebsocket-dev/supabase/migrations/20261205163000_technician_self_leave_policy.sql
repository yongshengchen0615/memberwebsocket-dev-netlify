-- Self-service leave policy belongs to one approved merchant. No configured
-- policy means the old unrestricted behavior. Admin-entered leave is not
-- constrained by these self-service rules and still counts against quotas.
create table platform_private.technician_self_leave_policies(
 tenant_id uuid primary key references platform_private.tenants(id) on delete cascade,
 version integer not null check(version>=1),
 policy jsonb not null check(jsonb_typeof(policy)='object')
);
alter table platform_private.technician_self_leave_policies enable row level security;
revoke all on platform_private.technician_self_leave_policies from public,anon,authenticated,service_role;
grant select on platform_private.technician_self_leave_policies to service_role;

create function platform_private.technician_leave_policy_default()
returns jsonb language sql immutable set search_path='' as $fn$
 select '{"enabled":false,"restrictWindows":false,"windows":[],"maxMonths":null,"quotas":[]}'::jsonb
$fn$;

create function platform_private.technician_leave_validate_policy(p jsonb)
returns void language plpgsql immutable set search_path='' as $fn$
declare w jsonb;q jsonb;s timestamp;e timestamp;dt date; a time;b time;
begin
 if jsonb_typeof(p) is distinct from 'object'
   or p-array['enabled','restrictWindows','windows','maxMonths','quotas']<>'{}'::jsonb
   or jsonb_typeof(p->'enabled') is distinct from 'boolean'
   or jsonb_typeof(p->'restrictWindows') is distinct from 'boolean'
   or jsonb_typeof(p->'windows') is distinct from 'array'
   or jsonb_typeof(p->'quotas') is distinct from 'array'
   or not (p ? 'maxMonths') then raise exception 'TECHNICIAN_LEAVE_INVALID_POLICY';end if;
 if jsonb_array_length(p->'windows')>32 or jsonb_array_length(p->'quotas')>32
    or (p->'maxMonths'<>'null'::jsonb and
        (jsonb_typeof(p->'maxMonths')<>'number' or coalesce(p->>'maxMonths','') !~ '^([1-9]|1[0-9]|2[0-4])$'))
 then raise exception 'TECHNICIAN_LEAVE_INVALID_POLICY';end if;
 for w in select value from jsonb_array_elements(p->'windows') loop
  if jsonb_typeof(w) is distinct from 'object' or w-array['opensAt','closesAt']<>'{}'::jsonb
   or coalesce(w->>'opensAt','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T([01][0-9]|2[0-3]):[0-5][0-9]$'
   or coalesce(w->>'closesAt','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T([01][0-9]|2[0-3]):[0-5][0-9]$'
  then raise exception 'TECHNICIAN_LEAVE_INVALID_POLICY';end if;
  s:=(w->>'opensAt')::timestamp;e:=(w->>'closesAt')::timestamp;
  if s>=e then raise exception 'TECHNICIAN_LEAVE_INVALID_POLICY';end if;
 end loop;
 for q in select value from jsonb_array_elements(p->'quotas') loop
  if jsonb_typeof(q) is distinct from 'object' or q-array['date','startTime','endTime','maxPeople']<>'{}'::jsonb
   or not(q ? 'date') or coalesce(q->>'startTime','') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
   or coalesce(q->>'endTime','') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
   or jsonb_typeof(q->'maxPeople') is distinct from 'number'
   or coalesce(q->>'maxPeople','') !~ '^([0-9]|[1-9][0-9]{1,2})$'
   or (q->'date'<>'null'::jsonb and coalesce(q->>'date','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$')
  then raise exception 'TECHNICIAN_LEAVE_INVALID_POLICY';end if;
  dt:=(q->>'date')::date;
  a:=(q->>'startTime')::time;b:=(q->>'endTime')::time;
  if b=time '00:00' then b:=time '24:00';end if;
  if a>=b then raise exception 'TECHNICIAN_LEAVE_INVALID_POLICY';end if;
 end loop;
exception when datetime_field_overflow or invalid_datetime_format then
 raise exception 'TECHNICIAN_LEAVE_INVALID_POLICY';
end $fn$;

create function platform_private.technician_leave_policy_read(tid uuid)
returns jsonb language sql stable set search_path='' as $fn$
 select coalesce((select p.policy from platform_private.technician_self_leave_policies p where tenant_id=tid),
   platform_private.technician_leave_policy_default())
$fn$;

create function platform_private.technician_leave_open(p jsonb, local_now timestamp)
returns boolean language sql immutable set search_path='' as $fn$
 select not coalesce((p->>'enabled')::boolean and (p->>'restrictWindows')::boolean,false)
 or exists(select 1 from jsonb_array_elements(p->'windows') w
   where local_now>=(w->>'opensAt')::timestamp and local_now<(w->>'closesAt')::timestamp)
$fn$;

create function platform_private.technician_leave_public_state(tid uuid)
returns jsonb language plpgsql stable set search_path='' as $fn$
declare p jsonb:=platform_private.technician_leave_policy_read(tid);
 n timestamp:=statement_timestamp() at time zone 'Asia/Taipei';
 opened boolean;
begin
 opened:=platform_private.technician_leave_open(p,n);
 return jsonb_build_object('editingOpen',opened,
 'latestDate',case when (p->>'enabled')::boolean and p->>'maxMonths' is not null then
   to_char(least(n::date+730,(n::date+make_interval(months=>(p->>'maxMonths')::int))::date),'YYYY-MM-DD') end,
 'nextOpening',case when not opened then (select min(w->>'opensAt') from jsonb_array_elements(p->'windows') w
    where (w->>'opensAt')::timestamp>n) end);
end $fn$;

-- All leave edits (including authorized admin overrides) and work-hour
-- changes use one merchant fence after their existing per-tech lock. The
-- settings save only takes the merchant fence, so lock order cannot invert.
create function platform_private.technician_leave_policy_lock(tid uuid)
returns void language sql volatile set search_path='' as $fn$
 select pg_advisory_xact_lock(hashtextextended('technician:leave-policy:'||tid::text,0))
$fn$;

-- Work intervals repeat daily; include any part of the prior night's shift.
create function platform_private.technician_leave_shift_overlaps(
 shift_open time, shift_close time, bucket_open time, bucket_close time
) returns boolean language sql immutable strict set search_path='' as $fn$
 select shift_open<>shift_close and
   ((shift_open<bucket_close and (shift_close>bucket_open or shift_close<shift_open))
      or (shift_close<shift_open and shift_close>bucket_open))
$fn$;

create function platform_private.technician_leave_policy_check(
 t platform_private.tenants, tech_id uuid, first_day date, last_day date,
 proposed_open time default null, proposed_close time default null
) returns void language plpgsql volatile set search_path='' as $fn$
declare p jsonb:=platform_private.technician_leave_policy_read(t.id);
 n timestamp:=clock_timestamp() at time zone 'Asia/Taipei'; full_bucket boolean;
 schedule_change boolean:=proposed_open is not null and proposed_close is not null;
begin
 if not (p->>'enabled')::boolean then return;end if;
 if not schedule_change then
  if not platform_private.technician_leave_open(p,n) then raise exception 'TECHNICIAN_LEAVE_WINDOW_CLOSED';end if;
  -- Removals may free a future leave outside a newly shortened horizon.
  if first_day is null or last_day is null then return;end if;
  if p->>'maxMonths' is not null and last_day>least(n::date+730,(n::date+make_interval(months=>(p->>'maxMonths')::int))::date)
  then raise exception 'TECHNICIAN_LEAVE_MONTH_LIMIT';end if;
 end if;
 if jsonb_array_length(p->'quotas')=0 then return;end if;
 if schedule_change and not exists(select 1 from platform_private.technician_vacations v
   where v.tenant_id=t.id and v.technician_id=tech_id and v.archived_at is null and v.end_date>=n::date)
 then return;end if;
 -- Compare real work hours (not early/late booking allowances). A shift
 -- crossing midnight counts where either its current or prior-day part
 -- overlaps the specified civil-day interval, using half-open bounds.
 execute format($q$
  with shifts as materialized (
   select k.id,coalesce(h.work_start_time,case when not coalesce((to_jsonb(cfg)->>'technician_hours_enabled')::boolean,false) then cfg.work_start_time end) as opens,
    coalesce(h.work_end_time,case when not coalesce((to_jsonb(cfg)->>'technician_hours_enabled')::boolean,false) then cfg.work_end_time end) as closes
   from %I.booking_technicians k cross join %I.booking_settings cfg
   left join platform_private.technician_schedules h on h.tenant_id=$1 and h.technician_id=k.id and h.archived_at is null
   where cfg.id=1 and k.is_active and to_jsonb(k)->>'removed_at' is null
  ), days as (
   select d::date leave_day from generate_series($3::date::timestamp,$4::date::timestamp,interval '1 day') d
   union
   select d::date from platform_private.technician_vacations v
    cross join lateral generate_series(greatest(v.start_date,$9::date)::timestamp,v.end_date::timestamp,interval '1 day') d
    where $6::boolean and v.tenant_id=$1 and v.technician_id=$2 and v.archived_at is null and v.end_date>=$9::date
  ), buckets as materialized (
   select d.leave_day,(q->>'startTime')::time opens,
    coalesce(nullif((q->>'endTime')::time,time '00:00'),time '24:00') closes,
    (q->>'maxPeople')::int quota
   from days d cross join lateral jsonb_array_elements($5) q
   where q->>'date' is null or (q->>'date')::date=d.leave_day
  )
  select exists(select 1 from buckets b
   where exists(select 1 from shifts s where s.id=$2 and
    case when $6 then
     platform_private.technician_leave_shift_overlaps($7,$8,b.opens,b.closes) and
      not coalesce(platform_private.technician_leave_shift_overlaps(s.opens,s.closes,b.opens,b.closes),false)
    else platform_private.technician_leave_shift_overlaps(s.opens,s.closes,b.opens,b.closes) end)
   and ($6 or not exists(select 1 from platform_private.technician_vacations v
      where v.tenant_id=$1 and v.technician_id=$2 and v.archived_at is null and b.leave_day between v.start_date and v.end_date))
   and (select count(distinct s.id) from shifts s where s.id<>$2
      and platform_private.technician_leave_shift_overlaps(s.opens,s.closes,b.opens,b.closes)
      and exists(select 1 from platform_private.technician_vacations v
       where v.tenant_id=$1 and v.technician_id=s.id and v.archived_at is null and b.leave_day between v.start_date and v.end_date))
    >=b.quota)
 $q$,t.runtime_schema,t.runtime_schema) into full_bucket
   using t.id,tech_id,first_day,last_day,p->'quotas',schedule_change,proposed_open,proposed_close,n::date;
 if full_bucket then
  if schedule_change then raise exception 'TECHNICIAN_SCHEDULE_LEAVE_QUOTA_EXCEEDED';end if;
  raise exception 'TECHNICIAN_LEAVE_QUOTA_EXCEEDED';
 end if;
end $fn$;

create function public.platform_admin_technician_leave_policy(
 p_actor text,p_tenant_id uuid,p_issued_at timestamptz,p_action text,p_body jsonb
) returns jsonb language plpgsql security definer set search_path='' as $fn$
declare t platform_private.tenants; v integer; settings jsonb; expected integer; effective jsonb; may_write boolean;
begin
 if p_action is null or p_action not in ('get','save') or jsonb_typeof(p_body) is distinct from 'object' then
  raise exception 'TECHNICIAN_LEAVE_INVALID_POLICY';end if;
 select * into t from platform_private.tenants where id=p_tenant_id for update;
 if not found then raise exception 'BUSINESS_FORBIDDEN';end if;
 if t.owner_line_user_id=p_actor then
  t:=platform_private.require_merchant_access(p_actor,p_tenant_id,p_issued_at);
  may_write:=true;
 else
  effective:=public.platform_operator_authorization(p_actor,p_tenant_id,p_issued_at);
  if effective->'booking' is distinct from 'true'::jsonb then
   raise exception 'BUSINESS_FORBIDDEN';end if;
  may_write:=not (effective ? '_actionGrants') or (effective->'_actionGrants' ? 'booking.roster');
  if p_action='save' then
   perform platform_private.require_operator_action(p_actor,p_tenant_id,p_issued_at,'booking.roster');
  end if;
 end if;
 if t.features->'booking' is distinct from 'true'::jsonb or t.features->'technician'='false'::jsonb
    or t.runtime_schema is distinct from ('business_'||replace(t.id::text,'-',''))
 then raise exception 'TECHNICIAN_UNAVAILABLE';end if;
 if p_action='save' then
  if p_body-array['version','policy']<>'{}'::jsonb or jsonb_typeof(p_body->'version') is distinct from 'number'
   or coalesce(p_body->>'version','') !~ '^(0|[1-9][0-9]{0,8})$' then raise exception 'TECHNICIAN_LEAVE_INVALID_POLICY';end if;
  expected:=(p_body->>'version')::int;settings:=p_body->'policy';
  perform platform_private.technician_leave_validate_policy(settings);
  perform platform_private.technician_leave_policy_lock(t.id);
  select version into v from platform_private.technician_self_leave_policies where tenant_id=t.id;
  if coalesce(v,0)<>expected then raise exception 'PLATFORM_CONFLICT';end if;
  insert into platform_private.technician_self_leave_policies(tenant_id,version,policy)
   values(t.id,expected+1,settings) on conflict(tenant_id) do update set version=excluded.version,policy=excluded.policy;
  insert into platform_private.audit_events(actor,tenant_id,action,detail)
   values(p_actor,t.id,'TECHNICIAN_SELF_LEAVE_POLICY_UPDATED',jsonb_build_object('version',expected+1,'enabled',settings->'enabled'));
 end if;
 select p.version,p.policy into v,settings from platform_private.technician_self_leave_policies p where p.tenant_id=t.id;
 return jsonb_build_object('version',coalesce(v,0),'canSave',may_write,'policy',coalesce(settings,platform_private.technician_leave_policy_default()));
end $fn$;

revoke all on function platform_private.technician_leave_policy_default(),platform_private.technician_leave_validate_policy(jsonb),
 platform_private.technician_leave_policy_read(uuid),platform_private.technician_leave_open(jsonb,timestamp),
 platform_private.technician_leave_public_state(uuid),platform_private.technician_leave_policy_lock(uuid),
 platform_private.technician_leave_shift_overlaps(time,time,time,time),
 platform_private.technician_leave_policy_check(platform_private.tenants,uuid,date,date,time,time),
 public.platform_admin_technician_leave_policy(text,uuid,timestamptz,text,jsonb) from public,anon,authenticated;
grant execute on function platform_private.technician_leave_policy_default(),platform_private.technician_leave_policy_read(uuid),
 platform_private.technician_leave_open(jsonb,timestamp),platform_private.technician_leave_public_state(uuid),
 platform_private.technician_leave_policy_lock(uuid),platform_private.technician_leave_shift_overlaps(time,time,time,time),
 platform_private.technician_leave_policy_check(platform_private.tenants,uuid,date,date,time,time),
 public.platform_admin_technician_leave_policy(text,uuid,timestamptz,text,jsonb) to service_role;

-- Fence all existing entry points: legacy add/remove and add batch delegate
-- to the writer; date-diff edit has its own removal path.
do $patch$
declare src text; target record;
begin
 for target in select * from (values
 ('platform_private.technician_availability_write_by_authority(platform_private.tenants,uuid,text,jsonb,boolean)',
  $old$ if p_action in ('schedule.save','vacation.add','vacation.remove') then$old$,
  $new$ perform platform_private.technician_leave_policy_lock(t.id);
 if p_action in ('schedule.save','vacation.add','vacation.remove') then$new$),
 ('platform_private.technician_availability_write_by_authority(platform_private.tenants,uuid,text,jsonb,boolean)',
  $old$   insert into platform_private.technician_schedules(tenant_id,technician_id,work_start_time,work_end_time$old$,
  $new$   if not p_admin then
    perform platform_private.technician_leave_policy_check(t,tech_id,null,null,v_open,v_close);
   end if;
   insert into platform_private.technician_schedules(tenant_id,technician_id,work_start_time,work_end_time$new$),
 ('platform_private.technician_availability_write_by_authority(platform_private.tenants,uuid,text,jsonb,boolean)',
  $old$   v_id:=(p_body->>'vacationId')::uuid;$old$,
  $new$   v_id:=(p_body->>'vacationId')::uuid;
   if not p_admin then perform platform_private.technician_leave_policy_check(t,tech_id,null,null);end if;$new$),
 ('platform_private.technician_availability_write_by_authority(platform_private.tenants,uuid,text,jsonb,boolean)',
  $old$    into v_conflict using tech_id,v_start::timestamp,(v_end+1)::timestamp;$old$,
  $new$    into v_conflict using tech_id,v_start::timestamp,(v_end+1)::timestamp;
   if not p_admin then perform platform_private.technician_leave_policy_check(t,tech_id,v_start,v_end);end if;$new$),
 ('platform_private.technician_availability_edit_dates(platform_private.tenants,uuid,jsonb,boolean)',
  $old$ snapshot:=platform_private.technician_availability_state(t,tech_id,not p_admin);$old$,
  $new$ perform platform_private.technician_leave_policy_lock(t.id);
 if not p_admin then perform platform_private.technician_leave_policy_check(t,tech_id,null,null);end if;
 snapshot:=platform_private.technician_availability_state(t,tech_id,not p_admin);$new$),
 ('public.platform_technician_request(uuid,text,text,timestamptz,text,jsonb)',
  $old$   'schedule',projection->'schedule','vacations',projection->'vacations',$old$,
  $new$   'schedule',projection->'schedule','vacations',projection->'vacations',
   'leavePolicy',case when tech_id is not null then platform_private.technician_leave_public_state(t.id) end,$new$)
 ) p(signature,old_source,new_source) loop
  src:=pg_get_functiondef(target.signature::regprocedure);
  if (length(src)-length(replace(src,target.old_source,'')))/length(target.old_source)<>1
   then raise exception 'TECHNICIAN_SELF_LEAVE_POLICY_DRIFT: %',target.signature;end if;
  execute replace(src,target.old_source,target.new_source);
 end loop;
end $patch$;
notify pgrst,'reload schema';

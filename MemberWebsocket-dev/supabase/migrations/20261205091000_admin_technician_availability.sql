-- A single set of scheduling and conflict rules for technician self-service
-- and authorized booking administrators. Management never needs a LINE binding.
create function platform_private.technician_availability_state(t platform_private.tenants,tech_id uuid,include_notes boolean default true)
returns jsonb language plpgsql stable security invoker set search_path='' as $fn$
declare hrs jsonb; vacations jsonb:='[]'::jsonb;
 now_local timestamp:=clock_timestamp() at time zone 'Asia/Taipei';
begin
 if tech_id is not null then
  select jsonb_build_object('workStartTime',to_char(h.work_start_time,'HH24:MI'),'workEndTime',to_char(h.work_end_time,'HH24:MI'))
   into hrs from platform_private.technician_schedules h where h.tenant_id=t.id and h.technician_id=tech_id and h.archived_at is null;
  if hrs is null then
   execute format('select jsonb_build_object(''workStartTime'',to_char(work_start_time,''HH24:MI''),
    ''workEndTime'',to_char(work_end_time,''HH24:MI'')) from %I.booking_settings where id=1',t.runtime_schema) into hrs;
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('id',v.id,'startDate',v.start_date,'endDate',v.end_date)
    ||case when include_notes then jsonb_build_object('reason',v.reason) else '{}'::jsonb end
    order by v.start_date,v.id),'[]'::jsonb) into vacations from platform_private.technician_vacations v
    where v.tenant_id=t.id and v.technician_id=tech_id and v.archived_at is null and v.end_date>=now_local::date;
 end if;
 return jsonb_build_object('schedule',hrs,'vacations',vacations);
end $fn$;

create function platform_private.technician_availability_write(
 t platform_private.tenants,tech_id uuid,p_action text,p_body jsonb
) returns void language plpgsql security invoker set search_path='' as $fn$
declare v_reason text; v_start date; v_end date; v_open time; v_close time; v_conflict boolean;
 v_id uuid; now_local timestamp:=clock_timestamp() at time zone 'Asia/Taipei';
begin
 if tech_id is null or t.runtime_schema is distinct from ('business_'||replace(t.id::text,'-',''))
 or p_action is null or p_action not in ('schedule.save','vacation.add','vacation.remove')
 or jsonb_typeof(p_body) is distinct from 'object' then raise exception 'PLATFORM_INVALID_INPUT';end if;
 perform pg_advisory_xact_lock(hashtextextended('technician:availability:'||t.id::text||':'||tech_id::text,0));
 if p_action in ('schedule.save','vacation.add','vacation.remove') then
  if p_action='schedule.save' then
   if coalesce(p_body->>'workStartTime','') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
     or coalesce(p_body->>'workEndTime','') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
     or p_body->>'workStartTime'=p_body->>'workEndTime' then raise exception 'PLATFORM_INVALID_INPUT';end if;
   v_open:=(p_body->>'workStartTime')::time;v_close:=(p_body->>'workEndTime')::time;
   execute format('select exists(select 1 from (
     select b.start_at,b.end_at from %1$I.bookings b where b.technician_id=$1 and b.status in (''pending'',''confirmed'')
      and b.party_size=1 and b.end_at>$2 and not exists(select 1 from %1$I.booking_participant_reservations r
       where r.booking_id=b.id and r.technician_id=b.technician_id and r.is_active and r.start_at=b.start_at)
     union all select start_at,end_at from %1$I.booking_participant_reservations where technician_id=$1 and is_active and end_at>$2
    ) b where not platform_private.technician_shift_contains(b.start_at,b.end_at,$3,$4))',t.runtime_schema)
    into v_conflict using tech_id,now_local,v_open,v_close;
   if v_conflict then raise exception 'TECHNICIAN_BOOKING_CONFLICT';end if;
   insert into platform_private.technician_schedules(tenant_id,technician_id,work_start_time,work_end_time)
    values(t.id,tech_id,v_open,v_close) on conflict(tenant_id,technician_id) where archived_at is null do update
    set work_start_time=excluded.work_start_time,work_end_time=excluded.work_end_time;
  elsif p_action='vacation.add' then
   if coalesce(p_body->>'startDate','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    or coalesce(p_body->>'endDate','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then raise exception 'PLATFORM_INVALID_INPUT';end if;
   begin v_start:=(p_body->>'startDate')::date;v_end:=(p_body->>'endDate')::date;
   exception when datetime_field_overflow or invalid_datetime_format then raise exception 'PLATFORM_INVALID_INPUT';end;
   v_reason:=btrim(coalesce(p_body->>'reason',''));
   if v_end<v_start or v_end-v_start>365 or v_start<now_local::date
    or v_start>now_local::date+730 or char_length(v_reason)>120 or v_reason ~ '[[:cntrl:]]'
    then raise exception 'PLATFORM_INVALID_INPUT';end if;
   execute format('select exists(select 1 from (
     select b.start_at,b.end_at from %1$I.bookings b where b.technician_id=$1 and b.status in (''pending'',''confirmed'')
      and b.party_size=1 and b.start_at<$3 and b.end_at>$2 and not exists(select 1 from %1$I.booking_participant_reservations r
       where r.booking_id=b.id and r.technician_id=b.technician_id and r.is_active and r.start_at=b.start_at)
     union all select start_at,end_at from %1$I.booking_participant_reservations where technician_id=$1 and is_active
      and start_at<$3 and end_at>$2) b)',t.runtime_schema)
    into v_conflict using tech_id,v_start::timestamp,(v_end+1)::timestamp;
   if v_conflict then raise exception 'TECHNICIAN_BOOKING_CONFLICT';end if;
   if exists(select 1 from platform_private.technician_vacations v
     where v.tenant_id=t.id and v.technician_id=tech_id and v.archived_at is null and v.start_date<=v_end and v.end_date>=v_start
     and (v.start_date<>v_start or v.end_date<>v_end or v.reason<>v_reason)) then
    raise exception 'TECHNICIAN_VACATION_OVERLAP';end if;
   insert into platform_private.technician_vacations(tenant_id,technician_id,start_date,end_date,reason)
    values(t.id,tech_id,v_start,v_end,v_reason) on conflict(tenant_id,technician_id,start_date,end_date) where archived_at is null do nothing;
  else
   if coalesce(p_body->>'vacationId','') !~ '^[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}$'
    then raise exception 'PLATFORM_INVALID_INPUT';end if;
   v_id:=(p_body->>'vacationId')::uuid;
   delete from platform_private.technician_vacations where tenant_id=t.id and technician_id=tech_id and id=v_id and archived_at is null;
   -- Idempotent without disclosing whether another tech owns that UUID.
  end if;
 end if;
end $fn$;

create or replace function public.platform_technician_request(p_tenant_id uuid,p_actor text,p_channel_id text,p_issued_at timestamptz,p_action text,p_body jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $fn$
declare
 t platform_private.tenants; cfg jsonb; s platform_private.technician_applications; tech_id uuid; tech_exists boolean;
 v_name text; projection jsonb;
begin
 if p_action is null or p_action not in ('bootstrap','apply','schedule.save','vacation.add','vacation.remove')
   or jsonb_typeof(p_body) is distinct from 'object' or coalesce(p_actor,'') !~ '^U[0-9a-f]{32}$'
 then raise exception 'PLATFORM_INVALID_INPUT';end if;
 t:=platform_private.technician_tenant(p_tenant_id);
 select config into cfg from platform_private.technician_routes where tenant_id=t.id;
 if cfg->'enabled' is distinct from 'true'::jsonb
  or not exists(select 1 from platform_private.technician_routes r where r.tenant_id=t.id
   and r.messaging_channel_id=cfg->>'messagingChannelId') then raise exception 'TECHNICIAN_UNAVAILABLE';end if;
 if p_channel_id is distinct from cfg->>'loginChannelId' or p_issued_at is null or not isfinite(p_issued_at)
    or p_issued_at>clock_timestamp()+interval '60 seconds'
    or p_issued_at<=greatest(t.access_revoked_before,(cfg->>'accessRevokedBefore')::timestamptz)
 then raise exception 'TECHNICIAN_REAUTH_REQUIRED';end if;
 -- Serialize the same applicant's proof/state transitions; booking locks below
 -- separately fence edits to scheduling for the selected roster record.
 if p_action<>'bootstrap' then
  perform pg_advisory_xact_lock(hashtextextended('technician:applicant:'||t.id::text||':'||p_actor,0));
 end if;
 select * into s from platform_private.technician_applications where tenant_id=t.id
  and login_channel_id=p_channel_id and line_user_id=p_actor for share;
 if s.access_revoked_before is not null and p_issued_at<=s.access_revoked_before
 then raise exception 'TECHNICIAN_REAUTH_REQUIRED';end if;
 if p_action='apply' then
  if p_body->'oaVerified' is distinct from 'true'::jsonb
    or p_body->>'verifiedMessagingChannelId' is distinct from cfg->>'messagingChannelId'
    or p_body->'verifiedConfigRevision' is distinct from cfg->'revision'
    then raise exception 'TECHNICIAN_OA_REQUIRED';end if;
  v_name:=btrim(coalesce(p_body->>'displayName',''));
  if char_length(v_name) not between 1 and 120 or v_name ~ '[[:cntrl:]]'
   then raise exception 'PLATFORM_INVALID_INPUT';end if;
  if s.id is null then
   insert into platform_private.technician_applications(tenant_id,login_channel_id,line_user_id,display_name,proof_channel_id,proof_revision)
    values(t.id,p_channel_id,p_actor,v_name,cfg->>'messagingChannelId',(cfg->>'identityRevision')::integer) returning * into s;
  elsif s.status='suspended' and s.reapply_allowed and (s.proof_channel_id is distinct from cfg->>'messagingChannelId' or
    s.proof_revision is distinct from (cfg->>'identityRevision')::integer) then
   update platform_private.technician_applications set status='pending',display_name=v_name,
    proof_channel_id=cfg->>'messagingChannelId',proof_revision=(cfg->>'identityRevision')::integer,reapply_allowed=false,version=version+1
    where id=s.id returning * into s;
  elsif s.status in ('suspended','rejected') then raise exception 'TECHNICIAN_REVIEW_REQUIRED';
  end if;
 end if;
 if s.status='approved' and s.proof_channel_id=cfg->>'messagingChannelId' and s.proof_revision=(cfg->>'identityRevision')::integer and s.technician_id is not null then
  -- Linked staff can prepare availability before the roster is published;
  -- missing rows or revoked approvals cannot be used.
  execute format('select true from %I.booking_technicians where id=$1 for share',t.runtime_schema)
    into tech_exists using s.technician_id;
  if tech_exists then tech_id:=s.technician_id;end if;
 end if;
 if p_action in ('schedule.save','vacation.add','vacation.remove') then
  if tech_id is null then raise exception 'TECHNICIAN_LINK_REQUIRED';end if;
  perform platform_private.technician_availability_write(t,tech_id,p_action,p_body);
 end if;
 projection:=platform_private.technician_availability_state(t,tech_id);
 return jsonb_build_object('application',case when s.id is null then null else
   jsonb_build_object('status',s.status,'displayName',s.display_name,'linked',tech_id is not null,
    'canReapply',s.status='suspended' and s.reapply_allowed and (s.proof_channel_id is distinct from cfg->>'messagingChannelId'
       or s.proof_revision is distinct from (cfg->>'identityRevision')::integer)) end,
   'schedule',projection->'schedule','vacations',projection->'vacations');
end $fn$;

-- Project only the configured primary technician of the authorized business.
create or replace function public.platform_admin_booking_primary_technician_leave_calendar(
 p_tenant_id uuid,p_start_date date,p_end_date date
) returns jsonb
language plpgsql stable security invoker set search_path='' as $fn$
declare s text; result jsonb;
begin
 if p_start_date is null or p_end_date is null or not isfinite(p_start_date) or not isfinite(p_end_date)
    or p_end_date < p_start_date or p_end_date-p_start_date>365
 then raise exception 'PLATFORM_INVALID_INPUT';end if;
 select t.runtime_schema into s
 from platform_private.tenants t
 join platform_private.admin_qualifications q on q.applicant_line_user_id=t.owner_line_user_id and q.status='approved'
 where t.id=p_tenant_id and t.status='active' and (t.expires_at is null or t.expires_at>clock_timestamp()) and t.features->>'booking'='true'
  and t.features->'technician' is distinct from 'false'::jsonb;
 if s is null or s is distinct from ('business_'||replace(p_tenant_id::text,'-','')) then return '[]'::jsonb;end if;
 execute format($sql$
  select coalesce(jsonb_agg(jsonb_build_object(
   'technicianId',k.id,'displayName',k.name,
   'startDate',v.start_date,'endDate',v.end_date
  ) order by v.start_date,k.sort_order,k.name,k.id,v.end_date),'[]'::jsonb)
  from platform_private.technician_vacations v
  join %1$I.booking_settings cfg on cfg.id=1 and cfg.primary_technician_id=v.technician_id
  join %1$I.booking_technicians k on k.id=cfg.primary_technician_id and k.removed_at is null
  where v.tenant_id=$1 and v.archived_at is null
    and v.start_date<=$3 and v.end_date>=$2
 $sql$,s) into result using p_tenant_id,p_start_date,p_end_date;
 return result;
end $fn$;
-- The new projection remains inactive until the coordinated tenant write contract.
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
     select cfg.work_start_time opens,cfg.work_end_time closes,
            (to_jsonb(cfg)->'technician_hours_enabled' = 'true'::jsonb) is true uses_roster
     from %1$I.booking_settings cfg where id=1 and require_primary_technician is false
   ), roster as (
     select k.id,k.name,k.sort_order,h.work_start_time staff_open,h.work_end_time staff_close
     from settings
     join %1$I.booking_technicians k on k.is_active
     left join platform_private.technician_schedules h
       on h.tenant_id=$1 and h.technician_id=k.id and h.archived_at is null
     where h.technician_id is not null
       or exists (select 1 from platform_private.technician_applications a
              where a.tenant_id=$1 and a.technician_id=k.id and a.status='approved')
       or exists (select 1 from platform_private.technician_vacations v
              where v.tenant_id=$1 and v.technician_id=k.id and v.archived_at is null
                and v.start_date<=$3+1 and v.end_date>=$2)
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
       k.staff_open is not null and k.staff_close is not null and k.staff_open<>k.staff_close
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
-- Start with the same merchant booking-operator authorization as the
-- technician roster editor. Never require credentials or a technician identity.
create function public.platform_admin_technician_availability(
 p_actor text,p_tenant_id uuid,p_issued_at timestamptz,p_technician_id uuid,p_action text,p_body jsonb
) returns jsonb language plpgsql security invoker set search_path='' as $fn$
declare t platform_private.tenants; present boolean; payload jsonb; fingerprint text;
begin
 if p_action is null or p_action not in ('get','schedule.save','vacation.add','vacation.remove')
    or p_technician_id is null or jsonb_typeof(p_body) is distinct from 'object'
 then raise exception 'PLATFORM_INVALID_INPUT';end if;
 select * into t from platform_private.tenants where id=p_tenant_id;
 if not found then raise exception 'BUSINESS_FORBIDDEN';end if;
 if t.owner_line_user_id=p_actor then
  t:=platform_private.require_merchant_access(p_actor,p_tenant_id,p_issued_at);
 else
  select * into t from platform_private.tenants where id=p_tenant_id for update;
  if public.platform_operator_authorization(p_actor,p_tenant_id,p_issued_at)->'booking' is distinct from 'true'::jsonb
   then raise exception 'BUSINESS_FORBIDDEN';end if;
 end if;
 if t.features->'booking' is distinct from 'true'::jsonb or t.features->'technician'='false'::jsonb
    or t.runtime_schema is distinct from ('business_'||replace(t.id::text,'-',''))
 then raise exception 'TECHNICIAN_UNAVAILABLE';end if;

 execute format('select true from %I.booking_technicians k where k.id=$1
   and to_jsonb(k)->>''removed_at'' is null for share',t.runtime_schema) into present using p_technician_id;
 if present is distinct from true then raise exception 'TECHNICIAN_NOT_FOUND';end if;
 perform pg_advisory_xact_lock(hashtextextended('technician:availability:'||t.id::text||':'||p_technician_id::text,0));
 payload:=platform_private.technician_availability_state(t,p_technician_id,false);
 fingerprint:=encode(sha256(convert_to(payload::text,'UTF8')),'hex');
 if p_action<>'get' then
  if p_body->>'expectedVersion' is distinct from fingerprint then raise exception 'PLATFORM_CONFLICT';end if;
  perform platform_private.technician_availability_write(t,p_technician_id,p_action,p_body-'reason');
  insert into platform_private.audit_events(actor,tenant_id,action,detail)
  values(p_actor,t.id,'TECHNICIAN_AVAILABILITY_UPDATED',jsonb_build_object('technicianId',p_technician_id,'operation',p_action));
  payload:=platform_private.technician_availability_state(t,p_technician_id,false);
  fingerprint:=encode(sha256(convert_to(payload::text,'UTF8')),'hex');
 end if;
 -- Private notes written in the technician's own portal are not needed by
 -- the booking admin. IDs and civil dates suffice for the existing controls.
 return payload||jsonb_build_object('version',fingerprint);
end $fn$;

revoke all on function platform_private.technician_availability_state(platform_private.tenants,uuid,boolean),
 platform_private.technician_availability_write(platform_private.tenants,uuid,text,jsonb),
 public.platform_admin_technician_availability(text,uuid,timestamptz,uuid,text,jsonb)
 from public,anon,authenticated;
grant execute on function platform_private.technician_availability_state(platform_private.tenants,uuid,boolean),
 platform_private.technician_availability_write(platform_private.tenants,uuid,text,jsonb),
 public.platform_admin_technician_availability(text,uuid,timestamptz,uuid,text,jsonb) to service_role;
notify pgrst,'reload schema';

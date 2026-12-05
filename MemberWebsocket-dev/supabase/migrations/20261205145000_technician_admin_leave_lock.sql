-- Previously stored leave has no author, timestamp or vacation ID in the
-- manager audit. Only self-only notes or the absence of a manager write
-- for the same tenant AND technician allow a safe historical inference.
alter table platform_private.technician_vacations
 add column source text not null default 'legacy'
 check (source in ('technician','admin','legacy'));
update platform_private.technician_vacations v
 set source='technician'
 where v.reason<>'' or not exists(
    select 1 from platform_private.audit_events e
    where e.tenant_id=v.tenant_id and e.action='TECHNICIAN_AVAILABILITY_UPDATED'
      and e.detail->>'technicianId'=v.technician_id::text
      and e.detail->>'operation' in ('vacation.add','vacation.save')
 );

create or replace function platform_private.technician_availability_state(t platform_private.tenants,tech_id uuid,include_notes boolean default true)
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
  select coalesce(jsonb_agg(jsonb_build_object('id',v.id,'startDate',v.start_date,'endDate',v.end_date,'source',v.source,'canRemove',v.source='technician')
    ||case when include_notes then jsonb_build_object('reason',v.reason) else '{}'::jsonb end
    order by v.start_date,v.id),'[]'::jsonb) into vacations from platform_private.technician_vacations v
    where v.tenant_id=t.id and v.technician_id=tech_id and v.archived_at is null and v.end_date>=now_local::date;
 end if;
 return jsonb_build_object('schedule',hrs,'vacations',vacations);
end $fn$;

create function platform_private.technician_availability_write_by_authority(
 t platform_private.tenants,tech_id uuid,p_action text,p_body jsonb,p_admin boolean
) returns void language plpgsql security invoker set search_path='' as $fn$
declare v_reason text; v_start date; v_end date; v_open time; v_close time; v_conflict boolean;
 v_id uuid; now_local timestamp:=clock_timestamp() at time zone 'Asia/Taipei';
begin
 if p_admin is null or tech_id is null or t.runtime_schema is distinct from ('business_'||replace(t.id::text,'-',''))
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
   insert into platform_private.technician_vacations as existing(tenant_id,technician_id,start_date,end_date,reason,source)
    values(t.id,tech_id,v_start,v_end,v_reason,case when p_admin then 'admin' else 'technician' end)
    on conflict(tenant_id,technician_id,start_date,end_date) where archived_at is null
    do update set source='admin' where p_admin and existing.source<>'admin';
  else
   if coalesce(p_body->>'vacationId','') !~ '^[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}$'
    then raise exception 'PLATFORM_INVALID_INPUT';end if;
   v_id:=(p_body->>'vacationId')::uuid;
   if not p_admin and exists(select 1 from platform_private.technician_vacations v
       where v.tenant_id=t.id and v.technician_id=tech_id and v.id=v_id and v.archived_at is null
         and v.source<>'technician') then raise exception 'TECHNICIAN_VACATION_MANAGED';end if;
   delete from platform_private.technician_vacations where tenant_id=t.id and technician_id=tech_id and id=v_id and archived_at is null;
   -- Idempotent without disclosing whether another tech owns that UUID.
  end if;
 end if;
end $fn$;

-- Keep the technician route and batch RPC on the existing helper. Its
-- authority is fixed here, never supplied by the public request payload.
create or replace function platform_private.technician_availability_write(
 t platform_private.tenants,tech_id uuid,p_action text,p_body jsonb
) returns void language plpgsql security invoker set search_path='' as $fn$
begin
 perform platform_private.technician_availability_write_by_authority(t,tech_id,p_action,p_body,false);
end $fn$;

-- Apply desired day changes under the same availability lock. A manager-only
-- range cannot be released through technician self-service; shrinking a range
-- preserves the provenance and private notes of the untouched days.
create function platform_private.technician_availability_edit_dates(
 t platform_private.tenants,tech_id uuid,p_body jsonb,p_admin boolean
) returns void language plpgsql security invoker set search_path='' as $fn$
declare
 today date:=(clock_timestamp() at time zone 'Asia/Taipei')::date;
 item jsonb; iso text; day_value date; operation text; all_days date[]:='{}';
 additions date[]:='{}'; removals date[]:='{}';
 first_date date; last_date date; existing platform_private.technician_vacations;
 snapshot jsonb;
begin
 if p_admin is null or tech_id is null
  or t.runtime_schema is distinct from ('business_'||replace(t.id::text,'-',''))
  or jsonb_typeof(p_body) is distinct from 'object'
  or jsonb_typeof(p_body->'addDates') is distinct from 'array'
  or jsonb_typeof(p_body->'removeDates') is distinct from 'array'
  or coalesce(p_body->>'expectedVersion','') !~ '^[a-f0-9]{64}$'
 then raise exception 'PLATFORM_INVALID_INPUT';end if;
 if jsonb_array_length(p_body->'addDates')+jsonb_array_length(p_body->'removeDates') not between 1 and 62
 then raise exception 'PLATFORM_INVALID_INPUT';end if;
 for operation in select unnest(array['addDates','removeDates']) loop
  for item in select value from jsonb_array_elements(p_body->operation) loop
   iso:=item#>>'{}';
   if jsonb_typeof(item) is distinct from 'string' or coalesce(iso,'') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
   then raise exception 'PLATFORM_INVALID_INPUT';end if;
   begin day_value:=iso::date;
   exception when datetime_field_overflow or invalid_datetime_format then raise exception 'PLATFORM_INVALID_INPUT';end;
   if day_value<today or day_value>today+730 or day_value=any(all_days)
   then raise exception 'PLATFORM_INVALID_INPUT';end if;
   all_days:=array_append(all_days,day_value);
   if operation='addDates' then additions:=array_append(additions,day_value);
   else removals:=array_append(removals,day_value);end if;
  end loop;
 end loop;
 perform pg_advisory_xact_lock(hashtextextended('technician:availability:'||t.id::text||':'||tech_id::text,0));
 snapshot:=platform_private.technician_availability_state(t,tech_id,not p_admin);
 if p_body->>'expectedVersion' is distinct from encode(sha256(convert_to(snapshot::text,'UTF8')),'hex')
 then raise exception 'PLATFORM_CONFLICT';end if;
 for day_value in select d from unnest(removals) d order by d loop
  select * into existing from platform_private.technician_vacations v
   where v.tenant_id=t.id and v.technician_id=tech_id and v.archived_at is null
     and v.start_date<=day_value and v.end_date>=day_value for update;
  if not found then raise exception 'PLATFORM_CONFLICT';end if;
  if not p_admin and existing.source<>'technician' then raise exception 'TECHNICIAN_VACATION_MANAGED';end if;
  if existing.start_date=existing.end_date then
   delete from platform_private.technician_vacations where id=existing.id;
  elsif day_value=existing.start_date then
   update platform_private.technician_vacations set start_date=day_value+1 where id=existing.id;
  elsif day_value=existing.end_date then
   update platform_private.technician_vacations set end_date=day_value-1 where id=existing.id;
  else
   update platform_private.technician_vacations set end_date=day_value-1 where id=existing.id;
   insert into platform_private.technician_vacations(tenant_id,technician_id,start_date,end_date,reason,source)
    values(t.id,tech_id,day_value+1,existing.end_date,existing.reason,existing.source);
  end if;
 end loop;
 if exists(select 1 from platform_private.technician_vacations v cross join unnest(additions) day
   where v.tenant_id=t.id and v.technician_id=tech_id and v.archived_at is null and day between v.start_date and v.end_date)
 then raise exception 'PLATFORM_CONFLICT';end if;
 for day_value in select d from unnest(additions) d order by d loop
  if first_date is null then first_date:=day_value;last_date:=day_value;
  elsif day_value=last_date+1 then last_date:=day_value;
  else
   perform platform_private.technician_availability_write_by_authority(t,tech_id,'vacation.add',
    jsonb_build_object('startDate',to_char(first_date,'YYYY-MM-DD'),'endDate',to_char(last_date,'YYYY-MM-DD')),p_admin);
   first_date:=day_value;last_date:=day_value;
  end if;
 end loop;
 if first_date is not null then
  perform platform_private.technician_availability_write_by_authority(t,tech_id,'vacation.add',
   jsonb_build_object('startDate',to_char(first_date,'YYYY-MM-DD'),'endDate',to_char(last_date,'YYYY-MM-DD')),p_admin);
 end if;
end $fn$;

create or replace function public.platform_technician_request(p_tenant_id uuid,p_actor text,p_channel_id text,p_issued_at timestamptz,p_action text,p_body jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $fn$
declare
 t platform_private.tenants; cfg jsonb; s platform_private.technician_applications; tech_id uuid; tech_exists boolean;
 v_name text; projection jsonb;
begin
 if p_action is null or p_action not in ('bootstrap','apply','schedule.save','vacation.add','vacation.remove','vacation.edit')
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
 if p_action in ('schedule.save','vacation.add','vacation.remove','vacation.edit') then
  if tech_id is null then raise exception 'TECHNICIAN_LINK_REQUIRED';end if;
  if p_action='vacation.edit' then
   perform platform_private.technician_availability_edit_dates(t,tech_id,p_body,false);
  else
   perform platform_private.technician_availability_write(t,tech_id,p_action,p_body);
  end if;
 end if;
 projection:=platform_private.technician_availability_state(t,tech_id);
 return jsonb_build_object('application',case when s.id is null then null else
   jsonb_build_object('status',s.status,'displayName',s.display_name,'linked',tech_id is not null,
    'canReapply',s.status='suspended' and s.reapply_allowed and (s.proof_channel_id is distinct from cfg->>'messagingChannelId'
       or s.proof_revision is distinct from (cfg->>'identityRevision')::integer)) end,
   'schedule',projection->'schedule','vacations',projection->'vacations',
   'version',case when tech_id is not null then encode(sha256(convert_to(projection::text,'UTF8')),'hex') end);
end $fn$;

create or replace function public.platform_admin_technician_availability(
 p_actor text,p_tenant_id uuid,p_issued_at timestamptz,p_technician_id uuid,p_action text,p_body jsonb
) returns jsonb language plpgsql security invoker set search_path='' as $fn$
declare t platform_private.tenants; present boolean; payload jsonb; fingerprint text;
 item jsonb; d date; first_day date; last_day date; days date[]:='{}';
 today date:=(clock_timestamp() at time zone 'Asia/Taipei')::date;
begin
 if p_action is null or p_action not in ('get','schedule.save','vacation.add','vacation.save','vacation.remove')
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
  if p_action='vacation.save' and (p_body ? 'addDates' or p_body ? 'removeDates') then
   perform platform_private.technician_availability_edit_dates(t,p_technician_id,p_body,true);
  elsif p_action='vacation.save' then
   if jsonb_typeof(p_body->'dates') is distinct from 'array' then raise exception 'PLATFORM_INVALID_INPUT';end if;
   if jsonb_array_length(p_body->'dates') not between 1 and 62 then raise exception 'PLATFORM_INVALID_INPUT';end if;
   for item in select value from jsonb_array_elements(p_body->'dates') loop
    if jsonb_typeof(item) is distinct from 'string' or (item#>>'{}') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    then raise exception 'PLATFORM_INVALID_INPUT';end if;
    begin d:=(item#>>'{}')::date;
    exception when datetime_field_overflow or invalid_datetime_format then raise exception 'PLATFORM_INVALID_INPUT';end;
    if d<today or d>today+730 or d=any(days) then raise exception 'PLATFORM_INVALID_INPUT';end if;
    days:=array_append(days,d);
   end loop;
   -- The existing availability transaction holds the same lock for every
   -- range. If any has a booking or overlap, none of the ranges persist.
   for d in select day_value from unnest(days) day_value order by day_value loop
    if first_day is null then first_day:=d;last_day:=d;
    elsif d=last_day+1 then last_day:=d;
    else
     perform platform_private.technician_availability_write_by_authority(t,p_technician_id,'vacation.add',
       jsonb_build_object('startDate',to_char(first_day,'YYYY-MM-DD'),'endDate',to_char(last_day,'YYYY-MM-DD')),true);
     first_day:=d;last_day:=d;
    end if;
   end loop;
   perform platform_private.technician_availability_write_by_authority(t,p_technician_id,'vacation.add',
     jsonb_build_object('startDate',to_char(first_day,'YYYY-MM-DD'),'endDate',to_char(last_day,'YYYY-MM-DD')),true);
  else
   perform platform_private.technician_availability_write_by_authority(t,p_technician_id,p_action,p_body-'reason',true);
  end if;
  insert into platform_private.audit_events(actor,tenant_id,action,detail)
  values(p_actor,t.id,'TECHNICIAN_AVAILABILITY_UPDATED',jsonb_build_object('technicianId',p_technician_id,'operation',p_action));
  payload:=platform_private.technician_availability_state(t,p_technician_id,false);
  fingerprint:=encode(sha256(convert_to(payload::text,'UTF8')),'hex');
 end if;
 -- Private notes written in the technician's own portal are not needed by
 -- the booking admin. IDs and civil dates suffice for the existing controls.
 return payload||jsonb_build_object('version',fingerprint);
end $fn$;

revoke all on function platform_private.technician_availability_edit_dates(platform_private.tenants,uuid,jsonb,boolean),
 platform_private.technician_availability_write_by_authority(platform_private.tenants,uuid,text,jsonb,boolean)
 from public,anon,authenticated;
grant execute on function platform_private.technician_availability_edit_dates(platform_private.tenants,uuid,jsonb,boolean),
 platform_private.technician_availability_write_by_authority(platform_private.tenants,uuid,text,jsonb,boolean)
 to service_role;
notify pgrst,'reload schema';

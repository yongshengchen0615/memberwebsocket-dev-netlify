-- A technician application grants only self-service for one explicitly
-- linked roster record. No grant to merchant administration or booking data.
create table platform_private.technician_routes (
 tenant_id uuid primary key references platform_private.tenants(id) on delete cascade,
 messaging_channel_id text not null unique check(messaging_channel_id ~ '^[0-9]{5,30}$'),
 envelope jsonb not null check(jsonb_typeof(envelope)='object'),
 bot_user_id text not null check(bot_user_id ~ '^U[0-9a-f]{32}$'),
 config jsonb not null default '{}' check(jsonb_typeof(config)='object')
);
create table platform_private.technician_applications (
 id uuid primary key default gen_random_uuid(),
 tenant_id uuid not null references platform_private.tenants(id) on delete cascade,
 login_channel_id text not null check(login_channel_id ~ '^[0-9]{5,30}$'),
 line_user_id text not null check(line_user_id ~ '^U[0-9a-f]{32}$'),
 display_name text not null check(char_length(display_name) between 1 and 120),
 status text not null default 'pending' check(status in ('pending','approved','rejected','suspended')),
 technician_id uuid,
 version integer not null default 1,
 proof_channel_id text not null check(proof_channel_id ~ '^[0-9]{5,30}$'),
 proof_revision integer not null,
 reapply_allowed boolean not null default false,
 access_revoked_before timestamptz,
 requested_at timestamptz not null default clock_timestamp(),
 reviewed_at timestamptz,
 reviewed_by text,
 unique (tenant_id,login_channel_id,line_user_id)
);
create unique index technician_applications_roster_link
 on platform_private.technician_applications(tenant_id,technician_id) where technician_id is not null;
create index technician_applications_admin_read
 on platform_private.technician_applications(tenant_id,login_channel_id,requested_at);

-- Existing tenant roster has no work-hour or leave records. Keep these
-- per-merchant and per-roster ID, not per login (credential changes do not
-- erase schedules). Tenant deletion automatically removes all of these.
create table platform_private.technician_schedules (
 id uuid primary key default gen_random_uuid(),
 tenant_id uuid not null references platform_private.tenants(id) on delete cascade,
 technician_id uuid not null,
 work_start_time time not null,
 work_end_time time not null,
 archived_at timestamptz,
 check(work_start_time<>work_end_time)
);
create unique index technician_schedules_current
 on platform_private.technician_schedules(tenant_id,technician_id) where archived_at is null;
create table platform_private.technician_vacations (
 id uuid primary key default gen_random_uuid(),
 tenant_id uuid not null references platform_private.tenants(id) on delete cascade,
 technician_id uuid not null,
 start_date date not null,
 end_date date not null,
 reason text not null default '' check(char_length(reason)<=120),
 archived_at timestamptz,
 check(end_date>=start_date and end_date-start_date<=365)
);
create unique index technician_vacations_current
 on platform_private.technician_vacations(tenant_id,technician_id,start_date,end_date) where archived_at is null;
alter table platform_private.technician_routes enable row level security;
alter table platform_private.technician_applications enable row level security;
alter table platform_private.technician_schedules enable row level security;
alter table platform_private.technician_vacations enable row level security;
revoke all on platform_private.technician_routes,platform_private.technician_applications,
 platform_private.technician_schedules,platform_private.technician_vacations from public,anon,authenticated;
grant select,insert,update,delete on platform_private.technician_routes,platform_private.technician_applications,
 platform_private.technician_schedules,platform_private.technician_vacations to service_role;

create function platform_private.technician_tenant(p_id uuid)
returns platform_private.tenants language plpgsql security invoker set search_path='' as $fn$
declare t platform_private.tenants;q platform_private.admin_qualifications;
begin
 -- Follow the existing qualification → tenant order, including revocation.
 select * into t from platform_private.tenants where id=p_id;
 select * into q from platform_private.admin_qualifications
  where applicant_line_user_id=t.owner_line_user_id for share;
 if not found or q.status<>'approved' then raise exception 'TECHNICIAN_UNAVAILABLE';end if;
 select * into t from platform_private.tenants
  where id=p_id and owner_line_user_id=q.applicant_line_user_id for share;
 if not found or t.status<>'active' or t.runtime_schema is null
    or t.features->'booking' is distinct from 'true'::jsonb or t.expires_at<=clock_timestamp()
 then raise exception 'TECHNICIAN_UNAVAILABLE';end if;
 return t;
end $fn$;

create function public.platform_technician_public(p_slug text)
returns jsonb language plpgsql security invoker set search_path='' as $fn$
declare t platform_private.tenants; cfg jsonb; v_tenant_id uuid;
begin
 if coalesce(p_slug,'') !~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*$'
    or length(p_slug) not between 3 and 40 then raise exception 'PLATFORM_INVALID_INPUT';end if;
 select id into v_tenant_id from platform_private.tenants where slug=p_slug;
 t:=platform_private.technician_tenant(v_tenant_id);
 select config into cfg from platform_private.technician_routes where tenant_id=t.id;
 cfg:=coalesce(cfg,'{}'::jsonb);
 return jsonb_build_object('tenantId',t.id,'name',t.name,'enabled',coalesce(cfg->'enabled'='true'::jsonb,false)
  and exists(select 1 from platform_private.technician_routes r where r.tenant_id=t.id
   and r.messaging_channel_id=cfg->>'messagingChannelId'),'liffId',cfg->>'liffId','oaId',cfg->>'oaId',
  'loginChannelId',cfg->>'loginChannelId','messagingChannelId',cfg->>'messagingChannelId',
  'revision',coalesce((cfg->>'revision')::integer,1));
end $fn$;

create function public.platform_technician_credentials(p_tenant_id uuid,p_messaging_channel_id text,p_revision integer)
returns jsonb language plpgsql security invoker set search_path='' as $fn$
declare t platform_private.tenants; cfg jsonb; v_envelope jsonb;
begin
 t:=platform_private.technician_tenant(p_tenant_id);
 select config into cfg from platform_private.technician_routes where tenant_id=t.id;
 if cfg->'enabled' is distinct from 'true'::jsonb
  or cfg->>'messagingChannelId' is distinct from p_messaging_channel_id
  or cfg->'revision' is distinct from to_jsonb(p_revision) then return null;end if;
 select envelope into v_envelope from platform_private.technician_routes
  where tenant_id=t.id and messaging_channel_id=p_messaging_channel_id;
 if not found then return null;end if;
 return jsonb_build_object('envelope',v_envelope);
end $fn$;

create function public.platform_technician_admin(p_actor text,p_tenant_id uuid,p_issued_at timestamptz,p_action text,p_body jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $fn$
declare
 t platform_private.tenants; cfg jsonb; incoming jsonb; existing_route platform_private.technician_routes;
 s platform_private.technician_applications; sources jsonb; applications jsonb; notification jsonb;
 new_channel text; new_login text; new_liff text; new_oa text; new_enabled boolean; new_bot text;
 route_changed boolean; tech_id uuid; status_value text; version_value integer;
 roster_name text; roster_gender text; roster_active boolean; roster_sort integer;
 services uuid[]; valid_count integer; created_id uuid; roster_result jsonb;
 request_id_value uuid; request_hash text; replay platform_private.requests;
 existing_applicant uuid; chosen_applicant uuid; roster_old_updated timestamptz; expected_updated timestamptz;
 roster_conflict boolean; roster_primary boolean;
 store_service_id constant uuid:='00000000-0000-4000-8000-000000000010';
begin
 if p_action is null or p_action not in ('get','settings.save','review','roster.create','roster.update')
    or jsonb_typeof(p_body) is distinct from 'object' then raise exception 'PLATFORM_INVALID_INPUT';end if;
 -- Take the normal authorization locks before any mutation. As with the
 -- frontdesk settings, operator eligibility is re-evaluated in SQL.
 select * into t from platform_private.tenants where id=p_tenant_id;
 if not found then raise exception 'BUSINESS_FORBIDDEN';end if;
 if t.owner_line_user_id=p_actor then
  t:=platform_private.require_merchant_access(p_actor,p_tenant_id,p_issued_at);
 else
  if p_action='settings.save' then raise exception 'BUSINESS_FORBIDDEN';end if;
  select * into t from platform_private.tenants where id=p_tenant_id for update;
  if public.platform_operator_authorization(p_actor,p_tenant_id,p_issued_at)->'booking' is distinct from 'true'::jsonb
   then raise exception 'BUSINESS_FORBIDDEN';end if;
 end if;
 if t.features->'booking' is distinct from 'true'::jsonb or t.runtime_schema is null
 then raise exception 'TECHNICIAN_UNAVAILABLE';end if;
 select * into existing_route from platform_private.technician_routes where tenant_id=t.id for update;
 cfg:=coalesce(existing_route.config,'{}'::jsonb);
 version_value:=coalesce((cfg->>'revision')::integer,1);
 if p_action='settings.save' then
  if p_body->'expectedVersion' is distinct from to_jsonb(version_value) then raise exception 'PLATFORM_CONFLICT';end if;
  incoming:=p_body->'settings';
  new_login:=btrim(coalesce(incoming->>'loginChannelId',''));
  new_liff:=btrim(coalesce(incoming->>'liffId',''));
  new_channel:=btrim(coalesce(incoming->>'messagingChannelId',''));
  new_oa:=coalesce(nullif(btrim(incoming->>'oaId'),''),cfg->>'oaId','');
  if jsonb_typeof(incoming->'enabled') is distinct from 'boolean'
    or new_login !~ '^[0-9]{5,30}$' or new_liff !~ '^[0-9]{5,30}-[A-Za-z0-9_-]{1,80}$'
    or split_part(new_liff,'-',1)<>new_login or new_channel !~ '^[0-9]{5,30}$'
    or new_login=new_channel or new_oa !~ '^@[a-zA-Z0-9_.-]{2,80}$' then raise exception 'PLATFORM_INVALID_INPUT';end if;
  new_enabled:=(incoming->>'enabled')::boolean;
  if p_body ? 'envelope' then
   new_bot:=p_body->>'botUserId';
   if jsonb_typeof(p_body->'envelope') is distinct from 'object' or p_body#>'{envelope,version}' is distinct from '1'::jsonb
     or coalesce(p_body#>>'{envelope,iv}','') !~ '^[A-Za-z0-9+/]{16}$'
     or length(coalesce(p_body#>>'{envelope,data}','')) not between 41 and 4096
     or coalesce(p_body#>>'{envelope,data}','') !~ '^[A-Za-z0-9+/]+={0,2}$'
     or coalesce(new_bot,'') !~ '^U[0-9a-f]{32}$'
     then raise exception 'PLATFORM_INVALID_INPUT';end if;
   begin
    insert into platform_private.technician_routes(tenant_id,messaging_channel_id,envelope,bot_user_id)
     values(t.id,new_channel,p_body->'envelope',new_bot)
     on conflict(tenant_id) do update set messaging_channel_id=excluded.messaging_channel_id,
      envelope=excluded.envelope,bot_user_id=excluded.bot_user_id returning * into existing_route;
   exception when unique_violation then raise exception 'TECHNICIAN_CHANNEL_CONFLICT';end;
  elsif existing_route.tenant_id is null or existing_route.messaging_channel_id<>new_channel then
   raise exception 'TECHNICIAN_OA_REQUIRED';
  else
   new_bot:=existing_route.bot_user_id;
   if new_oa is distinct from cfg->>'oaId' then raise exception 'TECHNICIAN_OA_REQUIRED';end if;
  end if;
  route_changed:=new_login is distinct from cfg->>'loginChannelId' or new_channel is distinct from cfg->>'messagingChannelId'
    or new_bot is distinct from cfg->>'botUserId';
  version_value:=version_value+1;
  cfg:=jsonb_build_object('revision',version_value,'enabled',new_enabled,'liffId',new_liff,
   'loginChannelId',new_login,'messagingChannelId',new_channel,'oaId',new_oa,'botUserId',new_bot,
   'identityRevision',case when route_changed then version_value else (cfg->>'identityRevision')::integer end,
   'accessRevokedBefore',case when route_changed or new_enabled is distinct from (cfg->'enabled'='true'::jsonb)
    then to_jsonb(clock_timestamp()) else cfg->'accessRevokedBefore' end);
  if route_changed then
   -- Retain history/linkage, require proof on the new route and explicit
   -- reapproval. This never activates or edits a booking technician.
   update platform_private.technician_applications set status='suspended',version=version+1,reapply_allowed=true,
    access_revoked_before=clock_timestamp() where tenant_id=t.id and status in ('pending','approved');
  end if;
  update platform_private.technician_routes set config=cfg where tenant_id=t.id;
  insert into platform_private.audit_events(actor,tenant_id,action,detail)
   values(p_actor,t.id,'TECHNICIAN_LINE_SETTINGS_UPDATED',jsonb_build_object('revision',version_value,'enabled',new_enabled,'identityChanged',route_changed));
 elsif p_action='review' then
  if cfg->'enabled' is distinct from 'true'::jsonb then raise exception 'TECHNICIAN_UNAVAILABLE';end if;
  if coalesce(p_body->>'applicationId','') !~ '^[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}$'
   then raise exception 'PLATFORM_INVALID_INPUT';end if;
  select * into s from platform_private.technician_applications where id=(p_body->>'applicationId')::uuid
   and tenant_id=t.id and login_channel_id=cfg->>'loginChannelId' for update;
  if not found then raise exception 'TECHNICIAN_NOT_FOUND';end if;
  status_value:=p_body->>'status';
  if status_value is null or status_value not in ('approved','rejected','suspended') then
   raise exception 'PLATFORM_INVALID_INPUT';end if;
  -- An administrator can restore a manually suspended applicant only
  -- while their OA proof belongs to the current route. Keep the original
  -- suspension cutoff below: reinstatement never revives a stale token.
  if status_value='approved' and (s.proof_channel_id is distinct from cfg->>'messagingChannelId'
    or s.proof_revision is distinct from (cfg->>'identityRevision')::integer
    or s.status not in ('pending','approved','suspended')) then raise exception 'TECHNICIAN_OA_REQUIRED';end if;
  tech_id:=s.technician_id;
  if s.status is distinct from status_value or s.technician_id is distinct from tech_id then
   if p_body->'expectedVersion' is distinct from to_jsonb(s.version) then raise exception 'PLATFORM_CONFLICT';end if;
   begin
    update platform_private.technician_applications set status=status_value,technician_id=tech_id,
     version=version+1,reapply_allowed=false,reviewed_by=p_actor,reviewed_at=clock_timestamp(),
     access_revoked_before=case when status_value<>'approved' then clock_timestamp() else access_revoked_before end
     where id=s.id;
   exception when unique_violation then raise exception 'TECHNICIAN_ALREADY_LINKED';end;
   insert into platform_private.audit_events(actor,tenant_id,action,detail)
    values(p_actor,t.id,'TECHNICIAN_APPLICATION_REVIEWED',jsonb_build_object('applicationId',s.id,'status',status_value));
   if status_value in ('approved','rejected') and s.proof_channel_id=cfg->>'messagingChannelId'
    and s.proof_revision=(cfg->>'identityRevision')::integer then
    notification:=jsonb_build_object('recipientId',s.line_user_id,'status',status_value,'eventId',gen_random_uuid(),
     'messagingChannelId',cfg->>'messagingChannelId','revision',version_value);
   end if;
  end if;
 elsif p_action in ('roster.create','roster.update') then
  if coalesce(p_body->>'requestId','') !~ '^[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}$'
   then raise exception 'PLATFORM_INVALID_INPUT';end if;
  request_id_value:=(p_body->>'requestId')::uuid;
  request_hash:=encode(sha256(convert_to((p_body-'requestId')::text,'UTF8')),'hex');
  perform pg_advisory_xact_lock(hashtextextended(request_id_value::text,0));
  select * into replay from platform_private.requests where request_id=request_id_value;
  if found then
   if replay.actor<>p_actor or replay.operation<>'technician:'||p_action||':'||t.id::text
    or replay.payload_hash<>request_hash then raise exception 'PLATFORM_CONFLICT';end if;
   return replay.result-'tenantId';
  end if;
  roster_name:=btrim(coalesce(p_body->>'name',''));
  roster_gender:=coalesce(p_body->>'gender','unspecified');
  roster_active:=coalesce(p_body->'isActive'='true'::jsonb,true);
  if char_length(roster_name) not between 1 and 80 or roster_name ~ '[[:cntrl:]]'
    or roster_gender not in ('male','female','unspecified')
    or (p_body ? 'isActive' and jsonb_typeof(p_body->'isActive') is distinct from 'boolean')
    or coalesce(p_body->>'sortOrder','0') !~ '^[0-9]{1,4}$'
    or jsonb_typeof(p_body->'serviceIds') is distinct from 'array'
    then raise exception 'PLATFORM_INVALID_INPUT';end if;
  roster_sort:=coalesce((p_body->>'sortOrder')::integer,0);
  if jsonb_array_length(p_body->'serviceIds')>200 or exists(
    select 1 from jsonb_array_elements_text(p_body->'serviceIds') v(x)
    where x is null or x !~ '^[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}$')
   then raise exception 'PLATFORM_INVALID_INPUT';end if;
  select coalesce(array_agg(distinct v.x::uuid),'{}'::uuid[]) into services
   from jsonb_array_elements_text(p_body->'serviceIds') v(x);
  if cardinality(services)<>jsonb_array_length(p_body->'serviceIds') or store_service_id=any(services)
   then raise exception 'PLATFORM_INVALID_INPUT';end if;
  if roster_active and cardinality(services)=0 then raise exception 'TECHNICIAN_SERVICE_REQUIRED';end if;
  execute format('select count(*)::int from (select id from %I.booking_services
   where id=any($1) and is_active and deleted_at is null for share) s',t.runtime_schema) into valid_count using services;
  if valid_count<>cardinality(services) then raise exception 'INVALID_TECHNICIAN_SERVICES';end if;
  if p_action='roster.update' then
   if coalesce(p_body->>'technicianId','') !~ '^[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}$'
    or nullif(p_body->>'expectedUpdatedAt','') is null then raise exception 'PLATFORM_INVALID_INPUT';end if;
   tech_id:=(p_body->>'technicianId')::uuid;
   begin expected_updated:=(p_body->>'expectedUpdatedAt')::timestamptz;
   exception when datetime_field_overflow or invalid_datetime_format then raise exception 'PLATFORM_INVALID_INPUT';end;
   execute format('select updated_at from %I.booking_technicians where id=$1 for update',t.runtime_schema)
    into roster_old_updated using tech_id;
   if roster_old_updated is null then raise exception 'TECHNICIAN_NOT_FOUND';end if;
   if expected_updated is distinct from roster_old_updated then raise exception 'PLATFORM_CONFLICT';end if;
   if not roster_active then
    execute format('select primary_technician_id=$1 from %I.booking_settings where id=1',t.runtime_schema)
     into roster_primary using tech_id;
    if roster_primary then raise exception 'BOOKING_PRIMARY_TECHNICIAN_DISABLED';end if;
   end if;
   select id into existing_applicant from platform_private.technician_applications
    where tenant_id=t.id and technician_id=tech_id for update;
   if not (p_body ? 'applicantId') then chosen_applicant:=existing_applicant;end if;
  end if;
  if existing_applicant is not null and p_body->>'applicantId'=existing_applicant::text then
   chosen_applicant:=existing_applicant;
  elsif coalesce(p_body->>'applicantId','')<>'' then
   if cfg->'enabled' is distinct from 'true'::jsonb then raise exception 'TECHNICIAN_UNAVAILABLE';end if;
   if p_body->>'applicantId' !~ '^[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}$'
    then raise exception 'PLATFORM_INVALID_INPUT';end if;
   select * into s from platform_private.technician_applications where id=(p_body->>'applicantId')::uuid
    and tenant_id=t.id and login_channel_id=cfg->>'loginChannelId' and status='approved'
    and proof_channel_id=cfg->>'messagingChannelId' and proof_revision=(cfg->>'identityRevision')::integer for update;
   if not found then raise exception 'TECHNICIAN_NOT_FOUND';end if;
   if s.technician_id is not null then raise exception 'TECHNICIAN_ALREADY_LINKED';end if;
   if p_body ? 'expectedVersion' and p_body->'expectedVersion' is distinct from to_jsonb(s.version)
    then raise exception 'PLATFORM_CONFLICT';end if;
   chosen_applicant:=s.id;
  end if;
  if tech_id is not null and chosen_applicant is distinct from existing_applicant then
   perform pg_advisory_xact_lock(hashtextextended('technician:availability:'||t.id::text||':'||tech_id::text,0));
   execute format('select exists(select 1 from %1$I.bookings where technician_id=$1
     and status in (''pending'',''confirmed'') and party_size=1 and end_at>$2
     union all select 1 from %1$I.booking_participant_reservations
     where technician_id=$1 and is_active and end_at>$2)',t.runtime_schema)
    into roster_conflict using tech_id,clock_timestamp() at time zone 'Asia/Taipei';
   if roster_conflict then raise exception 'TECHNICIAN_PAIRING_BOOKING_CONFLICT';end if;
   if existing_applicant is not null then
    update platform_private.technician_applications set technician_id=null,version=version+1 where id=existing_applicant;
    update platform_private.technician_schedules set archived_at=clock_timestamp()
     where tenant_id=t.id and technician_id=tech_id and archived_at is null;
    update platform_private.technician_vacations set archived_at=clock_timestamp()
     where tenant_id=t.id and technician_id=tech_id and archived_at is null;
   end if;
  end if;
  begin
   if p_action='roster.update' then
    execute format('update %I.booking_technicians set name=$1,is_active=$2,sort_order=$3,gender=$4,
     allowed_service_ids=$5,updated_at=clock_timestamp() where id=$6
     returning id,jsonb_build_object(''technicianId'',id,''name'',name,''sortOrder'',sort_order,
      ''gender'',gender,''allowedServiceIds'',allowed_service_ids,''isActive'',is_active,''updatedAt'',updated_at)',t.runtime_schema)
     into created_id,roster_result using roster_name,roster_active,roster_sort,roster_gender,services,tech_id;
   else
   execute format('insert into %I.booking_technicians(name,is_active,sort_order,gender,allowed_service_ids,created_by)
    values($1,$2,$3,$4,$5,$6) returning id,jsonb_build_object(''technicianId'',id,''name'',name,
     ''sortOrder'',sort_order,''gender'',gender,''allowedServiceIds'',allowed_service_ids,''isActive'',is_active,''updatedAt'',updated_at)',t.runtime_schema)
    into created_id,roster_result using roster_name,roster_active,roster_sort,roster_gender,services,p_actor;
   end if;
  exception when unique_violation then raise exception 'DUPLICATE_TECHNICIAN';end;
  if chosen_applicant is not null and chosen_applicant is distinct from existing_applicant then
   update platform_private.technician_applications set technician_id=created_id,version=version+1 where id=chosen_applicant;
  end if;
  insert into platform_private.audit_events(actor,tenant_id,action,detail)
   values(p_actor,t.id,'TECHNICIAN_ROSTER_SAVED',jsonb_build_object('technicianId',created_id,
    'previousApplicationId',existing_applicant,'applicationId',chosen_applicant,'operation',p_action));
  insert into platform_private.requests(request_id,actor,operation,payload_hash,result)
   values(request_id_value,p_actor,'technician:'||p_action||':'||t.id::text,request_hash,
    jsonb_build_object(case when p_action='roster.update' then 'updatedTechnicianId' else 'createdTechnicianId' end,created_id,'technician',roster_result,'tenantId',t.id));
  return jsonb_build_object(case when p_action='roster.update' then 'updatedTechnicianId' else 'createdTechnicianId' end,created_id,'technician',roster_result);
 end if;
 select coalesce(jsonb_agg(jsonb_build_object('id',a.id,'displayName',a.display_name,'status',a.status,
    'technicianId',a.technician_id,'version',a.version,'requestedAt',a.requested_at,'reviewedAt',a.reviewed_at)
   order by case when a.status='pending' then 0 else 1 end,a.requested_at desc,a.id),'[]'::jsonb)
 into applications from platform_private.technician_applications a
 where a.tenant_id=t.id and a.login_channel_id=cfg->>'loginChannelId';
 execute format('select coalesce(jsonb_agg(jsonb_build_object(''id'',id,''name'',name,''active'',is_active)
  order by is_active desc,sort_order,name,id),''[]''::jsonb) from %I.booking_technicians',t.runtime_schema) into sources;
 return jsonb_build_object('version',version_value,'canEditSettings',t.owner_line_user_id=p_actor,
  'technician',jsonb_build_object('enabled',coalesce(cfg->'enabled'='true'::jsonb,false),
  'liffId',coalesce(cfg->>'liffId',''),'loginChannelId',coalesce(cfg->>'loginChannelId',''),
  'messagingChannelId',coalesce(cfg->>'messagingChannelId',''),'oaId',coalesce(cfg->>'oaId',''),
  'hasChannelAccessToken',existing_route.tenant_id is not null),'applications',applications,'technicians',sources)
  ||case when notification is null then '{}'::jsonb else jsonb_build_object('notification',notification) end
  ||case when created_id is null then '{}'::jsonb else jsonb_build_object('createdTechnicianId',created_id) end;
end $fn$;

create function platform_private.technician_shift_contains(p_start timestamp,p_end timestamp,p_open time,p_close time)
returns boolean language sql immutable set search_path='' as $fn$
 select p_open is null or p_close is null or exists(
  select 1 from (values (p_start::date),(p_start::date-1)) d(day)
  where p_start>=d.day+p_open and p_end<=d.day+p_close+
   case when p_close<p_open then interval '1 day' else interval '0 days' end
 )
$fn$;

create function public.platform_technician_request(p_tenant_id uuid,p_actor text,p_channel_id text,p_issued_at timestamptz,p_action text,p_body jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $fn$
declare
 t platform_private.tenants; cfg jsonb; s platform_private.technician_applications; tech_id uuid; tech_exists boolean;
 v_name text; v_reason text; v_start date; v_end date; v_open time; v_close time; v_conflict boolean;
 v_id uuid; now_local timestamp:=clock_timestamp() at time zone 'Asia/Taipei';
 hrs jsonb; vacations jsonb:='[]'::jsonb;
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
  perform pg_advisory_xact_lock(hashtextextended('technician:availability:'||t.id::text||':'||tech_id::text,0));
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
 if tech_id is not null then
  select jsonb_build_object('workStartTime',to_char(h.work_start_time,'HH24:MI'),'workEndTime',to_char(h.work_end_time,'HH24:MI'))
   into hrs from platform_private.technician_schedules h where h.tenant_id=t.id and h.technician_id=tech_id and h.archived_at is null;
  if hrs is null then
   execute format('select jsonb_build_object(''workStartTime'',to_char(work_start_time,''HH24:MI''),
    ''workEndTime'',to_char(work_end_time,''HH24:MI'')) from %I.booking_settings where id=1',t.runtime_schema) into hrs;
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('id',v.id,'startDate',v.start_date,'endDate',v.end_date,'reason',v.reason)
    order by v.start_date,v.id),'[]'::jsonb) into vacations from platform_private.technician_vacations v
    where v.tenant_id=t.id and v.technician_id=tech_id and v.archived_at is null and v.end_date>=now_local::date;
 end if;
 return jsonb_build_object('application',case when s.id is null then null else
   jsonb_build_object('status',s.status,'displayName',s.display_name,'linked',tech_id is not null,
    'canReapply',s.status='suspended' and s.reapply_allowed and (s.proof_channel_id is distinct from cfg->>'messagingChannelId'
       or s.proof_revision is distinct from (cfg->>'identityRevision')::integer)) end,
   'schedule',hrs,'vacations',vacations);
end $fn$;

create function public.platform_technician_booking_availability(p_tenant_id uuid,p_technician_ids uuid[],p_date date)
returns jsonb language sql stable security invoker set search_path='' as $fn$
 select jsonb_build_object(
  'schedules',coalesce((select jsonb_agg(jsonb_build_object('technicianId',h.technician_id,
   'workStartTime',to_char(h.work_start_time,'HH24:MI'),'workEndTime',to_char(h.work_end_time,'HH24:MI')))
   from platform_private.technician_schedules h where h.tenant_id=p_tenant_id and h.technician_id=any(p_technician_ids) and h.archived_at is null),'[]'::jsonb),
  'vacations',coalesce((select jsonb_agg(jsonb_build_object('technicianId',v.technician_id,'startDate',v.start_date,'endDate',v.end_date))
   from platform_private.technician_vacations v where v.tenant_id=p_tenant_id and v.technician_id=any(p_technician_ids)
   and v.archived_at is null and v.start_date<=p_date+2 and v.end_date>=p_date),'[]'::jsonb))
$fn$;

-- Apply the exact same availability rules transactionally to all new or moved
-- named assignments, even when a client booked from a stale availability view.
-- AFTER triggers see the canonical generated local timestamps. CASE-free
-- branching avoids referring to fields that do not exist on the other table.
create function platform_private.technician_booking_guard()
returns trigger language plpgsql security definer set search_path='' as $fn$
declare
 t_id uuid; h platform_private.technician_schedules; final_row record; has_participant boolean;
 v_tech uuid; v_start timestamp; v_end timestamp;
begin
 if new.technician_id is null then return new;end if;
 if tg_table_name='bookings' then
  if new.status not in ('pending','confirmed') or new.party_size<>1 then return new;end if;
  if tg_op='UPDATE' then
   if old.status in ('pending','confirmed') and old.party_size=1
     and (old.technician_id,old.start_at,old.end_at) is not distinct from (new.technician_id,new.start_at,new.end_at)
    then return new;end if;
  end if;
  -- Group v2 can create a 1-person parent plus an individual reservation.
  -- Trigger runs deferred on bookings, so compare final row and use the
  -- individual duration when it has authoritative active coverage.
  execute format('select technician_id,start_at,end_at from %I.bookings where id=$1
   and party_size=1 and status in (''pending'',''confirmed'')',tg_table_schema) into final_row using new.id;
  if (final_row.technician_id,final_row.start_at,final_row.end_at) is distinct from (new.technician_id,new.start_at,new.end_at)
   then return new;end if;
  execute format('select exists(select 1 from %I.booking_participant_reservations
   where booking_id=$1 and technician_id=$2 and is_active and start_at=$3)',tg_table_schema)
   into has_participant using new.id,new.technician_id,new.start_at;
  if has_participant then return new;end if;
 elsif tg_table_name='booking_participant_reservations' then
  if not new.is_active then return new;end if;
  if tg_op='UPDATE' then
   if old.is_active and (old.technician_id,old.start_at,old.end_at) is not distinct from (new.technician_id,new.start_at,new.end_at)
    then return new;end if;
  end if;
 else raise exception 'TECHNICIAN_UNAVAILABLE';end if;
 t_id:=tg_argv[0]::uuid;
 -- The installer binds the immutable tenant ID into the trigger. It does
 -- not trust cross-tenant or runtime-supplied input and cannot be called as RPC.
 if tg_table_schema<>'business_'||replace(t_id::text,'-','') then raise exception 'TECHNICIAN_UNAVAILABLE';end if;
 v_tech:=new.technician_id;v_start:=new.start_at;v_end:=new.end_at;
 perform pg_advisory_xact_lock(hashtextextended('technician:availability:'||t_id::text||':'||v_tech::text,0));
 select * into h from platform_private.technician_schedules where tenant_id=t_id and technician_id=v_tech and archived_at is null;
 if not platform_private.technician_shift_contains(v_start,v_end,h.work_start_time,h.work_end_time)
   or exists(select 1 from platform_private.technician_vacations v where v.tenant_id=t_id and v.technician_id=v_tech
      and v.archived_at is null and v.start_date::timestamp<v_end and (v.end_date+1)::timestamp>v_start)
 then raise exception 'BOOKING_TECHNICIAN_UNAVAILABLE';end if;
 return new;
end $fn$;

create function platform_private.install_technician_booking_guard(p_tenant_id uuid,p_schema text)
returns void language plpgsql security invoker set search_path='' as $fn$
begin
 if p_schema<>'business_'||replace(p_tenant_id::text,'-','') then raise exception 'TECHNICIAN_UNAVAILABLE';end if;
 execute format('drop trigger if exists technician_availability_guard on %I.bookings',p_schema);
 execute format('create constraint trigger technician_availability_guard after insert or update
  on %I.bookings deferrable initially deferred for each row execute function platform_private.technician_booking_guard(%L)',p_schema,p_tenant_id);
 execute format('create or replace trigger technician_availability_guard after insert or update
  on %I.booking_participant_reservations for each row execute function platform_private.technician_booking_guard(%L)',p_schema,p_tenant_id);
end $fn$;
create function platform_private.provision_technician_booking_guard()
returns trigger language plpgsql security definer set search_path='' as $fn$
begin
 if new.runtime_schema is not null and new.runtime_schema is distinct from old.runtime_schema then
  perform platform_private.install_technician_booking_guard(new.id,new.runtime_schema);
 end if;
 return new;
end $fn$;
create trigger provision_technician_booking_guard after update of runtime_schema on platform_private.tenants
 for each row execute function platform_private.provision_technician_booking_guard();
do $install$
declare t record;
begin
 for t in select id,runtime_schema from platform_private.tenants where runtime_schema is not null order by runtime_schema loop
  perform platform_private.install_technician_booking_guard(t.id,t.runtime_schema);
 end loop;
end $install$;

revoke all on function platform_private.technician_tenant(uuid),
 platform_private.technician_shift_contains(timestamp,timestamp,time,time),
 platform_private.technician_booking_guard(),platform_private.install_technician_booking_guard(uuid,text),
 platform_private.provision_technician_booking_guard(),public.platform_technician_public(text),
 public.platform_technician_credentials(uuid,text,integer),public.platform_technician_admin(text,uuid,timestamptz,text,jsonb),
 public.platform_technician_request(uuid,text,text,timestamptz,text,jsonb),
 public.platform_technician_booking_availability(uuid,uuid[],date) from public,anon,authenticated;
grant execute on function platform_private.technician_tenant(uuid),
 platform_private.technician_shift_contains(timestamp,timestamp,time,time),public.platform_technician_public(text),
 public.platform_technician_credentials(uuid,text,integer),public.platform_technician_admin(text,uuid,timestamptz,text,jsonb),
 public.platform_technician_request(uuid,text,text,timestamptz,text,jsonb),
 public.platform_technician_booking_availability(uuid,uuid[],date) to service_role;
notify pgrst,'reload schema';

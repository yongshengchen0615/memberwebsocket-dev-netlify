-- Rotate the dispatch generation and session cutoff across a disable/enable.
-- The route identity does not change, so approved pairings remain configured.
create function platform_private.revoke_technician_on_feature_disable()
returns trigger language plpgsql security definer set search_path='' as $fn$
begin
 update platform_private.technician_routes
 set config=config||jsonb_build_object(
   'revision',coalesce((config->>'revision')::integer,1)+1,
   'accessRevokedBefore',greatest((config->>'accessRevokedBefore')::timestamptz,clock_timestamp()))
 where tenant_id=new.id;
 return new;
end $fn$;
revoke all on function platform_private.revoke_technician_on_feature_disable() from public,anon,authenticated,service_role;
create trigger technician_feature_revocation after update of features
on platform_private.tenants for each row
when ((old.features->'booking'='true'::jsonb and new.features->'booking' is distinct from 'true'::jsonb)
   or (old.features->'technician' is distinct from 'false'::jsonb and new.features->'technician'='false'::jsonb))
execute function platform_private.revoke_technician_on_feature_disable();

create or replace function platform_private.technician_tenant(p_id uuid)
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
    or t.features->'booking' is distinct from 'true'::jsonb or t.features->'technician'='false'::jsonb or t.expires_at<=clock_timestamp()
 then raise exception 'TECHNICIAN_UNAVAILABLE';end if;
 return t;
end $fn$;

create or replace function public.platform_technician_admin(p_actor text,p_tenant_id uuid,p_issued_at timestamptz,p_action text,p_body jsonb)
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
 if t.features->'booking' is distinct from 'true'::jsonb or t.features->'technician'='false'::jsonb or t.runtime_schema is null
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

create or replace function public.platform_technician_roster_lifecycle(
 p_actor text,p_tenant_id uuid,p_issued_at timestamptz,p_action text,
 p_technician_id uuid,p_expected_updated_at timestamptz,p_expected_application_id uuid,p_request_id uuid
) returns jsonb language plpgsql security invoker set search_path='' as $fn$
declare t platform_private.tenants; link uuid; previous timestamptz; removed timestamptz;
 active boolean; current_updated timestamptz; blocked boolean; primary_selected boolean; request_hash text; audit_action text;
 replay platform_private.requests; result jsonb;
begin
 if p_action is null or p_action not in ('roster.unlink','roster.remove') or p_technician_id is null
    or p_expected_updated_at is null or not isfinite(p_expected_updated_at) or p_request_id is null
    or (p_action='roster.unlink' and p_expected_application_id is null)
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
 if t.features->'booking' is distinct from 'true'::jsonb or t.features->'technician'='false'::jsonb or t.runtime_schema is null
    or t.runtime_schema !~ '^business_[0-9a-f]{32}$' then raise exception 'TECHNICIAN_UNAVAILABLE';end if;

 request_hash:=encode(sha256(convert_to(jsonb_build_array(
   p_technician_id,p_expected_updated_at,p_expected_application_id)::text,'UTF8')),'hex');
 perform pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));
 select * into replay from platform_private.requests where request_id=p_request_id;
 if found then
   if replay.actor<>p_actor or replay.operation<>'technician:'||p_action||':'||t.id::text
      or replay.payload_hash<>request_hash then raise exception 'PLATFORM_CONFLICT';end if;
   return replay.result-'tenantId';
 end if;
 -- Match technician portal lock ordering: application before roster.
 select id into link from platform_private.technician_applications
  where tenant_id=t.id and technician_id=p_technician_id for update;
 if p_action='roster.unlink' and link is distinct from p_expected_application_id then
   raise exception 'PLATFORM_CONFLICT';
 end if;

 execute format('select updated_at,is_active,removed_at from %I.booking_technicians where id=$1 for update',t.runtime_schema)
  into previous,active,removed using p_technician_id;
 if previous is null or removed is not null then raise exception 'TECHNICIAN_NOT_FOUND';end if;
 if previous is distinct from p_expected_updated_at then raise exception 'PLATFORM_CONFLICT';end if;
 if p_action='roster.remove' then
  if active then raise exception 'TECHNICIAN_MUST_BE_DISABLED';end if;
  execute format('select exists(select 1 from %I.booking_settings where primary_technician_id=$1)',t.runtime_schema)
   into primary_selected using p_technician_id;
  if primary_selected then raise exception 'BOOKING_PRIMARY_TECHNICIAN_DISABLED';end if;
 end if;
 perform pg_advisory_xact_lock(hashtextextended('technician:availability:'||t.id::text||':'||p_technician_id::text,0));
 execute format('select exists(select 1 from %1$I.bookings where technician_id=$1
   and status in (''pending'',''confirmed'') and party_size=1 and end_at>$2
   union all select 1 from %1$I.booking_participant_reservations r join %1$I.bookings b on b.id=r.booking_id
   where r.technician_id=$1 and r.is_active and r.end_at>$2 and b.status in (''pending'',''confirmed''))',t.runtime_schema)
  into blocked using p_technician_id,clock_timestamp() at time zone 'Asia/Taipei';
 if blocked then raise exception 'TECHNICIAN_PAIRING_BOOKING_CONFLICT';end if;

 if link is not null then
  update platform_private.technician_applications set technician_id=null,version=version+1 where id=link;
 end if;
 -- Remove current settings, never inherit them when the same person is
 -- assigned again. Keep unrelated historical archives and booking rows.
 delete from platform_private.technician_schedules where tenant_id=t.id and technician_id=p_technician_id and archived_at is null;
 delete from platform_private.technician_vacations where tenant_id=t.id and technician_id=p_technician_id and archived_at is null;
 if p_action='roster.remove' then
  execute format('update %I.booking_technicians set removed_at=clock_timestamp(),updated_at=clock_timestamp() where id=$1',t.runtime_schema)
   using p_technician_id;
  audit_action:='TECHNICIAN_ROSTER_REMOVED';
 else
  execute format('update %I.booking_technicians set updated_at=clock_timestamp() where id=$1 returning updated_at',t.runtime_schema)
   into current_updated using p_technician_id;
  audit_action:='TECHNICIAN_ROSTER_UNLINKED';
 end if;
 result:=jsonb_build_object('technicianId',p_technician_id,'removed',p_action='roster.remove','unlinked',link is not null,'updatedAt',current_updated);
 insert into platform_private.audit_events(actor,tenant_id,action,detail)
  values(p_actor,t.id,audit_action,jsonb_build_object('technicianId',p_technician_id,'previousApplicationId',link));
 insert into platform_private.requests(request_id,actor,operation,payload_hash,result)
  values(p_request_id,p_actor,'technician:'||p_action||':'||t.id::text,request_hash,result||jsonb_build_object('tenantId',t.id));
 return result;
end $fn$;

create or replace function platform_private.technician_notice_projection(p_tenant_id uuid,p_booking_id uuid)
returns table(event_key text,recipient text,messaging_channel_id text,revision integer,start_at text,end_at text)
language plpgsql stable security definer set search_path='' as $fn$
declare s text;
begin
 select t.runtime_schema into s from platform_private.tenants t
 join platform_private.admin_qualifications q on q.applicant_line_user_id=t.owner_line_user_id and q.status='approved'
 where t.id=p_tenant_id and t.status='active' and (t.expires_at is null or t.expires_at>clock_timestamp())
   and t.features->>'booking'='true' and t.features->'technician' is distinct from 'false'::jsonb;
 if s is null or s !~ '^business_[0-9a-f]{32}$' then return; end if;
 if not exists(select 1 from platform_private.technician_routes r
      where r.tenant_id=p_tenant_id and r.config->>'enabled'='true' and r.envelope is not null) then return;end if;
 return query execute format($sql$
 with current_booking as (
   select b.id,b.technician_id,b.party_size,b.start_at,b.end_at
   from %1$I.bookings b
   where b.id=$1 and b.status='confirmed' and b.start_at is not null and b.end_at is not null
     and not exists(select 1 from %1$I.members m where m.id in (b.member_id,b.service_recipient_member_id)
       and m.is_test_account is true)
 ), assignments as (
   select p.technician_id,p.start_at,p.end_at
   from %1$I.booking_participant_reservations p join current_booking b on b.id=p.booking_id
   where p.is_active and p.start_at is not null and p.end_at is not null
   union
   select b.technician_id,b.start_at,b.end_at from current_booking b
   where b.party_size=1 and b.technician_id is not null and not exists(
     select 1 from %1$I.booking_participant_reservations p where p.booking_id=b.id and p.is_active)
 )
 select 'technician:'||$1::text||':'||md5(concat_ws(':',x.technician_id,a.id,a.version,
     r.config->>'revision',extract(epoch from x.start_at),extract(epoch from x.end_at))),
   a.line_user_id,r.messaging_channel_id,(r.config->>'revision')::integer,
   to_char(x.start_at,'YYYY-MM-DD HH24:MI'),to_char(x.end_at,'YYYY-MM-DD HH24:MI')
 from assignments x join %1$I.booking_technicians k on k.id=x.technician_id and k.is_active
 join platform_private.technician_applications a on a.tenant_id=$2 and a.technician_id=k.id and a.status='approved'
 join platform_private.technician_routes r on r.tenant_id=a.tenant_id and r.config->>'enabled'='true' and r.envelope is not null
 where a.line_user_id ~ '^U[0-9a-f]{32}$' and a.login_channel_id=r.config->>'loginChannelId'
   and a.proof_channel_id=r.messaging_channel_id and to_jsonb(a.proof_revision)=r.config->'identityRevision'
   and x.start_at>timezone('Asia/Taipei', clock_timestamp()) and x.end_at>x.start_at
 $sql$,s) using p_booking_id,p_tenant_id;
end $fn$;


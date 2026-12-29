-- Outbound-only OA. The singleton credential is never copied into merchant
-- secrets, registered for inbound webhooks or returned to a browser.
create table platform_private.default_frontdesk_notification(
 singleton boolean primary key default true check(singleton),
 version integer not null default 1 check(version>0),
 identity_version integer not null default 1 check(identity_version>0),
 enabled boolean not null default false,
 channel_id text check(channel_id ~ '^[0-9]{5,30}$'),
 oa_id text check(oa_id ~ '^@[A-Za-z0-9._-]{3,40}$'),
 bot_user_id text check(bot_user_id ~ '^U[0-9a-f]{32}$'),
 envelope jsonb check(jsonb_typeof(envelope)='object'),
 check(not enabled or (channel_id is not null and oa_id is not null and bot_user_id is not null and envelope is not null))
);
insert into platform_private.default_frontdesk_notification(singleton) values(true);
create table platform_private.frontdesk_notification_source(
 tenant_id uuid primary key references platform_private.tenants(id) on delete cascade,
 mode text not null check(mode in ('default','custom')),
 version integer not null check(version>0)
);
create table platform_private.frontdesk_notification_proofs(
 staff_id uuid primary key references platform_private.frontdesk_staff(id) on delete cascade,
 source_key text not null,
 verified_at timestamptz not null default clock_timestamp()
);
alter table platform_private.default_frontdesk_notification enable row level security;
alter table platform_private.frontdesk_notification_source enable row level security;
alter table platform_private.frontdesk_notification_proofs enable row level security;
revoke all on platform_private.default_frontdesk_notification,platform_private.frontdesk_notification_source,
 platform_private.frontdesk_notification_proofs from public,anon,authenticated;
grant select,update on platform_private.default_frontdesk_notification to service_role;
grant select,insert,update on platform_private.frontdesk_notification_source,
 platform_private.frontdesk_notification_proofs to service_role;

create function public.platform_root_default_frontdesk_get(p_actor text)
returns jsonb language plpgsql set search_path='' as $fn$
begin
 if not public.platform_is_super_admin(p_actor) then raise exception 'PLATFORM_ADMIN_REQUIRED';end if;
 return (select jsonb_build_object('version',d.version,'enabled',d.enabled,'messagingChannelId',d.channel_id,
   'oaId',d.oa_id,'hasChannelAccessToken',d.envelope is not null)
   from platform_private.default_frontdesk_notification d where singleton);
end $fn$;

create function public.platform_root_default_frontdesk_save(p_actor text,p_expected_version integer,p_request_id uuid,
 p_payload_hash text,p_enabled boolean,p_channel_id text,p_oa_id text,p_bot_user_id text,p_envelope jsonb)
returns jsonb language plpgsql set search_path='' as $fn$
declare d platform_private.default_frontdesk_notification;r platform_private.requests;v jsonb;
begin
 if not public.platform_is_super_admin(p_actor) then raise exception 'PLATFORM_ADMIN_REQUIRED';end if;
 if p_expected_version is null or p_expected_version<1 or p_request_id is null
   or coalesce(p_payload_hash,'') !~ '^[a-f0-9]{64}$' or p_enabled is null
 then raise exception 'PLATFORM_INVALID_INPUT';end if;
 perform pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));
 select * into r from platform_private.requests where request_id=p_request_id;
 if found then
  if r.actor<>p_actor or r.operation<>'root_default_frontdesk_notification' or r.payload_hash<>p_payload_hash
  then raise exception 'PLATFORM_REQUEST_CONFLICT';end if;
  return r.result;
 end if;
 select * into strict d from platform_private.default_frontdesk_notification where singleton for update;
 if d.version<>p_expected_version then raise exception 'PLATFORM_CONFLICT';end if;
 if p_enabled and (coalesce(p_channel_id,'') !~ '^[0-9]{5,30}$' or
    (p_envelope is null and (d.channel_id is distinct from p_channel_id or d.envelope is null)) or
    (p_envelope is not null and (jsonb_typeof(p_envelope) is distinct from 'object'
    or coalesce(p_bot_user_id,'') !~ '^U[0-9a-f]{32}$' or coalesce(p_oa_id,'') !~ '^@[A-Za-z0-9._-]{3,40}$')))
 then raise exception 'FRONTDESK_TOKEN_REQUIRED';end if;
 update platform_private.default_frontdesk_notification
 set version=d.version+1,enabled=p_enabled,
     identity_version=d.identity_version+case when d.enabled is distinct from p_enabled
       or (p_envelope is not null and (d.channel_id is distinct from p_channel_id or d.bot_user_id is distinct from p_bot_user_id))
       then 1 else 0 end,
     channel_id=case when p_enabled then p_channel_id else d.channel_id end,
     oa_id=case when p_enabled then coalesce(p_oa_id,d.oa_id) else d.oa_id end,
     bot_user_id=case when p_enabled then coalesce(p_bot_user_id,d.bot_user_id) else d.bot_user_id end,
     envelope=case when p_enabled then coalesce(p_envelope,d.envelope) else d.envelope end
 where singleton returning * into d;
 v:=public.platform_root_default_frontdesk_get(p_actor);
 insert into platform_private.requests(request_id,actor,operation,payload_hash,result)
 values(p_request_id,p_actor,'root_default_frontdesk_notification',p_payload_hash,v);
 insert into platform_private.audit_events(actor,tenant_id,action,detail) values(p_actor,null,'ROOT_DEFAULT_FRONTDESK_NOTIFICATION_UPDATED',
   jsonb_build_object('enabled',d.enabled,'channelId',d.channel_id,'version',d.version));
 return v;
end $fn$;

create function platform_private.frontdesk_effective_notification(t platform_private.tenants)
returns jsonb language plpgsql stable set search_path='' as $fn$
declare s platform_private.frontdesk_notification_source;d platform_private.default_frontdesk_notification;
 n platform_private.module_notification_routes;cfg jsonb:=t.module_line#>'{booking,frontdesk}';
begin
 select * into s from platform_private.frontdesk_notification_source where tenant_id=t.id;
 if s.mode='default' then
  select * into d from platform_private.default_frontdesk_notification where singleton;
  return jsonb_build_object('mode','default','tracked',true,'enabled',d.enabled and coalesce(cfg->>'enabled'='true',false),
   'channelId',d.channel_id,'oaId',d.oa_id,'key','default:'||s.version||':'||d.identity_version,
   'envelope',case when d.enabled then d.envelope else null end);
 end if;
 select * into n from platform_private.module_notification_routes
  where tenant_id=t.id and feature='booking' and purpose='frontdesk';
 return jsonb_build_object('mode','custom','tracked',s.tenant_id is not null,
  'enabled',coalesce(n.mode='custom' and n.envelope is not null and cfg->>'enabled'='true',false),
  'channelId',n.channel_id,'oaId',cfg->>'oaId','key','custom:'||coalesce(s.version,0)||':'||n.channel_id,
  'envelope',case when n.mode='custom' then n.envelope else null end);
end $fn$;

create function public.platform_frontdesk_notification_details(p_actor text,p_tenant_id uuid,p_issued_at timestamptz)
returns jsonb language plpgsql set search_path='' as $fn$
declare t platform_private.tenants; r jsonb; d platform_private.default_frontdesk_notification;
begin
 t:=platform_private.require_frontdesk_settings_access(p_actor,p_tenant_id,p_issued_at);
 r:=platform_private.frontdesk_effective_notification(t);
 select * into d from platform_private.default_frontdesk_notification where singleton;
 return jsonb_build_object('mode',r->'mode','enabled',r->'enabled','defaultAvailable',d.enabled,
  'defaultChannelId',case when d.enabled then d.channel_id end,'defaultOaId',case when d.enabled then d.oa_id end);
end $fn$;

create function platform_private.frontdesk_staff_source_json(s platform_private.frontdesk_staff,t platform_private.tenants)
returns jsonb language plpgsql stable set search_path='' as $fn$
declare r jsonb; v jsonb;
begin
 v:=platform_private.frontdesk_staff_json(s);
 r:=platform_private.frontdesk_effective_notification(t);
 if r->>'tracked' is distinct from 'true' then return v;end if;
 return v||jsonb_build_object('notificationVerified',r->>'enabled'='true' and
  s.login_channel_id=t.module_line#>>'{booking,frontdesk,loginChannelId}' and
  exists(select 1 from platform_private.frontdesk_notification_proofs p where p.staff_id=s.id and p.source_key=r->>'key'));
end $fn$;

create function public.platform_frontdesk_default_opt_in(p_actor text,p_tenant_id uuid,p_issued_at timestamptz,
 p_expected_version integer,p_request_id uuid,p_payload_hash text,p_login_channel text,p_liff_id text,p_enabled boolean)
returns jsonb language plpgsql set search_path='' as $fn$
declare t platform_private.tenants; cfg jsonb; d platform_private.default_frontdesk_notification; r platform_private.requests; v jsonb; changed boolean;
begin
 t:=platform_private.require_frontdesk_settings_access(p_actor,p_tenant_id,p_issued_at);
 if coalesce(p_login_channel,'') !~ '^[0-9]{5,30}$' or coalesce(p_liff_id,'') !~ '^[0-9]{5,30}-[A-Za-z0-9_-]+$'
   or split_part(p_liff_id,'-',1)<>p_login_channel or p_expected_version is null or p_request_id is null
   or coalesce(p_payload_hash,'') !~ '^[a-f0-9]{64}$' or p_enabled is null
 then raise exception 'PLATFORM_INVALID_INPUT';end if;
 perform pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));
 select * into r from platform_private.requests where request_id=p_request_id;
 if found then
  if r.actor<>p_actor or r.operation<>'frontdesk_default:'||t.id or r.payload_hash<>p_payload_hash
   then raise exception 'FRONTDESK_REQUEST_CONFLICT';end if;
  return r.result;
 end if;
 if t.version<>p_expected_version then raise exception 'PLATFORM_CONFLICT';end if;
 select * into strict d from platform_private.default_frontdesk_notification where singleton for share;
 if p_enabled and not d.enabled then raise exception 'FRONTDESK_DEFAULT_NOT_CONFIGURED';end if;
 cfg:=coalesce(t.module_line#>'{booking,frontdesk}','{}');
 -- The opt-in does not transfer Login identity or change existing grants.
 if cfg->>'loginChannelId' is not null and cfg->>'loginChannelId'<>p_login_channel
 then raise exception 'PLATFORM_IMMUTABLE_IDENTITY';end if;
 if t.module_line->'booking' is null and t.credentials_configured then
  insert into platform_private.module_secrets(tenant_id,feature,envelope,credential_scope)
  select t.id,'booking',x.envelope,'tenant' from platform_private.tenant_secrets x where x.tenant_id=t.id
  on conflict(tenant_id,feature) do nothing;
 end if;
 changed:=not exists(select 1 from platform_private.frontdesk_notification_source x where x.tenant_id=t.id and x.mode='default')
   or cfg->>'enabled' is distinct from p_enabled::text;
 cfg:=cfg||jsonb_build_object('loginChannelId',p_login_channel,'liffId',p_liff_id,'enabled',p_enabled,'revision',t.version+1);
 insert into platform_private.frontdesk_notification_source(tenant_id,mode,version) values(t.id,'default',1)
 on conflict(tenant_id) do update set mode='default',
  version=platform_private.frontdesk_notification_source.version+
    case when platform_private.frontdesk_notification_source.mode<>'default' or
      t.module_line#>>'{booking,frontdesk,enabled}' is distinct from p_enabled::text then 1 else 0 end;
 update platform_private.tenants set module_line=jsonb_set(coalesce(module_line,'{}'),'{booking}',
  coalesce(module_line->'booking',jsonb_build_object('line',line_config,'credentialsConfigured',credentials_configured))
  ||jsonb_build_object('frontdesk',cfg)),version=version+1,updated_at=clock_timestamp(),updated_by=p_actor where id=t.id;
 if changed then
  execute format('update %I.notice_outbox set status=''skipped'',last_error=''FRONTDESK_NOTIFICATION_SOURCE_CHANGED''
   where channel=''frontdesk'' and status in (''pending'',''sending'')',t.runtime_schema);
 end if;
 v:=public.platform_frontdesk_admin(p_actor,p_tenant_id,p_issued_at,'get','{}');
 insert into platform_private.requests(request_id,actor,operation,payload_hash,result)
 values(p_request_id,p_actor,'frontdesk_default:'||t.id,p_payload_hash,v);
 insert into platform_private.audit_events(actor,tenant_id,action,detail) values(p_actor,t.id,'FRONTDESK_DEFAULT_OPT_IN',
   jsonb_build_object('enabled',p_enabled,'defaultVersion',d.version));
 return v;
end $fn$;

-- Switching back happens inside the existing custom settings transaction,
-- including the legacy replay/authorization guards; an old replay must never
-- switch source again or delete queued items.
do $patch$
declare def text; at_stmt constant text:='cfg:=t.module_line->''booking''->''frontdesk'';';
 projection constant text:='v:=jsonb_build_object(''version'',t.version,''frontdesk'',';
begin
 select pg_get_functiondef('public.platform_frontdesk_admin(text,uuid,timestamptz,text,jsonb)'::regprocedure) into strict def;
 if position(at_stmt in def)=0 or position(projection in def)=0 then raise exception 'FRONTDESK_SOURCE_CONTRACT_CHANGED';end if;
 def:=replace(def,projection,'v:=jsonb_build_object(''version'',t.version,''notificationSource'',public.platform_frontdesk_notification_details(p_actor,p_tenant_id,p_issued_at),''frontdesk'',');
 if position('platform_private.frontdesk_staff_json(x)' in def)=0 then raise exception 'FRONTDESK_STAFF_SOURCE_CONTRACT_CHANGED';end if;
 def:=replace(def,'platform_private.frontdesk_staff_json(x)','platform_private.frontdesk_staff_source_json(x,t)');
 def:=replace(def,at_stmt,at_stmt||$switch$
  update platform_private.frontdesk_notification_source set mode='custom',version=version+1
   where tenant_id=t.id and mode='default';
  if found then
   execute format('update %I.notice_outbox set status=''skipped'',last_error=''FRONTDESK_NOTIFICATION_SOURCE_CHANGED''
    where channel=''frontdesk'' and status in (''pending'',''sending'')',t.runtime_schema);
  end if;
$switch$);
 execute def;
end $patch$;

create or replace function public.platform_frontdesk_context(p_slug text)
returns jsonb language plpgsql security invoker set search_path='' as $fn$
declare t platform_private.tenants;r jsonb;cfg jsonb;
begin
 select * into t from platform_private.tenants where slug=p_slug;
 t:=platform_private.frontdesk_tenant(t.id);
 cfg:=coalesce(t.module_line#>'{booking,frontdesk}','{}');
 r:=platform_private.frontdesk_effective_notification(t);
 if r->>'tracked'='true' then
  cfg:=cfg||jsonb_build_object('notificationSource',r->'mode','notificationReady',r->'enabled','oaId',r->'oaId');
 end if;
 return jsonb_build_object('id',t.id,'slug',t.slug,'name',t.name,'frontdesk',cfg);
end $fn$;

create function public.platform_frontdesk_notification_route(p_tenant_id uuid)
returns jsonb language plpgsql set search_path='' as $fn$
declare t platform_private.tenants;
begin
 t:=platform_private.frontdesk_tenant(p_tenant_id);
 return platform_private.frontdesk_effective_notification(t);
end $fn$;

create function public.platform_frontdesk_notification_proof(p_tenant_id uuid,p_actor text,p_channel_id text,
 p_issued_at timestamptz,p_source_key text,p_display_name text)
returns jsonb language plpgsql set search_path='' as $fn$
declare t platform_private.tenants;r jsonb;cfg jsonb;v jsonb;s platform_private.frontdesk_staff;
begin
 t:=platform_private.frontdesk_tenant(p_tenant_id);
 -- Keep the root route locked through verification commit, not through the
 -- external request. That request is fenced by the seen route identity key.
 perform 1 from platform_private.default_frontdesk_notification where singleton for share;
 r:=platform_private.frontdesk_effective_notification(t);
 if r->>'tracked' is distinct from 'true' or r->>'enabled' is distinct from 'true'
    or r->>'key' is distinct from p_source_key then raise exception 'FRONTDESK_OA_STALE';end if;
 cfg:=t.module_line#>'{booking,frontdesk}';
 v:=public.platform_frontdesk_request(p_tenant_id,p_actor,p_channel_id,p_issued_at,'apply',
  jsonb_build_object('oaVerified',true,'verifiedConfigRevision',cfg->'revision',
   'verifiedMessagingChannelId',cfg->'messagingChannelId','displayName',p_display_name));
 select * into s from platform_private.frontdesk_staff
  where tenant_id=t.id and login_channel_id=p_channel_id and line_user_id=p_actor for update;
 if not found or s.status not in ('pending','approved') or
   p_issued_at<=coalesce(s.access_revoked_before,'-infinity')
 then raise exception 'FRONTDESK_OA_REQUIRED';end if;
 insert into platform_private.frontdesk_notification_proofs(staff_id,source_key) values(s.id,p_source_key)
 on conflict(staff_id) do update set source_key=excluded.source_key,verified_at=clock_timestamp()
 where platform_private.frontdesk_notification_proofs.source_key<>excluded.source_key;
 return jsonb_set(v,'{staff,notificationVerified}','true');
end $fn$;

create function public.platform_frontdesk_notification_binding(p_tenant_id uuid,p_actor text,p_channel_id text,p_issued_at timestamptz)
returns boolean language plpgsql set search_path='' as $fn$
declare t platform_private.tenants;r jsonb;
begin
 t:=platform_private.frontdesk_tenant(p_tenant_id);
 r:=platform_private.frontdesk_effective_notification(t);
 if p_channel_id is distinct from t.module_line#>>'{booking,frontdesk,loginChannelId}'
   or p_issued_at is null or p_issued_at<=coalesce(t.access_revoked_before,'-infinity')
   or r->>'enabled' is distinct from 'true' then return false;end if;
 return exists(select 1 from platform_private.frontdesk_staff s join platform_private.frontdesk_notification_proofs p on p.staff_id=s.id
   where s.tenant_id=t.id and s.line_user_id=p_actor and s.login_channel_id=p_channel_id and s.status in ('pending','approved')
     and p.source_key=r->>'key' and p_issued_at>coalesce(s.access_revoked_before,'-infinity'));
end $fn$;

create function public.platform_frontdesk_notification_claim_route(p_tenant_id uuid,p_actor text,p_id uuid,p_attempt integer)
returns jsonb language plpgsql set search_path='' as $fn$
declare t platform_private.tenants;r jsonb;v jsonb;after_proof timestamptz;job_created_at timestamptz;
begin
 t:=platform_private.frontdesk_tenant(p_tenant_id);
 v:=public.platform_frontdesk_delivery(p_tenant_id,p_actor);
 if v->>'allowed' is distinct from 'true' then return v;end if;
 r:=platform_private.frontdesk_effective_notification(t);
 if r->>'tracked' is distinct from 'true' then return v;end if;
 if r->>'enabled' is distinct from 'true' then return '{"allowed":false}';end if;
 select p.verified_at into after_proof
  from platform_private.frontdesk_staff s join platform_private.frontdesk_notification_proofs p on p.staff_id=s.id
  where s.tenant_id=t.id and s.line_user_id=p_actor and s.status='approved'
    and s.login_channel_id=t.module_line#>>'{booking,frontdesk,loginChannelId}' and p.source_key=r->>'key';
 if after_proof is null then return '{"allowed":false}';end if;
 execute format('select created_at from %I.notice_outbox where id=$1
   and attempt_count=$2 and channel=''frontdesk'' and status=''sending'' and recipient=$3',t.runtime_schema)
 into job_created_at using p_id,p_attempt,p_actor;
 -- A job claimed or created prior to a fresh proof must never reach the new
 -- recipient route (including root-OA rotation and re-enabling).
 if job_created_at is null or job_created_at<after_proof then return '{"allowed":false}';end if;
 return v||jsonb_build_object('mode',r->'mode','envelope',r->'envelope');
end $fn$;

revoke all on function public.platform_root_default_frontdesk_get(text),
 public.platform_root_default_frontdesk_save(text,integer,uuid,text,boolean,text,text,text,jsonb),
 platform_private.frontdesk_effective_notification(platform_private.tenants),
 platform_private.frontdesk_staff_source_json(platform_private.frontdesk_staff,platform_private.tenants),
 public.platform_frontdesk_notification_details(text,uuid,timestamptz),
 public.platform_frontdesk_default_opt_in(text,uuid,timestamptz,integer,uuid,text,text,text,boolean),
 public.platform_frontdesk_notification_route(uuid),
 public.platform_frontdesk_notification_proof(uuid,text,text,timestamptz,text,text),
 public.platform_frontdesk_notification_binding(uuid,text,text,timestamptz),
 public.platform_frontdesk_notification_claim_route(uuid,text,uuid,integer) from public,anon,authenticated;
grant execute on function public.platform_root_default_frontdesk_get(text),
 public.platform_root_default_frontdesk_save(text,integer,uuid,text,boolean,text,text,text,jsonb),
 platform_private.frontdesk_effective_notification(platform_private.tenants),
 platform_private.frontdesk_staff_source_json(platform_private.frontdesk_staff,platform_private.tenants),
 public.platform_frontdesk_notification_details(text,uuid,timestamptz),
 public.platform_frontdesk_default_opt_in(text,uuid,timestamptz,integer,uuid,text,text,text,boolean),
 public.platform_frontdesk_notification_route(uuid),
 public.platform_frontdesk_notification_proof(uuid,text,text,timestamptz,text,text),
 public.platform_frontdesk_notification_binding(uuid,text,text,timestamptz),
 public.platform_frontdesk_notification_claim_route(uuid,text,uuid,integer) to service_role;
notify pgrst,'reload schema';

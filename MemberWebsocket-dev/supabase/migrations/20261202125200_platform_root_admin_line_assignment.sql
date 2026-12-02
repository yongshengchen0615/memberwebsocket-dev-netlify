-- Root-managed staged admin login and booking-admin notification.
-- Staging a login Channel does not change the currently working LIFF.
create table if not exists platform_private.root_admin_line_assignments (
  tenant_id uuid primary key references platform_private.tenants(id) on delete cascade,
  login_channel_id text not null check (login_channel_id ~ '^[0-9]{5,30}$'),
  assigned_by text not null,
  assigned_at timestamptz not null default clock_timestamp(),
  confirmed_at timestamptz
);
create unique index if not exists root_admin_line_login_channel_unique on platform_private.root_admin_line_assignments(login_channel_id);
alter table platform_private.root_admin_line_assignments enable row level security;
revoke all on platform_private.root_admin_line_assignments from public, anon, authenticated;

create or replace function public.platform_root_configure_admin_line(
 p_actor text, p_tenant_id uuid, p_expected_version integer,
 p_request_id uuid, p_payload_hash text, p_login_channel_id text,
 p_notification_mode text, p_notification_channel_id text, p_envelope jsonb default null
) returns jsonb language plpgsql set search_path = '' as $fn$
declare
 t platform_private.tenants;
 r platform_private.requests;
 existing_route platform_private.module_notification_routes;
 summary jsonb;
begin
 if not public.platform_is_super_admin(p_actor) then raise exception 'PLATFORM_ADMIN_REQUIRED'; end if;
 if p_tenant_id is null or p_request_id is null or p_expected_version is null or p_expected_version < 1
   or p_payload_hash is null or p_payload_hash !~ '^[a-f0-9]{64}$'
   or p_login_channel_id is null or p_login_channel_id !~ '^[0-9]{5,30}$'
   or p_notification_mode is null or p_notification_mode not in ('custom','disabled')
   or (p_notification_mode = 'custom' and
      (p_notification_channel_id is null or p_notification_channel_id !~ '^[0-9]{5,30}$'))
   or (p_notification_mode = 'disabled' and
      (p_notification_channel_id is not null or p_envelope is not null))
 then raise exception 'PLATFORM_INVALID_INPUT'; end if;
 perform pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));
 select * into r from platform_private.requests where request_id=p_request_id;
 if found then
   if r.actor<>p_actor or r.operation<>'root_admin_line'
      or r.payload_hash<>p_payload_hash then raise exception 'PLATFORM_REQUEST_CONFLICT'; end if;
   return r.result;
 end if;
 select * into t from platform_private.tenants where id=p_tenant_id for update;
 if not found then raise exception 'PLATFORM_TENANT_NOT_FOUND'; end if;
 if t.status='suspended' or t.expires_at<=clock_timestamp() then raise exception 'BUSINESS_FORBIDDEN'; end if;
 if t.version<>p_expected_version then raise exception 'PLATFORM_CONFLICT'; end if;
 if not exists(select 1 from platform_private.applications a
     where a.tenant_id=t.id and a.status='approved')
 then raise exception 'PLATFORM_APPLICATION_NOT_APPROVED'; end if;
 if p_notification_mode='custom' and coalesce(t.features->>'booking','false')<>'true'
 then raise exception 'PLATFORM_FEATURE_DISABLED'; end if;
 if p_notification_mode='custom' and p_envelope is null then
   select * into existing_route from platform_private.module_notification_routes
   where tenant_id=t.id and feature='booking' and purpose='admin';
   if not found or existing_route.mode<>'custom'
      or existing_route.channel_id<>p_notification_channel_id
      or existing_route.envelope is null
   then raise exception 'PLATFORM_CREDENTIALS_REQUIRED'; end if;
   p_envelope:=existing_route.envelope;
 end if;
 if exists(select 1 from platform_private.root_admin_line_assignments a
   where a.login_channel_id=p_login_channel_id and a.tenant_id<>t.id)
 then raise exception 'LINE_CHANNEL_IN_USE'; end if;
 if p_notification_mode='custom' then
   insert into platform_private.line_channel_owners(channel_id,tenant_id)
   values(p_notification_channel_id,t.id)
   on conflict(channel_id) do update set tenant_id=excluded.tenant_id
     where platform_private.line_channel_owners.tenant_id=excluded.tenant_id;
   if not found then raise exception 'LINE_CHANNEL_IN_USE'; end if;
 end if;
 insert into platform_private.root_admin_line_assignments
   (tenant_id, login_channel_id, assigned_by, assigned_at, confirmed_at)
 values(t.id,p_login_channel_id,p_actor,clock_timestamp(),
    case when t.line_config->>'adminChannelId'=p_login_channel_id
      and t.line_config->>'adminLiffId' ~ ('^'||p_login_channel_id||'-[A-Za-z0-9_-]+$')
      then clock_timestamp() else null end)
 on conflict(tenant_id) do update
   set login_channel_id=excluded.login_channel_id,assigned_by=excluded.assigned_by,
     assigned_at=excluded.assigned_at,confirmed_at=excluded.confirmed_at;
 insert into platform_private.module_notification_routes
  (tenant_id,feature,purpose,mode,channel_id,envelope,verified_at)
 values(t.id,'booking','admin',p_notification_mode,
   case when p_notification_mode='custom' then p_notification_channel_id else null end,
   case when p_notification_mode='custom' then p_envelope else null end,
   case when p_notification_mode='custom' then clock_timestamp() end)
 on conflict(tenant_id,feature,purpose) do update
   set mode=excluded.mode,channel_id=excluded.channel_id,envelope=excluded.envelope,
       verified_at=excluded.verified_at,updated_at=clock_timestamp();
 summary:=jsonb_build_object('mode',p_notification_mode,
  'channelId',case when p_notification_mode='custom' then p_notification_channel_id else null end,
  'verifiedAt',case when p_notification_mode='custom' then clock_timestamp() end);
 update platform_private.tenants
 set module_line=jsonb_set(coalesce(module_line,'{}'::jsonb),'{booking}',
   coalesce(module_line->'booking',jsonb_build_object('line',coalesce(line_config,'{}'::jsonb),
     'credentialsConfigured',credentials_configured)) ||
     jsonb_build_object('notifications',
       coalesce(module_line->'booking'->'notifications','{}'::jsonb) ||
       jsonb_build_object('admin',summary)),true),
   version=version+1,updated_by=p_actor,updated_at=clock_timestamp()
 where id=t.id returning * into t;
 insert into platform_private.audit_events(actor,tenant_id,action,detail)
 values(p_actor,t.id,'ROOT_ADMIN_LINE_CONFIGURED',
   jsonb_build_object('version',t.version,'loginChannelId',p_login_channel_id,
     'notificationMode',p_notification_mode,'notificationChannelId',p_notification_channel_id,
     'credentialReplaced',p_envelope is not null,'result','success'));
 insert into platform_private.requests(request_id,actor,operation,payload_hash,result)
 values(p_request_id,p_actor,'root_admin_line',p_payload_hash,to_jsonb(t));
 return to_jsonb(t);
end $fn$;
revoke all on function public.platform_root_configure_admin_line(text,uuid,integer,uuid,text,text,text,text,jsonb) from public, anon, authenticated;
grant execute on function public.platform_root_configure_admin_line(text,uuid,integer,uuid,text,text,text,text,jsonb) to service_role;

-- The approved owner completes the staged login assignment after creating LIFF in LINE Developers.
create or replace function public.platform_confirm_assigned_admin_liff(
 p_actor text, p_tenant_id uuid, p_issued_at timestamptz,
 p_expected_version integer, p_request_id uuid, p_payload_hash text, p_liff_id text
) returns jsonb language plpgsql set search_path='' as $fn$
declare
 t platform_private.tenants;
 a platform_private.root_admin_line_assignments;
 r platform_private.requests;
 updated_modules jsonb;
begin
 if p_tenant_id is null or p_issued_at is null or p_request_id is null
    or p_expected_version is null or p_expected_version<1
    or p_payload_hash is null or p_payload_hash !~ '^[a-f0-9]{64}$'
 then raise exception 'PLATFORM_INVALID_INPUT'; end if;
 perform platform_private.require_merchant_access(p_actor,p_tenant_id,p_issued_at);
 perform pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));
 select * into r from platform_private.requests where request_id=p_request_id;
 if found then
   if r.actor<>p_actor or r.operation<>'confirm_admin_liff'
     or r.payload_hash<>p_payload_hash then raise exception 'PLATFORM_REQUEST_CONFLICT'; end if;
   return r.result;
 end if;
 select * into t from platform_private.tenants where id=p_tenant_id and owner_line_user_id=p_actor for update;
 if not found or t.status<>'active' or t.expires_at<=clock_timestamp()
   then raise exception 'BUSINESS_FORBIDDEN'; end if;
 if not exists(select 1 from platform_private.applications where tenant_id=t.id
       and applicant_line_user_id=p_actor and status='approved')
   then raise exception 'PLATFORM_APPLICATION_NOT_APPROVED'; end if;
 if t.version<>p_expected_version then raise exception 'PLATFORM_CONFLICT'; end if;
 select * into a from platform_private.root_admin_line_assignments where tenant_id=t.id for update;
 if not found then raise exception 'PLATFORM_INVALID_INPUT'; end if;
 if p_liff_id is null or p_liff_id !~ ('^'||a.login_channel_id||'-[A-Za-z0-9_-]+$')
   then raise exception 'PLATFORM_SHARED_LOGIN_INVALID_CHANNEL'; end if;
 select coalesce(jsonb_object_agg(k,
   case when jsonb_typeof(v)='object' then
     v || jsonb_build_object('line',coalesce(v->'line','{}'::jsonb) ||
       jsonb_build_object('adminChannelId',a.login_channel_id,'adminLiffId',p_liff_id))
   else v end),'{}'::jsonb)
 into updated_modules from jsonb_each(coalesce(t.module_line,'{}'::jsonb)) as module(k,v);
 update platform_private.tenants set
    line_config=coalesce(line_config,'{}'::jsonb) ||
      jsonb_build_object('adminChannelId',a.login_channel_id,'adminLiffId',p_liff_id),
    module_line=updated_modules,version=version+1,updated_by=p_actor,updated_at=clock_timestamp()
 where id=t.id returning * into t;
 update platform_private.root_admin_line_assignments set confirmed_at=clock_timestamp() where tenant_id=t.id;
 insert into platform_private.audit_events(actor,tenant_id,action,detail)
 values(p_actor,t.id,'ASSIGNED_ADMIN_LIFF_CONFIRMED',
   jsonb_build_object('version',t.version,'loginChannelId',a.login_channel_id,'result','success'));
 insert into platform_private.requests(request_id,actor,operation,payload_hash,result)
 values(p_request_id,p_actor,'confirm_admin_liff',p_payload_hash,to_jsonb(t));
 return to_jsonb(t);
end $fn$;
revoke all on function public.platform_confirm_assigned_admin_liff(text,uuid,timestamptz,integer,uuid,text,text) from public, anon, authenticated;
grant execute on function public.platform_confirm_assigned_admin_liff(text,uuid,timestamptz,integer,uuid,text,text) to service_role;

create or replace function public.platform_root_admin_line_assignments(p_actor text)
 returns table(tenant_id uuid, login_channel_id text, confirmed_at timestamptz)
 language plpgsql set search_path='' as $fn$
begin
 if not public.platform_is_super_admin(p_actor) then raise exception 'PLATFORM_ADMIN_REQUIRED';end if;
 return query select a.tenant_id,a.login_channel_id,a.confirmed_at
  from platform_private.root_admin_line_assignments a;
end $fn$;
revoke all on function public.platform_root_admin_line_assignments(text) from public, anon, authenticated;
grant execute on function public.platform_root_admin_line_assignments(text) to service_role;

create or replace function public.platform_my_admin_line_assignment(
 p_actor text, p_tenant_id uuid, p_issued_at timestamptz)
 returns jsonb language plpgsql set search_path='' as $fn$
declare a platform_private.root_admin_line_assignments;
begin
 perform platform_private.require_merchant_access(p_actor,p_tenant_id,p_issued_at);
 select * into a from platform_private.root_admin_line_assignments
   where tenant_id=p_tenant_id;
 return case when found then jsonb_build_object('loginChannelId',a.login_channel_id,
   'confirmed',a.confirmed_at is not null) else null end;
end $fn$;
revoke all on function public.platform_my_admin_line_assignment(text,uuid,timestamptz) from public, anon, authenticated;
grant execute on function public.platform_my_admin_line_assignment(text,uuid,timestamptz) to service_role;

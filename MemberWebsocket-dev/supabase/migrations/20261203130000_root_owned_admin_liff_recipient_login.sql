-- Only a platform root may finalize merchant administrator LIFF or configure
-- the notification-recipient login. Every identity is scoped to a single tenant.
-- Existing merchant bind/progress/finish/test APIs remain independently usable.

create or replace function public.platform_root_confirm_admin_liff(
 p_actor text,p_tenant_id uuid,p_expected_version integer,
 p_request_id uuid,p_payload_hash text,p_liff_id text
) returns jsonb language plpgsql set search_path='' as $fn$
declare
 t platform_private.tenants;
 a platform_private.root_admin_line_assignments;
 r platform_private.requests;
 updated_modules jsonb;
begin
 if not public.platform_is_super_admin(p_actor) then raise exception 'PLATFORM_ADMIN_REQUIRED';end if;
 if p_tenant_id is null or p_expected_version is null or p_expected_version<1
   or p_request_id is null or p_payload_hash is null or p_payload_hash !~ '^[a-f0-9]{64}$'
   or p_liff_id is null or p_liff_id !~ '^[0-9]{5,30}-[A-Za-z0-9_-]+$'
 then raise exception 'PLATFORM_INVALID_INPUT';end if;
 perform pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));
 select * into r from platform_private.requests where request_id=p_request_id;
 if found then
   if r.actor<>p_actor or r.operation<>'root_confirm_admin_liff' or r.payload_hash<>p_payload_hash
   then raise exception 'PLATFORM_REQUEST_CONFLICT';end if;
   return r.result;
 end if;
 select * into t from platform_private.tenants where id=p_tenant_id for update;
 if not found or t.status<>'active' or (t.expires_at is not null and t.expires_at<=clock_timestamp())
 then raise exception 'BUSINESS_FORBIDDEN';end if;
 if t.version<>p_expected_version then raise exception 'PLATFORM_CONFLICT';end if;
 if not exists(select 1 from platform_private.applications
   where tenant_id=t.id and status='approved') then raise exception 'PLATFORM_APPLICATION_NOT_APPROVED';end if;
 select * into a from platform_private.root_admin_line_assignments
 where tenant_id=t.id for update;
 if not found or p_liff_id !~ ('^'||a.login_channel_id||'-[A-Za-z0-9_-]+$')
 then raise exception 'PLATFORM_SHARED_LOGIN_INVALID_CHANNEL';end if;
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
 update platform_private.root_admin_line_assignments
 set confirmed_at=clock_timestamp() where tenant_id=t.id;
 insert into platform_private.audit_events(actor,tenant_id,action,detail)
 values(p_actor,t.id,'ROOT_ADMIN_LIFF_CONFIRMED',jsonb_build_object(
  'version',t.version,'loginChannelId',a.login_channel_id,'result','success'));
 insert into platform_private.requests(request_id,actor,operation,payload_hash,result)
 values(p_request_id,p_actor,'root_confirm_admin_liff',p_payload_hash,to_jsonb(t));
 return to_jsonb(t);
end $fn$;
revoke all on function public.platform_root_confirm_admin_liff(text,uuid,integer,uuid,text,text) from public,anon,authenticated;
grant execute on function public.platform_root_confirm_admin_liff(text,uuid,integer,uuid,text,text) to service_role;

create or replace function public.platform_root_notification_recipient_login_save(
 p_actor text,p_tenant_id uuid,p_expected_version integer,p_request_id uuid,
 p_payload_hash text,p_login_channel_id text,p_login_liff_id text
) returns jsonb language plpgsql set search_path='' as $fn$
declare
 t platform_private.tenants;
 r platform_private.requests;
 old_login platform_private.merchant_notification_login;
 route platform_private.module_notification_routes;
 changed boolean;
begin
 if not public.platform_is_super_admin(p_actor) then raise exception 'PLATFORM_ADMIN_REQUIRED';end if;
 if p_tenant_id is null or p_expected_version is null or p_expected_version<1
  or p_request_id is null or p_payload_hash is null or p_payload_hash !~ '^[a-f0-9]{64}$'
  or p_login_channel_id is null or p_login_channel_id !~ '^[0-9]{5,30}$'
  or p_login_liff_id is null or p_login_liff_id !~ ('^'||p_login_channel_id||'-[A-Za-z0-9_-]+$')
 then raise exception 'PLATFORM_INVALID_INPUT';end if;
 perform pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));
 select * into r from platform_private.requests where request_id=p_request_id;
 if found then
  if r.actor<>p_actor or r.operation<>'root_notification_recipient_login' or r.payload_hash<>p_payload_hash
   then raise exception 'PLATFORM_REQUEST_CONFLICT';end if;
  return r.result;
 end if;
 select * into t from platform_private.tenants where id=p_tenant_id for update;
 if not found or t.status<>'active' or (t.expires_at is not null and t.expires_at<=clock_timestamp())
 then raise exception 'BUSINESS_FORBIDDEN';end if;
 if t.version<>p_expected_version then raise exception 'PLATFORM_CONFLICT';end if;
 select * into route from platform_private.module_notification_routes
 where tenant_id=t.id and feature='booking' and purpose='admin'
  and mode='custom' for update;
 if not found or route.channel_id is null then raise exception 'NOTIFICATION_NOT_CONFIGURED';end if;
 select * into old_login from platform_private.merchant_notification_login
 where tenant_id=t.id for update;
 changed := not found or old_login.messaging_channel_id<>route.channel_id
  or old_login.login_channel_id<>p_login_channel_id or old_login.login_liff_id<>p_login_liff_id;
 insert into platform_private.merchant_notification_login
  (tenant_id,messaging_channel_id,login_channel_id,login_liff_id,configured_by)
 values(t.id,route.channel_id,p_login_channel_id,p_login_liff_id,p_actor)
 on conflict(tenant_id) do update set
  messaging_channel_id=excluded.messaging_channel_id,
  login_channel_id=excluded.login_channel_id,login_liff_id=excluded.login_liff_id,
  configured_by=excluded.configured_by,updated_at=clock_timestamp();
 if changed then
  update platform_private.merchant_notification_recipients
   set status='revoked',revoked_at=clock_timestamp()
   where tenant_id=t.id and status='active';
  delete from platform_private.merchant_notification_challenges where tenant_id=t.id;
 end if;
 update platform_private.tenants set version=version+1,updated_by=p_actor,
  updated_at=clock_timestamp() where id=t.id returning * into t;
 insert into platform_private.audit_events(actor,tenant_id,action,detail)
 values(p_actor,t.id,'ROOT_NOTIFICATION_RECIPIENT_LOGIN_CONFIGURED',jsonb_build_object(
  'version',t.version,'notificationChannelId',route.channel_id,
  'loginChannelId',p_login_channel_id,'resetBindings',changed,'result','success'));
 insert into platform_private.requests(request_id,actor,operation,payload_hash,result)
 values(p_request_id,p_actor,'root_notification_recipient_login',p_payload_hash,
  jsonb_build_object('version',t.version,'loginChannelId',p_login_channel_id,
  'loginLiffId',p_login_liff_id,'messagingChannelId',route.channel_id));
 return jsonb_build_object('version',t.version,'loginChannelId',p_login_channel_id,
  'loginLiffId',p_login_liff_id,'messagingChannelId',route.channel_id);
end $fn$;
revoke all on function public.platform_root_notification_recipient_login_save(text,uuid,integer,uuid,text,text,text) from public,anon,authenticated;
grant execute on function public.platform_root_notification_recipient_login_save(text,uuid,integer,uuid,text,text,text) to service_role;

create or replace function public.platform_root_notification_recipient_logins(p_actor text)
returns table(tenant_id uuid,messaging_channel_id text,login_channel_id text,login_liff_id text)
language plpgsql stable set search_path='' as $fn$
begin
 if not public.platform_is_super_admin(p_actor) then raise exception 'PLATFORM_ADMIN_REQUIRED';end if;
 return query select n.tenant_id,n.messaging_channel_id,n.login_channel_id,n.login_liff_id
 from platform_private.merchant_notification_login n;
end $fn$;
revoke all on function public.platform_root_notification_recipient_logins(text) from public,anon,authenticated;
grant execute on function public.platform_root_notification_recipient_logins(text) to service_role;

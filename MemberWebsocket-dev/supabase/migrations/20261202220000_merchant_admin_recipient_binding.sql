-- AC-RECIPIENT-001..009. All credentials and receiver LINE IDs are private.
-- Every public RPC below is service-role only and security invoker (RLS remains on).
create table if not exists platform_private.merchant_admin_grants (
 tenant_id uuid not null references platform_private.tenants(id) on delete cascade,
 login_line_user_id text not null check (login_line_user_id ~ '^U[0-9a-f]{32} check (role in ('notification_admin','viewer')),
 state text not null default 'pending' check (state in ('pending','active','suspended')),
 requested_at timestamptz not null default clock_timestamp(),
 approved_by text,
 approved_at timestamptz,
 revoked_before timestamptz,
 primary key (tenant_id,login_line_user_id)
);
alter table platform_private.merchant_admin_grants enable row level security;
revoke all on platform_private.merchant_admin_grants from public,anon,authenticated;
grant select,insert,update on platform_private.merchant_admin_grants to service_role;

create table if not exists platform_private.merchant_notification_login (
 tenant_id uuid primary key references platform_private.tenants(id) on delete cascade,
 messaging_channel_id text not null check (messaging_channel_id ~ '^[0-9]{5,30}$'),
 login_channel_id text not null check (login_channel_id ~ '^[0-9]{5,30}$'),
 login_liff_id text not null check (login_liff_id ~ '^[0-9]{5,30}-[A-Za-z0-9_-]+$'),
 configured_by text not null,
 updated_at timestamptz not null default clock_timestamp(),
 constraint notification_identity_liff_matches_channel check (split_part(login_liff_id,'-',1)=login_channel_id)
);
alter table platform_private.merchant_notification_login enable row level security;
revoke all on platform_private.merchant_notification_login from public,anon,authenticated;
grant select,insert,update on platform_private.merchant_notification_login to service_role;

create table if not exists platform_private.merchant_notification_recipients (
 tenant_id uuid not null references platform_private.tenants(id) on delete cascade,
 login_line_user_id text not null check (login_line_user_id ~ '^U[0-9a-f]{32}$'),
 messaging_channel_id text not null check (messaging_channel_id ~ '^[0-9]{5,30}$'),
 notification_line_user_id text not null check (notification_line_user_id ~ '^U[0-9a-f]{32}$'),
 status text not null default 'active' check (status in ('active','revoked')),
 verified_at timestamptz not null default clock_timestamp(),
 revoked_at timestamptz,
 primary key (tenant_id,login_line_user_id)
);
create index if not exists notification_recipients_by_channel on platform_private.merchant_notification_recipients(tenant_id,messaging_channel_id,status);
alter table platform_private.merchant_notification_recipients enable row level security;
revoke all on platform_private.merchant_notification_recipients from public,anon,authenticated;
grant select,insert,update on platform_private.merchant_notification_recipients to service_role;

create table if not exists platform_private.merchant_notification_challenges (
 code_hash text primary key check (code_hash ~ '^[0-9a-f]{64}$'),
 tenant_id uuid not null references platform_private.tenants(id) on delete cascade,
 login_line_user_id text not null check (login_line_user_id ~ '^U[0-9a-f]{32}$'),
 messaging_channel_id text not null,
 login_channel_id text not null,
 login_liff_id text not null,
 candidate_recipient_id text check (candidate_recipient_id is null or candidate_recipient_id ~ '^U[0-9a-f]{32}$'),
 created_at timestamptz not null default clock_timestamp(),
 expires_at timestamptz not null,
 proved_at timestamptz,
 used_at timestamptz
);
create index if not exists notification_challenges_tenant_actor on platform_private.merchant_notification_challenges(tenant_id,login_line_user_id,expires_at);
alter table platform_private.merchant_notification_challenges enable row level security;
revoke all on platform_private.merchant_notification_challenges from public,anon,authenticated;
grant select,insert,update,delete on platform_private.merchant_notification_challenges to service_role;

-- Actor comes only from LINE's verified ID token in Edge. An explicit role
-- grants notification rights only; it does not grant booking writes or platform access.
create or replace function platform_private.notification_admin_allowed(p_actor text,p_tenant_id uuid,p_issued_at timestamptz)
returns boolean language sql stable set search_path='' as $$
 select exists (
  select 1 from platform_private.tenants t
  where t.id=p_tenant_id and t.status='active'
   and (t.expires_at is null or t.expires_at>clock_timestamp())
   and (t.access_revoked_before is null or p_issued_at>t.access_revoked_before)
   and (
    (t.owner_line_user_id=p_actor and exists(
      select 1 from platform_private.applications a
      join platform_private.admin_qualifications q on q.id=a.qualification_id
      where a.tenant_id=t.id and a.applicant_line_user_id=p_actor
       and a.status='approved' and q.status='approved'
       and (q.access_revoked_before is null or p_issued_at>q.access_revoked_before)))
    or exists(select 1 from platform_private.merchant_admin_grants g
      where g.tenant_id=t.id and g.login_line_user_id=p_actor
        and g.role='notification_admin' and g.state='active'
        and (g.revoked_before is null or p_issued_at>g.revoked_before))
   )
 )
$$;
revoke all on function platform_private.notification_admin_allowed(text,uuid,timestamptz) from public,anon,authenticated;
grant execute on function platform_private.notification_admin_allowed(text,uuid,timestamptz) to service_role;

create or replace function public.platform_notification_recipient_config_save(
 p_actor text,p_tenant_id uuid,p_issued_at timestamptz,
 p_expected_version integer,p_messaging_channel_id text,p_login_channel_id text,p_login_liff_id text
) returns jsonb language plpgsql set search_path='' as $$
declare t platform_private.tenants; changed boolean;
begin
 perform platform_private.require_merchant_access(p_actor,p_tenant_id,p_issued_at);
 select * into t from platform_private.tenants where id=p_tenant_id and owner_line_user_id=p_actor for update;
 if not found or t.status<>'active' then raise exception 'BUSINESS_FORBIDDEN'; end if;
 if p_expected_version<>t.version then raise exception 'PLATFORM_CONFLICT'; end if;
 if p_messaging_channel_id !~ '^[0-9]{5,30}$'
  or p_login_channel_id !~ '^[0-9]{5,30}$'
  or p_login_liff_id !~ '^[0-9]{5,30}-[A-Za-z0-9_-]+$'
  or split_part(p_login_liff_id,'-',1)<>p_login_channel_id then raise exception 'PLATFORM_INVALID_INPUT';end if;
 if not exists(select 1 from platform_private.module_notification_routes r
   where r.tenant_id=t.id and r.feature='booking' and r.purpose='admin'
   and r.mode='custom' and r.channel_id=p_messaging_channel_id)
   then raise exception 'NOTIFICATION_NOT_CONFIGURED';end if;
 select exists(select 1 from platform_private.merchant_notification_login c
   where c.tenant_id=t.id and (c.messaging_channel_id<>p_messaging_channel_id
    or c.login_channel_id<>p_login_channel_id or c.login_liff_id<>p_login_liff_id))
   into changed;
 insert into platform_private.merchant_notification_login
  (tenant_id,messaging_channel_id,login_channel_id,login_liff_id,configured_by)
 values(t.id,p_messaging_channel_id,p_login_channel_id,p_login_liff_id,p_actor)
 on conflict(tenant_id) do update set
  messaging_channel_id=excluded.messaging_channel_id,
  login_channel_id=excluded.login_channel_id,login_liff_id=excluded.login_liff_id,
  configured_by=excluded.configured_by,updated_at=clock_timestamp();
 if changed then
  update platform_private.merchant_notification_recipients set status='revoked',revoked_at=clock_timestamp() where tenant_id=t.id and status='active';
  delete from platform_private.merchant_notification_challenges where tenant_id=t.id;
 end if;
 insert into platform_private.audit_events(actor,tenant_id,action,detail)
 values(p_actor,t.id,'ADMIN_RECIPIENT_LOGIN_CONFIG_UPDATED',
  jsonb_build_object('messagingChannel',p_messaging_channel_id,'loginChannel',p_login_channel_id,'resetBindings',changed));
 return jsonb_build_object('messagingChannelId',p_messaging_channel_id,'loginChannelId',p_login_channel_id,'loginLiffId',p_login_liff_id);
end $$;
revoke all on function public.platform_notification_recipient_config_save(text,uuid,timestamptz,integer,text,text,text) from public,anon,authenticated;
grant execute on function public.platform_notification_recipient_config_save(text,uuid,timestamptz,integer,text,text,text) to service_role;

create or replace function public.platform_notification_recipient_status(p_actor text,p_tenant_id uuid,p_issued_at timestamptz)
returns jsonb language plpgsql stable set search_path='' as $$
declare c platform_private.merchant_notification_login; r platform_private.merchant_notification_recipients;
begin
 if not platform_private.notification_admin_allowed(p_actor,p_tenant_id,p_issued_at)
 then raise exception 'BUSINESS_FORBIDDEN';end if;
 select * into c from platform_private.merchant_notification_login where tenant_id=p_tenant_id;
 select * into r from platform_private.merchant_notification_recipients
  where tenant_id=p_tenant_id and login_line_user_id=p_actor;
 return jsonb_build_object('configured',c.tenant_id is not null,
  'messagingChannelId',c.messaging_channel_id,'loginChannelId',c.login_channel_id,
  'loginLiffId',c.login_liff_id,
  'bound',coalesce(r.status='active' and r.messaging_channel_id=c.messaging_channel_id,false),
  'verifiedAt',case when r.status='active' and r.messaging_channel_id=c.messaging_channel_id then r.verified_at else null end);
end $$;
revoke all on function public.platform_notification_recipient_status(text,uuid,timestamptz) from public,anon,authenticated;
grant execute on function public.platform_notification_recipient_status(text,uuid,timestamptz) to service_role;

create or replace function public.platform_notification_recipient_begin(
 p_actor text,p_tenant_id uuid,p_issued_at timestamptz,p_code_hash text
) returns jsonb language plpgsql set search_path='' as $$
declare c platform_private.merchant_notification_login;
begin
 if p_code_hash !~ '^[0-9a-f]{64}$' or not platform_private.notification_admin_allowed(p_actor,p_tenant_id,p_issued_at)
 then raise exception 'BUSINESS_FORBIDDEN';end if;
 select * into c from platform_private.merchant_notification_login where tenant_id=p_tenant_id;
 if not found or not exists(
  select 1 from platform_private.module_notification_routes r
   where r.tenant_id=p_tenant_id and r.feature='booking' and r.purpose='admin'
    and r.mode='custom' and r.channel_id=c.messaging_channel_id)
 then raise exception 'NOTIFICATION_NOT_CONFIGURED';end if;
 delete from platform_private.merchant_notification_challenges
  where tenant_id=p_tenant_id and login_line_user_id=p_actor and (expires_at<=clock_timestamp() or used_at is null);
 insert into platform_private.merchant_notification_challenges
  (code_hash,tenant_id,login_line_user_id,messaging_channel_id,login_channel_id,login_liff_id,expires_at)
 values(p_code_hash,p_tenant_id,p_actor,c.messaging_channel_id,c.login_channel_id,c.login_liff_id,clock_timestamp()+interval '5 minutes');
 return jsonb_build_object('loginLiffId',c.login_liff_id,'expiresInSeconds',300);
end $$;
revoke all on function public.platform_notification_recipient_begin(text,uuid,timestamptz,text) from public,anon,authenticated;
grant execute on function public.platform_notification_recipient_begin(text,uuid,timestamptz,text) to service_role;

create or replace function public.platform_notification_recipient_proof_read(p_code_hash text)
returns jsonb language sql stable set search_path='' as $$
 select jsonb_build_object('tenantId',c.tenant_id,'messagingChannelId',c.messaging_channel_id,
  'loginChannelId',c.login_channel_id,'loginLiffId',c.login_liff_id)
 from platform_private.merchant_notification_challenges c
 join platform_private.tenants t on t.id=c.tenant_id
 join platform_private.merchant_notification_login n on n.tenant_id=c.tenant_id
 where c.code_hash=p_code_hash and c.used_at is null and c.expires_at>clock_timestamp()
  and t.status='active' and (t.expires_at is null or t.expires_at>clock_timestamp())
  and c.messaging_channel_id=n.messaging_channel_id
  and c.login_channel_id=n.login_channel_id and c.login_liff_id=n.login_liff_id
  and exists(select 1 from platform_private.module_notification_routes r where r.tenant_id=c.tenant_id
   and r.feature='booking' and r.purpose='admin' and r.mode='custom'
   and r.channel_id=c.messaging_channel_id)
$$;
revoke all on function public.platform_notification_recipient_proof_read(text) from public,anon,authenticated;
grant execute on function public.platform_notification_recipient_proof_read(text) to service_role;

create or replace function public.platform_notification_recipient_proof_store(
 p_code_hash text,p_recipient_id text,p_messaging_channel_id text,p_login_channel_id text
) returns boolean language plpgsql set search_path='' as $$
declare c platform_private.merchant_notification_challenges;
begin
 if p_recipient_id !~ '^U[0-9a-f]{32}$' then raise exception 'PLATFORM_INVALID_INPUT';end if;
 select * into c from platform_private.merchant_notification_challenges
 where code_hash=p_code_hash and used_at is null and expires_at>clock_timestamp() for update;
 if not found or c.messaging_channel_id<>p_messaging_channel_id or c.login_channel_id<>p_login_channel_id
 then raise exception 'NOTIFICATION_BINDING_EXPIRED';end if;
 if c.candidate_recipient_id is not null and c.candidate_recipient_id<>p_recipient_id
 then raise exception 'NOTIFICATION_BINDING_CONFLICT';end if;
 update platform_private.merchant_notification_challenges
 set candidate_recipient_id=p_recipient_id,proved_at=coalesce(proved_at,clock_timestamp())
 where code_hash=p_code_hash;
 return true;
end $$;
revoke all on function public.platform_notification_recipient_proof_store(text,text,text,text) from public,anon,authenticated;
grant execute on function public.platform_notification_recipient_proof_store(text,text,text,text) to service_role;

create or replace function public.platform_notification_recipient_finish(
 p_actor text,p_tenant_id uuid,p_issued_at timestamptz,p_code_hash text
) returns jsonb language plpgsql set search_path='' as $$
declare c platform_private.merchant_notification_challenges;
begin
 if not platform_private.notification_admin_allowed(p_actor,p_tenant_id,p_issued_at)
 then raise exception 'BUSINESS_FORBIDDEN';end if;
 select * into c from platform_private.merchant_notification_challenges where
  code_hash=p_code_hash and tenant_id=p_tenant_id and login_line_user_id=p_actor
  and used_at is null and expires_at>clock_timestamp() and candidate_recipient_id is not null for update;
 if not found then raise exception 'NOTIFICATION_BINDING_NOT_VERIFIED';end if;
 if not exists(select 1 from platform_private.merchant_notification_login n where n.tenant_id=p_tenant_id
   and n.messaging_channel_id=c.messaging_channel_id and n.login_channel_id=c.login_channel_id and n.login_liff_id=c.login_liff_id)
  or not exists(select 1 from platform_private.module_notification_routes r where r.tenant_id=p_tenant_id
   and r.feature='booking' and r.purpose='admin' and r.mode='custom' and r.channel_id=c.messaging_channel_id)
 then raise exception 'NOTIFICATION_BINDING_STALE';end if;
 insert into platform_private.merchant_notification_recipients(
   tenant_id,login_line_user_id,messaging_channel_id,notification_line_user_id,status,verified_at,revoked_at)
 values(p_tenant_id,p_actor,c.messaging_channel_id,c.candidate_recipient_id,'active',clock_timestamp(),null)
 on conflict(tenant_id,login_line_user_id) do update set
  messaging_channel_id=excluded.messaging_channel_id,notification_line_user_id=excluded.notification_line_user_id,
  status='active',verified_at=excluded.verified_at,revoked_at=null;
 update platform_private.merchant_notification_challenges set used_at=clock_timestamp() where code_hash=p_code_hash;
 insert into platform_private.audit_events(actor,tenant_id,action,detail)
 values(p_actor,p_tenant_id,'ADMIN_RECIPIENT_BOUND',jsonb_build_object('messagingChannel',c.messaging_channel_id,'result','success'));
 return jsonb_build_object('bound',true,'messagingChannelId',c.messaging_channel_id);
end $$;
revoke all on function public.platform_notification_recipient_finish(text,uuid,timestamptz,text) from public,anon,authenticated;
grant execute on function public.platform_notification_recipient_finish(text,uuid,timestamptz,text) to service_role;

create or replace function public.platform_notification_recipient_for_push(
 p_actor text,p_tenant_id uuid,p_issued_at timestamptz,p_messaging_channel_id text
) returns jsonb language sql stable set search_path='' as $$
 select jsonb_build_object('recipientId',b.notification_line_user_id,'messagingChannelId',b.messaging_channel_id)
 from platform_private.merchant_notification_recipients b
 where b.tenant_id=p_tenant_id and b.login_line_user_id=p_actor
  and b.messaging_channel_id=p_messaging_channel_id and b.status='active'
  and platform_private.notification_admin_allowed(p_actor,p_tenant_id,p_issued_at)
  and exists(select 1 from platform_private.module_notification_routes r
    where r.tenant_id=p_tenant_id and r.feature='booking' and r.purpose='admin'
     and r.mode='custom' and r.channel_id=b.messaging_channel_id)
$$;
revoke all on function public.platform_notification_recipient_for_push(text,uuid,timestamptz,text) from public,anon,authenticated;
grant execute on function public.platform_notification_recipient_for_push(text,uuid,timestamptz,text) to service_role;

create or replace function public.platform_notification_recipient_revoke(
 p_actor text,p_tenant_id uuid,p_issued_at timestamptz
) returns jsonb language plpgsql set search_path='' as $$
begin
 if not platform_private.notification_admin_allowed(p_actor,p_tenant_id,p_issued_at)
 then raise exception 'BUSINESS_FORBIDDEN';end if;
 update platform_private.merchant_notification_recipients set status='revoked',revoked_at=clock_timestamp()
  where tenant_id=p_tenant_id and login_line_user_id=p_actor and status='active';
 delete from platform_private.merchant_notification_challenges where tenant_id=p_tenant_id and login_line_user_id=p_actor;
 insert into platform_private.audit_events(actor,tenant_id,action,detail)
 values(p_actor,p_tenant_id,'ADMIN_RECIPIENT_REVOKED',jsonb_build_object('result','success'));
 return '{"bound":false}'::jsonb;
end $$;
revoke all on function public.platform_notification_recipient_revoke(text,uuid,timestamptz) from public,anon,authenticated;
grant execute on function public.platform_notification_recipient_revoke(text,uuid,timestamptz) to service_role;

-- Never trust a target manager ID supplied by the browser for direct elevation.
create or replace function public.platform_merchant_admin_access_request(p_actor text,p_tenant_id uuid,p_name text)
returns jsonb language plpgsql set search_path='' as $$
declare t platform_private.tenants;g platform_private.merchant_admin_grants;
begin
 if p_actor !~ '^U[0-9a-f]{32}
 select * into t from platform_private.tenants where id=p_tenant_id and status='active';
 if not found or t.expires_at<=clock_timestamp() then raise exception 'BUSINESS_FORBIDDEN';end if;
 if t.owner_line_user_id=p_actor then return '{"role":"owner","status":"active"}'::jsonb;end if;
 insert into platform_private.merchant_admin_grants(tenant_id,login_line_user_id,display_name,role,state)
 values(t.id,p_actor,trim(p_name),'notification_admin','pending')
 on conflict(tenant_id,login_line_user_id) do nothing;
 select * into g from platform_private.merchant_admin_grants
  where tenant_id=t.id and login_line_user_id=p_actor;
 return jsonb_build_object('role',g.role,'status',g.state);
end $$;
revoke all on function public.platform_merchant_admin_access_request(text,uuid,text) from public,anon,authenticated;
grant execute on function public.platform_merchant_admin_access_request(text,uuid,text) to service_role;

create or replace function public.platform_merchant_admin_grants_list(
 p_actor text,p_tenant_id uuid,p_issued_at timestamptz
) returns jsonb language plpgsql stable set search_path='' as $$
begin
 perform platform_private.require_merchant_access(p_actor,p_tenant_id,p_issued_at);
 if not exists(select 1 from platform_private.tenants where id=p_tenant_id and owner_line_user_id=p_actor)
 then raise exception 'BUSINESS_FORBIDDEN';end if;
 return coalesce((select jsonb_agg(jsonb_build_object('lineUserId',login_line_user_id,'displayName',display_name,'role',role,'status',state,
  'requestedAt',requested_at,'approvedAt',approved_at) order by requested_at)
  from platform_private.merchant_admin_grants where tenant_id=p_tenant_id),'[]'::jsonb);
end $$;
revoke all on function public.platform_merchant_admin_grants_list(text,uuid,timestamptz) from public,anon,authenticated;
grant execute on function public.platform_merchant_admin_grants_list(text,uuid,timestamptz) to service_role;

create or replace function public.platform_merchant_admin_grants_review(
 p_actor text,p_tenant_id uuid,p_issued_at timestamptz,p_target text,p_decision text
) returns jsonb language plpgsql set search_path='' as $$
declare g platform_private.merchant_admin_grants;
begin
 perform platform_private.require_merchant_access(p_actor,p_tenant_id,p_issued_at);
 if not exists(select 1 from platform_private.tenants where id=p_tenant_id and owner_line_user_id=p_actor)
 then raise exception 'BUSINESS_FORBIDDEN';end if;
 if p_target !~ '^U[0-9a-f]{32}$' or p_decision not in ('active','suspended')
 then raise exception 'PLATFORM_INVALID_INPUT';end if;
 select * into g from platform_private.merchant_admin_grants
  where tenant_id=p_tenant_id and login_line_user_id=p_target for update;
 if not found then raise exception 'BUSINESS_FORBIDDEN';end if;
 update platform_private.merchant_admin_grants
 set state=p_decision,approved_by=p_actor,approved_at=case when p_decision='active' then clock_timestamp() else approved_at end,
  revoked_before=case when p_decision='suspended' then clock_timestamp() else revoked_before end
 where tenant_id=p_tenant_id and login_line_user_id=p_target;
 if p_decision='suspended' then
  update platform_private.merchant_notification_recipients set status='revoked',revoked_at=clock_timestamp()
   where tenant_id=p_tenant_id and login_line_user_id=p_target and status='active';
  delete from platform_private.merchant_notification_challenges where tenant_id=p_tenant_id and login_line_user_id=p_target;
 end if;
 insert into platform_private.audit_events(actor,tenant_id,action,detail)
 values(p_actor,p_tenant_id,'MERCHANT_ADMIN_GRANT_REVIEWED',jsonb_build_object('decision',p_decision,'target',p_target,'result','success'));
 return jsonb_build_object('status',p_decision);
end $$;
revoke all on function public.platform_merchant_admin_grants_review(text,uuid,timestamptz,text,text) from public,anon,authenticated;
grant execute on function public.platform_merchant_admin_grants_review(text,uuid,timestamptz,text,text) to service_role;
),
 display_name text not null default 'LINE 使用者' check (char_length(display_name) between 1 and 120),
 role text not null default 'notification_admin' check (role in ('notification_admin','viewer')),
 state text not null default 'pending' check (state in ('pending','active','suspended')),
 requested_at timestamptz not null default clock_timestamp(),
 approved_by text,
 approved_at timestamptz,
 revoked_before timestamptz,
 primary key (tenant_id,login_line_user_id)
);
alter table platform_private.merchant_admin_grants enable row level security;
revoke all on platform_private.merchant_admin_grants from public,anon,authenticated;
grant select,insert,update on platform_private.merchant_admin_grants to service_role;

create table if not exists platform_private.merchant_notification_login (
 tenant_id uuid primary key references platform_private.tenants(id) on delete cascade,
 messaging_channel_id text not null check (messaging_channel_id ~ '^[0-9]{5,30}$'),
 login_channel_id text not null check (login_channel_id ~ '^[0-9]{5,30}$'),
 login_liff_id text not null check (login_liff_id ~ '^[0-9]{5,30}-[A-Za-z0-9_-]+$'),
 configured_by text not null,
 updated_at timestamptz not null default clock_timestamp(),
 constraint notification_identity_liff_matches_channel check (split_part(login_liff_id,'-',1)=login_channel_id)
);
alter table platform_private.merchant_notification_login enable row level security;
revoke all on platform_private.merchant_notification_login from public,anon,authenticated;
grant select,insert,update on platform_private.merchant_notification_login to service_role;

create table if not exists platform_private.merchant_notification_recipients (
 tenant_id uuid not null references platform_private.tenants(id) on delete cascade,
 login_line_user_id text not null check (login_line_user_id ~ '^U[0-9a-f]{32}$'),
 messaging_channel_id text not null check (messaging_channel_id ~ '^[0-9]{5,30}$'),
 notification_line_user_id text not null check (notification_line_user_id ~ '^U[0-9a-f]{32}$'),
 status text not null default 'active' check (status in ('active','revoked')),
 verified_at timestamptz not null default clock_timestamp(),
 revoked_at timestamptz,
 primary key (tenant_id,login_line_user_id)
);
create index if not exists notification_recipients_by_channel on platform_private.merchant_notification_recipients(tenant_id,messaging_channel_id,status);
alter table platform_private.merchant_notification_recipients enable row level security;
revoke all on platform_private.merchant_notification_recipients from public,anon,authenticated;
grant select,insert,update on platform_private.merchant_notification_recipients to service_role;

create table if not exists platform_private.merchant_notification_challenges (
 code_hash text primary key check (code_hash ~ '^[0-9a-f]{64}$'),
 tenant_id uuid not null references platform_private.tenants(id) on delete cascade,
 login_line_user_id text not null check (login_line_user_id ~ '^U[0-9a-f]{32}$'),
 messaging_channel_id text not null,
 login_channel_id text not null,
 login_liff_id text not null,
 candidate_recipient_id text check (candidate_recipient_id is null or candidate_recipient_id ~ '^U[0-9a-f]{32}$'),
 created_at timestamptz not null default clock_timestamp(),
 expires_at timestamptz not null,
 proved_at timestamptz,
 used_at timestamptz
);
create index if not exists notification_challenges_tenant_actor on platform_private.merchant_notification_challenges(tenant_id,login_line_user_id,expires_at);
alter table platform_private.merchant_notification_challenges enable row level security;
revoke all on platform_private.merchant_notification_challenges from public,anon,authenticated;
grant select,insert,update,delete on platform_private.merchant_notification_challenges to service_role;

-- Actor comes only from LINE's verified ID token in Edge. An explicit role
-- grants notification rights only; it does not grant booking writes or platform access.
create or replace function platform_private.notification_admin_allowed(p_actor text,p_tenant_id uuid,p_issued_at timestamptz)
returns boolean language sql stable set search_path='' as $$
 select exists (
  select 1 from platform_private.tenants t
  where t.id=p_tenant_id and t.status='active'
   and (t.expires_at is null or t.expires_at>clock_timestamp())
   and (t.access_revoked_before is null or p_issued_at>t.access_revoked_before)
   and (
    (t.owner_line_user_id=p_actor and exists(
      select 1 from platform_private.applications a
      join platform_private.admin_qualifications q on q.id=a.qualification_id
      where a.tenant_id=t.id and a.applicant_line_user_id=p_actor
       and a.status='approved' and q.status='approved'
       and (q.access_revoked_before is null or p_issued_at>q.access_revoked_before)))
    or exists(select 1 from platform_private.merchant_admin_grants g
      where g.tenant_id=t.id and g.login_line_user_id=p_actor
        and g.role='notification_admin' and g.state='active'
        and (g.revoked_before is null or p_issued_at>g.revoked_before))
   )
 )
$$;
revoke all on function platform_private.notification_admin_allowed(text,uuid,timestamptz) from public,anon,authenticated;
grant execute on function platform_private.notification_admin_allowed(text,uuid,timestamptz) to service_role;

create or replace function public.platform_notification_recipient_config_save(
 p_actor text,p_tenant_id uuid,p_issued_at timestamptz,
 p_expected_version integer,p_messaging_channel_id text,p_login_channel_id text,p_login_liff_id text
) returns jsonb language plpgsql set search_path='' as $$
declare t platform_private.tenants; changed boolean;
begin
 perform platform_private.require_merchant_access(p_actor,p_tenant_id,p_issued_at);
 select * into t from platform_private.tenants where id=p_tenant_id and owner_line_user_id=p_actor for update;
 if not found or t.status<>'active' then raise exception 'BUSINESS_FORBIDDEN'; end if;
 if p_expected_version<>t.version then raise exception 'PLATFORM_CONFLICT'; end if;
 if p_messaging_channel_id !~ '^[0-9]{5,30}$'
  or p_login_channel_id !~ '^[0-9]{5,30}$'
  or p_login_liff_id !~ '^[0-9]{5,30}-[A-Za-z0-9_-]+$'
  or split_part(p_login_liff_id,'-',1)<>p_login_channel_id then raise exception 'PLATFORM_INVALID_INPUT';end if;
 if not exists(select 1 from platform_private.module_notification_routes r
   where r.tenant_id=t.id and r.feature='booking' and r.purpose='admin'
   and r.mode='custom' and r.channel_id=p_messaging_channel_id)
   then raise exception 'NOTIFICATION_NOT_CONFIGURED';end if;
 select exists(select 1 from platform_private.merchant_notification_login c
   where c.tenant_id=t.id and (c.messaging_channel_id<>p_messaging_channel_id
    or c.login_channel_id<>p_login_channel_id or c.login_liff_id<>p_login_liff_id))
   into changed;
 insert into platform_private.merchant_notification_login
  (tenant_id,messaging_channel_id,login_channel_id,login_liff_id,configured_by)
 values(t.id,p_messaging_channel_id,p_login_channel_id,p_login_liff_id,p_actor)
 on conflict(tenant_id) do update set
  messaging_channel_id=excluded.messaging_channel_id,
  login_channel_id=excluded.login_channel_id,login_liff_id=excluded.login_liff_id,
  configured_by=excluded.configured_by,updated_at=clock_timestamp();
 if changed then
  update platform_private.merchant_notification_recipients set status='revoked',revoked_at=clock_timestamp() where tenant_id=t.id and status='active';
  delete from platform_private.merchant_notification_challenges where tenant_id=t.id;
 end if;
 insert into platform_private.audit_events(actor,tenant_id,action,detail)
 values(p_actor,t.id,'ADMIN_RECIPIENT_LOGIN_CONFIG_UPDATED',
  jsonb_build_object('messagingChannel',p_messaging_channel_id,'loginChannel',p_login_channel_id,'resetBindings',changed));
 return jsonb_build_object('messagingChannelId',p_messaging_channel_id,'loginChannelId',p_login_channel_id,'loginLiffId',p_login_liff_id);
end $$;
revoke all on function public.platform_notification_recipient_config_save(text,uuid,timestamptz,integer,text,text,text) from public,anon,authenticated;
grant execute on function public.platform_notification_recipient_config_save(text,uuid,timestamptz,integer,text,text,text) to service_role;

create or replace function public.platform_notification_recipient_status(p_actor text,p_tenant_id uuid,p_issued_at timestamptz)
returns jsonb language plpgsql stable set search_path='' as $$
declare c platform_private.merchant_notification_login; r platform_private.merchant_notification_recipients;
begin
 if not platform_private.notification_admin_allowed(p_actor,p_tenant_id,p_issued_at)
 then raise exception 'BUSINESS_FORBIDDEN';end if;
 select * into c from platform_private.merchant_notification_login where tenant_id=p_tenant_id;
 select * into r from platform_private.merchant_notification_recipients
  where tenant_id=p_tenant_id and login_line_user_id=p_actor;
 return jsonb_build_object('configured',c.tenant_id is not null,
  'messagingChannelId',c.messaging_channel_id,'loginChannelId',c.login_channel_id,
  'loginLiffId',c.login_liff_id,
  'bound',coalesce(r.status='active' and r.messaging_channel_id=c.messaging_channel_id,false),
  'verifiedAt',case when r.status='active' and r.messaging_channel_id=c.messaging_channel_id then r.verified_at else null end);
end $$;
revoke all on function public.platform_notification_recipient_status(text,uuid,timestamptz) from public,anon,authenticated;
grant execute on function public.platform_notification_recipient_status(text,uuid,timestamptz) to service_role;

create or replace function public.platform_notification_recipient_begin(
 p_actor text,p_tenant_id uuid,p_issued_at timestamptz,p_code_hash text
) returns jsonb language plpgsql set search_path='' as $$
declare c platform_private.merchant_notification_login;
begin
 if p_code_hash !~ '^[0-9a-f]{64}$' or not platform_private.notification_admin_allowed(p_actor,p_tenant_id,p_issued_at)
 then raise exception 'BUSINESS_FORBIDDEN';end if;
 select * into c from platform_private.merchant_notification_login where tenant_id=p_tenant_id;
 if not found or not exists(
  select 1 from platform_private.module_notification_routes r
   where r.tenant_id=p_tenant_id and r.feature='booking' and r.purpose='admin'
    and r.mode='custom' and r.channel_id=c.messaging_channel_id)
 then raise exception 'NOTIFICATION_NOT_CONFIGURED';end if;
 delete from platform_private.merchant_notification_challenges
  where tenant_id=p_tenant_id and login_line_user_id=p_actor and (expires_at<=clock_timestamp() or used_at is null);
 insert into platform_private.merchant_notification_challenges
  (code_hash,tenant_id,login_line_user_id,messaging_channel_id,login_channel_id,login_liff_id,expires_at)
 values(p_code_hash,p_tenant_id,p_actor,c.messaging_channel_id,c.login_channel_id,c.login_liff_id,clock_timestamp()+interval '5 minutes');
 return jsonb_build_object('loginLiffId',c.login_liff_id,'expiresInSeconds',300);
end $$;
revoke all on function public.platform_notification_recipient_begin(text,uuid,timestamptz,text) from public,anon,authenticated;
grant execute on function public.platform_notification_recipient_begin(text,uuid,timestamptz,text) to service_role;

create or replace function public.platform_notification_recipient_proof_read(p_code_hash text)
returns jsonb language sql stable set search_path='' as $$
 select jsonb_build_object('tenantId',c.tenant_id,'messagingChannelId',c.messaging_channel_id,
  'loginChannelId',c.login_channel_id,'loginLiffId',c.login_liff_id)
 from platform_private.merchant_notification_challenges c
 join platform_private.tenants t on t.id=c.tenant_id
 join platform_private.merchant_notification_login n on n.tenant_id=c.tenant_id
 where c.code_hash=p_code_hash and c.used_at is null and c.expires_at>clock_timestamp()
  and t.status='active' and (t.expires_at is null or t.expires_at>clock_timestamp())
  and c.messaging_channel_id=n.messaging_channel_id
  and c.login_channel_id=n.login_channel_id and c.login_liff_id=n.login_liff_id
  and exists(select 1 from platform_private.module_notification_routes r where r.tenant_id=c.tenant_id
   and r.feature='booking' and r.purpose='admin' and r.mode='custom'
   and r.channel_id=c.messaging_channel_id)
$$;
revoke all on function public.platform_notification_recipient_proof_read(text) from public,anon,authenticated;
grant execute on function public.platform_notification_recipient_proof_read(text) to service_role;

create or replace function public.platform_notification_recipient_proof_store(
 p_code_hash text,p_recipient_id text,p_messaging_channel_id text,p_login_channel_id text
) returns boolean language plpgsql set search_path='' as $$
declare c platform_private.merchant_notification_challenges;
begin
 if p_recipient_id !~ '^U[0-9a-f]{32}$' then raise exception 'PLATFORM_INVALID_INPUT';end if;
 select * into c from platform_private.merchant_notification_challenges
 where code_hash=p_code_hash and used_at is null and expires_at>clock_timestamp() for update;
 if not found or c.messaging_channel_id<>p_messaging_channel_id or c.login_channel_id<>p_login_channel_id
 then raise exception 'NOTIFICATION_BINDING_EXPIRED';end if;
 if c.candidate_recipient_id is not null and c.candidate_recipient_id<>p_recipient_id
 then raise exception 'NOTIFICATION_BINDING_CONFLICT';end if;
 update platform_private.merchant_notification_challenges
 set candidate_recipient_id=p_recipient_id,proved_at=coalesce(proved_at,clock_timestamp())
 where code_hash=p_code_hash;
 return true;
end $$;
revoke all on function public.platform_notification_recipient_proof_store(text,text,text,text) from public,anon,authenticated;
grant execute on function public.platform_notification_recipient_proof_store(text,text,text,text) to service_role;

create or replace function public.platform_notification_recipient_finish(
 p_actor text,p_tenant_id uuid,p_issued_at timestamptz,p_code_hash text
) returns jsonb language plpgsql set search_path='' as $$
declare c platform_private.merchant_notification_challenges;
begin
 if not platform_private.notification_admin_allowed(p_actor,p_tenant_id,p_issued_at)
 then raise exception 'BUSINESS_FORBIDDEN';end if;
 select * into c from platform_private.merchant_notification_challenges where
  code_hash=p_code_hash and tenant_id=p_tenant_id and login_line_user_id=p_actor
  and used_at is null and expires_at>clock_timestamp() and candidate_recipient_id is not null for update;
 if not found then raise exception 'NOTIFICATION_BINDING_NOT_VERIFIED';end if;
 if not exists(select 1 from platform_private.merchant_notification_login n where n.tenant_id=p_tenant_id
   and n.messaging_channel_id=c.messaging_channel_id and n.login_channel_id=c.login_channel_id and n.login_liff_id=c.login_liff_id)
  or not exists(select 1 from platform_private.module_notification_routes r where r.tenant_id=p_tenant_id
   and r.feature='booking' and r.purpose='admin' and r.mode='custom' and r.channel_id=c.messaging_channel_id)
 then raise exception 'NOTIFICATION_BINDING_STALE';end if;
 insert into platform_private.merchant_notification_recipients(
   tenant_id,login_line_user_id,messaging_channel_id,notification_line_user_id,status,verified_at,revoked_at)
 values(p_tenant_id,p_actor,c.messaging_channel_id,c.candidate_recipient_id,'active',clock_timestamp(),null)
 on conflict(tenant_id,login_line_user_id) do update set
  messaging_channel_id=excluded.messaging_channel_id,notification_line_user_id=excluded.notification_line_user_id,
  status='active',verified_at=excluded.verified_at,revoked_at=null;
 update platform_private.merchant_notification_challenges set used_at=clock_timestamp() where code_hash=p_code_hash;
 insert into platform_private.audit_events(actor,tenant_id,action,detail)
 values(p_actor,p_tenant_id,'ADMIN_RECIPIENT_BOUND',jsonb_build_object('messagingChannel',c.messaging_channel_id,'result','success'));
 return jsonb_build_object('bound',true,'messagingChannelId',c.messaging_channel_id);
end $$;
revoke all on function public.platform_notification_recipient_finish(text,uuid,timestamptz,text) from public,anon,authenticated;
grant execute on function public.platform_notification_recipient_finish(text,uuid,timestamptz,text) to service_role;

create or replace function public.platform_notification_recipient_for_push(
 p_actor text,p_tenant_id uuid,p_issued_at timestamptz,p_messaging_channel_id text
) returns jsonb language sql stable set search_path='' as $$
 select jsonb_build_object('recipientId',b.notification_line_user_id,'messagingChannelId',b.messaging_channel_id)
 from platform_private.merchant_notification_recipients b
 where b.tenant_id=p_tenant_id and b.login_line_user_id=p_actor
  and b.messaging_channel_id=p_messaging_channel_id and b.status='active'
  and platform_private.notification_admin_allowed(p_actor,p_tenant_id,p_issued_at)
  and exists(select 1 from platform_private.module_notification_routes r
    where r.tenant_id=p_tenant_id and r.feature='booking' and r.purpose='admin'
     and r.mode='custom' and r.channel_id=b.messaging_channel_id)
$$;
revoke all on function public.platform_notification_recipient_for_push(text,uuid,timestamptz,text) from public,anon,authenticated;
grant execute on function public.platform_notification_recipient_for_push(text,uuid,timestamptz,text) to service_role;

create or replace function public.platform_notification_recipient_revoke(
 p_actor text,p_tenant_id uuid,p_issued_at timestamptz
) returns jsonb language plpgsql set search_path='' as $$
begin
 if not platform_private.notification_admin_allowed(p_actor,p_tenant_id,p_issued_at)
 then raise exception 'BUSINESS_FORBIDDEN';end if;
 update platform_private.merchant_notification_recipients set status='revoked',revoked_at=clock_timestamp()
  where tenant_id=p_tenant_id and login_line_user_id=p_actor and status='active';
 delete from platform_private.merchant_notification_challenges where tenant_id=p_tenant_id and login_line_user_id=p_actor;
 insert into platform_private.audit_events(actor,tenant_id,action,detail)
 values(p_actor,p_tenant_id,'ADMIN_RECIPIENT_REVOKED',jsonb_build_object('result','success'));
 return '{"bound":false}'::jsonb;
end $$;
revoke all on function public.platform_notification_recipient_revoke(text,uuid,timestamptz) from public,anon,authenticated;
grant execute on function public.platform_notification_recipient_revoke(text,uuid,timestamptz) to service_role;

-- Never trust a target manager ID supplied by the browser for direct elevation.
create or replace function public.platform_merchant_admin_access_request(p_actor text,p_tenant_id uuid)
returns jsonb language plpgsql set search_path='' as $$
declare t platform_private.tenants;g platform_private.merchant_admin_grants;
begin
 if p_actor !~ '^U[0-9a-f]{32}$' then raise exception 'PLATFORM_INVALID_INPUT';end if;
 select * into t from platform_private.tenants where id=p_tenant_id and status='active';
 if not found or t.expires_at<=clock_timestamp() then raise exception 'BUSINESS_FORBIDDEN';end if;
 if t.owner_line_user_id=p_actor then return '{"role":"owner","status":"active"}'::jsonb;end if;
 insert into platform_private.merchant_admin_grants(tenant_id,login_line_user_id,role,state)
 values(t.id,p_actor,'notification_admin','pending')
 on conflict(tenant_id,login_line_user_id) do nothing;
 select * into g from platform_private.merchant_admin_grants
  where tenant_id=t.id and login_line_user_id=p_actor;
 return jsonb_build_object('role',g.role,'status',g.state);
end $$;
revoke all on function public.platform_merchant_admin_access_request(text,uuid) from public,anon,authenticated;
grant execute on function public.platform_merchant_admin_access_request(text,uuid) to service_role;

create or replace function public.platform_merchant_admin_grants_list(
 p_actor text,p_tenant_id uuid,p_issued_at timestamptz
) returns jsonb language plpgsql stable set search_path='' as $$
begin
 perform platform_private.require_merchant_access(p_actor,p_tenant_id,p_issued_at);
 if not exists(select 1 from platform_private.tenants where id=p_tenant_id and owner_line_user_id=p_actor)
 then raise exception 'BUSINESS_FORBIDDEN';end if;
 return coalesce((select jsonb_agg(jsonb_build_object('lineUserId',login_line_user_id,'role',role,'status',state,
  'requestedAt',requested_at,'approvedAt',approved_at) order by requested_at)
  from platform_private.merchant_admin_grants where tenant_id=p_tenant_id),'[]'::jsonb);
end $$;
revoke all on function public.platform_merchant_admin_grants_list(text,uuid,timestamptz) from public,anon,authenticated;
grant execute on function public.platform_merchant_admin_grants_list(text,uuid,timestamptz) to service_role;

create or replace function public.platform_merchant_admin_grants_review(
 p_actor text,p_tenant_id uuid,p_issued_at timestamptz,p_target text,p_decision text
) returns jsonb language plpgsql set search_path='' as $$
declare g platform_private.merchant_admin_grants;
begin
 perform platform_private.require_merchant_access(p_actor,p_tenant_id,p_issued_at);
 if not exists(select 1 from platform_private.tenants where id=p_tenant_id and owner_line_user_id=p_actor)
 then raise exception 'BUSINESS_FORBIDDEN';end if;
 if p_target !~ '^U[0-9a-f]{32}$' or p_decision not in ('active','suspended')
 then raise exception 'PLATFORM_INVALID_INPUT';end if;
 select * into g from platform_private.merchant_admin_grants
  where tenant_id=p_tenant_id and login_line_user_id=p_target for update;
 if not found then raise exception 'BUSINESS_FORBIDDEN';end if;
 update platform_private.merchant_admin_grants
 set state=p_decision,approved_by=p_actor,approved_at=case when p_decision='active' then clock_timestamp() else approved_at end,
  revoked_before=case when p_decision='suspended' then clock_timestamp() else revoked_before end
 where tenant_id=p_tenant_id and login_line_user_id=p_target;
 if p_decision='suspended' then
  update platform_private.merchant_notification_recipients set status='revoked',revoked_at=clock_timestamp()
   where tenant_id=p_tenant_id and login_line_user_id=p_target and status='active';
  delete from platform_private.merchant_notification_challenges where tenant_id=p_tenant_id and login_line_user_id=p_target;
 end if;
 insert into platform_private.audit_events(actor,tenant_id,action,detail)
 values(p_actor,p_tenant_id,'MERCHANT_ADMIN_GRANT_REVIEWED',jsonb_build_object('decision',p_decision,'target',p_target,'result','success'));
 return jsonb_build_object('status',p_decision);
end $$;
revoke all on function public.platform_merchant_admin_grants_review(text,uuid,timestamptz,text,text) from public,anon,authenticated;
grant execute on function public.platform_merchant_admin_grants_review(text,uuid,timestamptz,text,text) to service_role;
 or p_name is null or char_length(trim(p_name)) not between 1 and 120
  or p_name ~ '[[:cntrl:]]' then raise exception 'PLATFORM_INVALID_INPUT';end if;
 select * into t from platform_private.tenants where id=p_tenant_id and status='active';
 if not found or t.expires_at<=clock_timestamp() then raise exception 'BUSINESS_FORBIDDEN';end if;
 if t.owner_line_user_id=p_actor then return '{"role":"owner","status":"active"}'::jsonb;end if;
 insert into platform_private.merchant_admin_grants(tenant_id,login_line_user_id,role,state)
 values(t.id,p_actor,'notification_admin','pending')
 on conflict(tenant_id,login_line_user_id) do nothing;
 select * into g from platform_private.merchant_admin_grants
  where tenant_id=t.id and login_line_user_id=p_actor;
 return jsonb_build_object('role',g.role,'status',g.state);
end $$;
revoke all on function public.platform_merchant_admin_access_request(text,uuid) from public,anon,authenticated;
grant execute on function public.platform_merchant_admin_access_request(text,uuid) to service_role;

create or replace function public.platform_merchant_admin_grants_list(
 p_actor text,p_tenant_id uuid,p_issued_at timestamptz
) returns jsonb language plpgsql stable set search_path='' as $$
begin
 perform platform_private.require_merchant_access(p_actor,p_tenant_id,p_issued_at);
 if not exists(select 1 from platform_private.tenants where id=p_tenant_id and owner_line_user_id=p_actor)
 then raise exception 'BUSINESS_FORBIDDEN';end if;
 return coalesce((select jsonb_agg(jsonb_build_object('lineUserId',login_line_user_id,'role',role,'status',state,
  'requestedAt',requested_at,'approvedAt',approved_at) order by requested_at)
  from platform_private.merchant_admin_grants where tenant_id=p_tenant_id),'[]'::jsonb);
end $$;
revoke all on function public.platform_merchant_admin_grants_list(text,uuid,timestamptz) from public,anon,authenticated;
grant execute on function public.platform_merchant_admin_grants_list(text,uuid,timestamptz) to service_role;

create or replace function public.platform_merchant_admin_grants_review(
 p_actor text,p_tenant_id uuid,p_issued_at timestamptz,p_target text,p_decision text
) returns jsonb language plpgsql set search_path='' as $$
declare g platform_private.merchant_admin_grants;
begin
 perform platform_private.require_merchant_access(p_actor,p_tenant_id,p_issued_at);
 if not exists(select 1 from platform_private.tenants where id=p_tenant_id and owner_line_user_id=p_actor)
 then raise exception 'BUSINESS_FORBIDDEN';end if;
 if p_target !~ '^U[0-9a-f]{32}$' or p_decision not in ('active','suspended')
 then raise exception 'PLATFORM_INVALID_INPUT';end if;
 select * into g from platform_private.merchant_admin_grants
  where tenant_id=p_tenant_id and login_line_user_id=p_target for update;
 if not found then raise exception 'BUSINESS_FORBIDDEN';end if;
 update platform_private.merchant_admin_grants
 set state=p_decision,approved_by=p_actor,approved_at=case when p_decision='active' then clock_timestamp() else approved_at end,
  revoked_before=case when p_decision='suspended' then clock_timestamp() else revoked_before end
 where tenant_id=p_tenant_id and login_line_user_id=p_target;
 if p_decision='suspended' then
  update platform_private.merchant_notification_recipients set status='revoked',revoked_at=clock_timestamp()
   where tenant_id=p_tenant_id and login_line_user_id=p_target and status='active';
  delete from platform_private.merchant_notification_challenges where tenant_id=p_tenant_id and login_line_user_id=p_target;
 end if;
 insert into platform_private.audit_events(actor,tenant_id,action,detail)
 values(p_actor,p_tenant_id,'MERCHANT_ADMIN_GRANT_REVIEWED',jsonb_build_object('decision',p_decision,'target',p_target,'result','success'));
 return jsonb_build_object('status',p_decision);
end $$;
revoke all on function public.platform_merchant_admin_grants_review(text,uuid,timestamptz,text,text) from public,anon,authenticated;
grant execute on function public.platform_merchant_admin_grants_review(text,uuid,timestamptz,text,text) to service_role;
),
 display_name text not null default 'LINE 使用者' check (char_length(display_name) between 1 and 120),
 role text not null default 'notification_admin' check (role in ('notification_admin','viewer')),
 state text not null default 'pending' check (state in ('pending','active','suspended')),
 requested_at timestamptz not null default clock_timestamp(),
 approved_by text,
 approved_at timestamptz,
 revoked_before timestamptz,
 primary key (tenant_id,login_line_user_id)
);
alter table platform_private.merchant_admin_grants enable row level security;
revoke all on platform_private.merchant_admin_grants from public,anon,authenticated;
grant select,insert,update on platform_private.merchant_admin_grants to service_role;

create table if not exists platform_private.merchant_notification_login (
 tenant_id uuid primary key references platform_private.tenants(id) on delete cascade,
 messaging_channel_id text not null check (messaging_channel_id ~ '^[0-9]{5,30}$'),
 login_channel_id text not null check (login_channel_id ~ '^[0-9]{5,30}$'),
 login_liff_id text not null check (login_liff_id ~ '^[0-9]{5,30}-[A-Za-z0-9_-]+$'),
 configured_by text not null,
 updated_at timestamptz not null default clock_timestamp(),
 constraint notification_identity_liff_matches_channel check (split_part(login_liff_id,'-',1)=login_channel_id)
);
alter table platform_private.merchant_notification_login enable row level security;
revoke all on platform_private.merchant_notification_login from public,anon,authenticated;
grant select,insert,update on platform_private.merchant_notification_login to service_role;

create table if not exists platform_private.merchant_notification_recipients (
 tenant_id uuid not null references platform_private.tenants(id) on delete cascade,
 login_line_user_id text not null check (login_line_user_id ~ '^U[0-9a-f]{32}$'),
 messaging_channel_id text not null check (messaging_channel_id ~ '^[0-9]{5,30}$'),
 notification_line_user_id text not null check (notification_line_user_id ~ '^U[0-9a-f]{32}$'),
 status text not null default 'active' check (status in ('active','revoked')),
 verified_at timestamptz not null default clock_timestamp(),
 revoked_at timestamptz,
 primary key (tenant_id,login_line_user_id)
);
create index if not exists notification_recipients_by_channel on platform_private.merchant_notification_recipients(tenant_id,messaging_channel_id,status);
alter table platform_private.merchant_notification_recipients enable row level security;
revoke all on platform_private.merchant_notification_recipients from public,anon,authenticated;
grant select,insert,update on platform_private.merchant_notification_recipients to service_role;

create table if not exists platform_private.merchant_notification_challenges (
 code_hash text primary key check (code_hash ~ '^[0-9a-f]{64}$'),
 tenant_id uuid not null references platform_private.tenants(id) on delete cascade,
 login_line_user_id text not null check (login_line_user_id ~ '^U[0-9a-f]{32}$'),
 messaging_channel_id text not null,
 login_channel_id text not null,
 login_liff_id text not null,
 candidate_recipient_id text check (candidate_recipient_id is null or candidate_recipient_id ~ '^U[0-9a-f]{32}$'),
 created_at timestamptz not null default clock_timestamp(),
 expires_at timestamptz not null,
 proved_at timestamptz,
 used_at timestamptz
);
create index if not exists notification_challenges_tenant_actor on platform_private.merchant_notification_challenges(tenant_id,login_line_user_id,expires_at);
alter table platform_private.merchant_notification_challenges enable row level security;
revoke all on platform_private.merchant_notification_challenges from public,anon,authenticated;
grant select,insert,update,delete on platform_private.merchant_notification_challenges to service_role;

-- Actor comes only from LINE's verified ID token in Edge. An explicit role
-- grants notification rights only; it does not grant booking writes or platform access.
create or replace function platform_private.notification_admin_allowed(p_actor text,p_tenant_id uuid,p_issued_at timestamptz)
returns boolean language sql stable set search_path='' as $$
 select exists (
  select 1 from platform_private.tenants t
  where t.id=p_tenant_id and t.status='active'
   and (t.expires_at is null or t.expires_at>clock_timestamp())
   and (t.access_revoked_before is null or p_issued_at>t.access_revoked_before)
   and (
    (t.owner_line_user_id=p_actor and exists(
      select 1 from platform_private.applications a
      join platform_private.admin_qualifications q on q.id=a.qualification_id
      where a.tenant_id=t.id and a.applicant_line_user_id=p_actor
       and a.status='approved' and q.status='approved'
       and (q.access_revoked_before is null or p_issued_at>q.access_revoked_before)))
    or exists(select 1 from platform_private.merchant_admin_grants g
      where g.tenant_id=t.id and g.login_line_user_id=p_actor
        and g.role='notification_admin' and g.state='active'
        and (g.revoked_before is null or p_issued_at>g.revoked_before))
   )
 )
$$;
revoke all on function platform_private.notification_admin_allowed(text,uuid,timestamptz) from public,anon,authenticated;
grant execute on function platform_private.notification_admin_allowed(text,uuid,timestamptz) to service_role;

create or replace function public.platform_notification_recipient_config_save(
 p_actor text,p_tenant_id uuid,p_issued_at timestamptz,
 p_expected_version integer,p_messaging_channel_id text,p_login_channel_id text,p_login_liff_id text
) returns jsonb language plpgsql set search_path='' as $$
declare t platform_private.tenants; changed boolean;
begin
 perform platform_private.require_merchant_access(p_actor,p_tenant_id,p_issued_at);
 select * into t from platform_private.tenants where id=p_tenant_id and owner_line_user_id=p_actor for update;
 if not found or t.status<>'active' then raise exception 'BUSINESS_FORBIDDEN'; end if;
 if p_expected_version<>t.version then raise exception 'PLATFORM_CONFLICT'; end if;
 if p_messaging_channel_id !~ '^[0-9]{5,30}$'
  or p_login_channel_id !~ '^[0-9]{5,30}$'
  or p_login_liff_id !~ '^[0-9]{5,30}-[A-Za-z0-9_-]+$'
  or split_part(p_login_liff_id,'-',1)<>p_login_channel_id then raise exception 'PLATFORM_INVALID_INPUT';end if;
 if not exists(select 1 from platform_private.module_notification_routes r
   where r.tenant_id=t.id and r.feature='booking' and r.purpose='admin'
   and r.mode='custom' and r.channel_id=p_messaging_channel_id)
   then raise exception 'NOTIFICATION_NOT_CONFIGURED';end if;
 select exists(select 1 from platform_private.merchant_notification_login c
   where c.tenant_id=t.id and (c.messaging_channel_id<>p_messaging_channel_id
    or c.login_channel_id<>p_login_channel_id or c.login_liff_id<>p_login_liff_id))
   into changed;
 insert into platform_private.merchant_notification_login
  (tenant_id,messaging_channel_id,login_channel_id,login_liff_id,configured_by)
 values(t.id,p_messaging_channel_id,p_login_channel_id,p_login_liff_id,p_actor)
 on conflict(tenant_id) do update set
  messaging_channel_id=excluded.messaging_channel_id,
  login_channel_id=excluded.login_channel_id,login_liff_id=excluded.login_liff_id,
  configured_by=excluded.configured_by,updated_at=clock_timestamp();
 if changed then
  update platform_private.merchant_notification_recipients set status='revoked',revoked_at=clock_timestamp() where tenant_id=t.id and status='active';
  delete from platform_private.merchant_notification_challenges where tenant_id=t.id;
 end if;
 insert into platform_private.audit_events(actor,tenant_id,action,detail)
 values(p_actor,t.id,'ADMIN_RECIPIENT_LOGIN_CONFIG_UPDATED',
  jsonb_build_object('messagingChannel',p_messaging_channel_id,'loginChannel',p_login_channel_id,'resetBindings',changed));
 return jsonb_build_object('messagingChannelId',p_messaging_channel_id,'loginChannelId',p_login_channel_id,'loginLiffId',p_login_liff_id);
end $$;
revoke all on function public.platform_notification_recipient_config_save(text,uuid,timestamptz,integer,text,text,text) from public,anon,authenticated;
grant execute on function public.platform_notification_recipient_config_save(text,uuid,timestamptz,integer,text,text,text) to service_role;

create or replace function public.platform_notification_recipient_status(p_actor text,p_tenant_id uuid,p_issued_at timestamptz)
returns jsonb language plpgsql stable set search_path='' as $$
declare c platform_private.merchant_notification_login; r platform_private.merchant_notification_recipients;
begin
 if not platform_private.notification_admin_allowed(p_actor,p_tenant_id,p_issued_at)
 then raise exception 'BUSINESS_FORBIDDEN';end if;
 select * into c from platform_private.merchant_notification_login where tenant_id=p_tenant_id;
 select * into r from platform_private.merchant_notification_recipients
  where tenant_id=p_tenant_id and login_line_user_id=p_actor;
 return jsonb_build_object('configured',c.tenant_id is not null,
  'messagingChannelId',c.messaging_channel_id,'loginChannelId',c.login_channel_id,
  'loginLiffId',c.login_liff_id,
  'bound',coalesce(r.status='active' and r.messaging_channel_id=c.messaging_channel_id,false),
  'verifiedAt',case when r.status='active' and r.messaging_channel_id=c.messaging_channel_id then r.verified_at else null end);
end $$;
revoke all on function public.platform_notification_recipient_status(text,uuid,timestamptz) from public,anon,authenticated;
grant execute on function public.platform_notification_recipient_status(text,uuid,timestamptz) to service_role;

create or replace function public.platform_notification_recipient_begin(
 p_actor text,p_tenant_id uuid,p_issued_at timestamptz,p_code_hash text
) returns jsonb language plpgsql set search_path='' as $$
declare c platform_private.merchant_notification_login;
begin
 if p_code_hash !~ '^[0-9a-f]{64}$' or not platform_private.notification_admin_allowed(p_actor,p_tenant_id,p_issued_at)
 then raise exception 'BUSINESS_FORBIDDEN';end if;
 select * into c from platform_private.merchant_notification_login where tenant_id=p_tenant_id;
 if not found or not exists(
  select 1 from platform_private.module_notification_routes r
   where r.tenant_id=p_tenant_id and r.feature='booking' and r.purpose='admin'
    and r.mode='custom' and r.channel_id=c.messaging_channel_id)
 then raise exception 'NOTIFICATION_NOT_CONFIGURED';end if;
 delete from platform_private.merchant_notification_challenges
  where tenant_id=p_tenant_id and login_line_user_id=p_actor and (expires_at<=clock_timestamp() or used_at is null);
 insert into platform_private.merchant_notification_challenges
  (code_hash,tenant_id,login_line_user_id,messaging_channel_id,login_channel_id,login_liff_id,expires_at)
 values(p_code_hash,p_tenant_id,p_actor,c.messaging_channel_id,c.login_channel_id,c.login_liff_id,clock_timestamp()+interval '5 minutes');
 return jsonb_build_object('loginLiffId',c.login_liff_id,'expiresInSeconds',300);
end $$;
revoke all on function public.platform_notification_recipient_begin(text,uuid,timestamptz,text) from public,anon,authenticated;
grant execute on function public.platform_notification_recipient_begin(text,uuid,timestamptz,text) to service_role;

create or replace function public.platform_notification_recipient_proof_read(p_code_hash text)
returns jsonb language sql stable set search_path='' as $$
 select jsonb_build_object('tenantId',c.tenant_id,'messagingChannelId',c.messaging_channel_id,
  'loginChannelId',c.login_channel_id,'loginLiffId',c.login_liff_id)
 from platform_private.merchant_notification_challenges c
 join platform_private.tenants t on t.id=c.tenant_id
 join platform_private.merchant_notification_login n on n.tenant_id=c.tenant_id
 where c.code_hash=p_code_hash and c.used_at is null and c.expires_at>clock_timestamp()
  and t.status='active' and (t.expires_at is null or t.expires_at>clock_timestamp())
  and c.messaging_channel_id=n.messaging_channel_id
  and c.login_channel_id=n.login_channel_id and c.login_liff_id=n.login_liff_id
  and exists(select 1 from platform_private.module_notification_routes r where r.tenant_id=c.tenant_id
   and r.feature='booking' and r.purpose='admin' and r.mode='custom'
   and r.channel_id=c.messaging_channel_id)
$$;
revoke all on function public.platform_notification_recipient_proof_read(text) from public,anon,authenticated;
grant execute on function public.platform_notification_recipient_proof_read(text) to service_role;

create or replace function public.platform_notification_recipient_proof_store(
 p_code_hash text,p_recipient_id text,p_messaging_channel_id text,p_login_channel_id text
) returns boolean language plpgsql set search_path='' as $$
declare c platform_private.merchant_notification_challenges;
begin
 if p_recipient_id !~ '^U[0-9a-f]{32}$' then raise exception 'PLATFORM_INVALID_INPUT';end if;
 select * into c from platform_private.merchant_notification_challenges
 where code_hash=p_code_hash and used_at is null and expires_at>clock_timestamp() for update;
 if not found or c.messaging_channel_id<>p_messaging_channel_id or c.login_channel_id<>p_login_channel_id
 then raise exception 'NOTIFICATION_BINDING_EXPIRED';end if;
 if c.candidate_recipient_id is not null and c.candidate_recipient_id<>p_recipient_id
 then raise exception 'NOTIFICATION_BINDING_CONFLICT';end if;
 update platform_private.merchant_notification_challenges
 set candidate_recipient_id=p_recipient_id,proved_at=coalesce(proved_at,clock_timestamp())
 where code_hash=p_code_hash;
 return true;
end $$;
revoke all on function public.platform_notification_recipient_proof_store(text,text,text,text) from public,anon,authenticated;
grant execute on function public.platform_notification_recipient_proof_store(text,text,text,text) to service_role;

create or replace function public.platform_notification_recipient_finish(
 p_actor text,p_tenant_id uuid,p_issued_at timestamptz,p_code_hash text
) returns jsonb language plpgsql set search_path='' as $$
declare c platform_private.merchant_notification_challenges;
begin
 if not platform_private.notification_admin_allowed(p_actor,p_tenant_id,p_issued_at)
 then raise exception 'BUSINESS_FORBIDDEN';end if;
 select * into c from platform_private.merchant_notification_challenges where
  code_hash=p_code_hash and tenant_id=p_tenant_id and login_line_user_id=p_actor
  and used_at is null and expires_at>clock_timestamp() and candidate_recipient_id is not null for update;
 if not found then raise exception 'NOTIFICATION_BINDING_NOT_VERIFIED';end if;
 if not exists(select 1 from platform_private.merchant_notification_login n where n.tenant_id=p_tenant_id
   and n.messaging_channel_id=c.messaging_channel_id and n.login_channel_id=c.login_channel_id and n.login_liff_id=c.login_liff_id)
  or not exists(select 1 from platform_private.module_notification_routes r where r.tenant_id=p_tenant_id
   and r.feature='booking' and r.purpose='admin' and r.mode='custom' and r.channel_id=c.messaging_channel_id)
 then raise exception 'NOTIFICATION_BINDING_STALE';end if;
 insert into platform_private.merchant_notification_recipients(
   tenant_id,login_line_user_id,messaging_channel_id,notification_line_user_id,status,verified_at,revoked_at)
 values(p_tenant_id,p_actor,c.messaging_channel_id,c.candidate_recipient_id,'active',clock_timestamp(),null)
 on conflict(tenant_id,login_line_user_id) do update set
  messaging_channel_id=excluded.messaging_channel_id,notification_line_user_id=excluded.notification_line_user_id,
  status='active',verified_at=excluded.verified_at,revoked_at=null;
 update platform_private.merchant_notification_challenges set used_at=clock_timestamp() where code_hash=p_code_hash;
 insert into platform_private.audit_events(actor,tenant_id,action,detail)
 values(p_actor,p_tenant_id,'ADMIN_RECIPIENT_BOUND',jsonb_build_object('messagingChannel',c.messaging_channel_id,'result','success'));
 return jsonb_build_object('bound',true,'messagingChannelId',c.messaging_channel_id);
end $$;
revoke all on function public.platform_notification_recipient_finish(text,uuid,timestamptz,text) from public,anon,authenticated;
grant execute on function public.platform_notification_recipient_finish(text,uuid,timestamptz,text) to service_role;

create or replace function public.platform_notification_recipient_for_push(
 p_actor text,p_tenant_id uuid,p_issued_at timestamptz,p_messaging_channel_id text
) returns jsonb language sql stable set search_path='' as $$
 select jsonb_build_object('recipientId',b.notification_line_user_id,'messagingChannelId',b.messaging_channel_id)
 from platform_private.merchant_notification_recipients b
 where b.tenant_id=p_tenant_id and b.login_line_user_id=p_actor
  and b.messaging_channel_id=p_messaging_channel_id and b.status='active'
  and platform_private.notification_admin_allowed(p_actor,p_tenant_id,p_issued_at)
  and exists(select 1 from platform_private.module_notification_routes r
    where r.tenant_id=p_tenant_id and r.feature='booking' and r.purpose='admin'
     and r.mode='custom' and r.channel_id=b.messaging_channel_id)
$$;
revoke all on function public.platform_notification_recipient_for_push(text,uuid,timestamptz,text) from public,anon,authenticated;
grant execute on function public.platform_notification_recipient_for_push(text,uuid,timestamptz,text) to service_role;

create or replace function public.platform_notification_recipient_revoke(
 p_actor text,p_tenant_id uuid,p_issued_at timestamptz
) returns jsonb language plpgsql set search_path='' as $$
begin
 if not platform_private.notification_admin_allowed(p_actor,p_tenant_id,p_issued_at)
 then raise exception 'BUSINESS_FORBIDDEN';end if;
 update platform_private.merchant_notification_recipients set status='revoked',revoked_at=clock_timestamp()
  where tenant_id=p_tenant_id and login_line_user_id=p_actor and status='active';
 delete from platform_private.merchant_notification_challenges where tenant_id=p_tenant_id and login_line_user_id=p_actor;
 insert into platform_private.audit_events(actor,tenant_id,action,detail)
 values(p_actor,p_tenant_id,'ADMIN_RECIPIENT_REVOKED',jsonb_build_object('result','success'));
 return '{"bound":false}'::jsonb;
end $$;
revoke all on function public.platform_notification_recipient_revoke(text,uuid,timestamptz) from public,anon,authenticated;
grant execute on function public.platform_notification_recipient_revoke(text,uuid,timestamptz) to service_role;

-- Never trust a target manager ID supplied by the browser for direct elevation.
create or replace function public.platform_merchant_admin_access_request(p_actor text,p_tenant_id uuid)
returns jsonb language plpgsql set search_path='' as $$
declare t platform_private.tenants;g platform_private.merchant_admin_grants;
begin
 if p_actor !~ '^U[0-9a-f]{32}$' then raise exception 'PLATFORM_INVALID_INPUT';end if;
 select * into t from platform_private.tenants where id=p_tenant_id and status='active';
 if not found or t.expires_at<=clock_timestamp() then raise exception 'BUSINESS_FORBIDDEN';end if;
 if t.owner_line_user_id=p_actor then return '{"role":"owner","status":"active"}'::jsonb;end if;
 insert into platform_private.merchant_admin_grants(tenant_id,login_line_user_id,role,state)
 values(t.id,p_actor,'notification_admin','pending')
 on conflict(tenant_id,login_line_user_id) do nothing;
 select * into g from platform_private.merchant_admin_grants
  where tenant_id=t.id and login_line_user_id=p_actor;
 return jsonb_build_object('role',g.role,'status',g.state);
end $$;
revoke all on function public.platform_merchant_admin_access_request(text,uuid) from public,anon,authenticated;
grant execute on function public.platform_merchant_admin_access_request(text,uuid) to service_role;

create or replace function public.platform_merchant_admin_grants_list(
 p_actor text,p_tenant_id uuid,p_issued_at timestamptz
) returns jsonb language plpgsql stable set search_path='' as $$
begin
 perform platform_private.require_merchant_access(p_actor,p_tenant_id,p_issued_at);
 if not exists(select 1 from platform_private.tenants where id=p_tenant_id and owner_line_user_id=p_actor)
 then raise exception 'BUSINESS_FORBIDDEN';end if;
 return coalesce((select jsonb_agg(jsonb_build_object('lineUserId',login_line_user_id,'role',role,'status',state,
  'requestedAt',requested_at,'approvedAt',approved_at) order by requested_at)
  from platform_private.merchant_admin_grants where tenant_id=p_tenant_id),'[]'::jsonb);
end $$;
revoke all on function public.platform_merchant_admin_grants_list(text,uuid,timestamptz) from public,anon,authenticated;
grant execute on function public.platform_merchant_admin_grants_list(text,uuid,timestamptz) to service_role;

create or replace function public.platform_merchant_admin_grants_review(
 p_actor text,p_tenant_id uuid,p_issued_at timestamptz,p_target text,p_decision text
) returns jsonb language plpgsql set search_path='' as $$
declare g platform_private.merchant_admin_grants;
begin
 perform platform_private.require_merchant_access(p_actor,p_tenant_id,p_issued_at);
 if not exists(select 1 from platform_private.tenants where id=p_tenant_id and owner_line_user_id=p_actor)
 then raise exception 'BUSINESS_FORBIDDEN';end if;
 if p_target !~ '^U[0-9a-f]{32}$' or p_decision not in ('active','suspended')
 then raise exception 'PLATFORM_INVALID_INPUT';end if;
 select * into g from platform_private.merchant_admin_grants
  where tenant_id=p_tenant_id and login_line_user_id=p_target for update;
 if not found then raise exception 'BUSINESS_FORBIDDEN';end if;
 update platform_private.merchant_admin_grants
 set state=p_decision,approved_by=p_actor,approved_at=case when p_decision='active' then clock_timestamp() else approved_at end,
  revoked_before=case when p_decision='suspended' then clock_timestamp() else revoked_before end
 where tenant_id=p_tenant_id and login_line_user_id=p_target;
 if p_decision='suspended' then
  update platform_private.merchant_notification_recipients set status='revoked',revoked_at=clock_timestamp()
   where tenant_id=p_tenant_id and login_line_user_id=p_target and status='active';
  delete from platform_private.merchant_notification_challenges where tenant_id=p_tenant_id and login_line_user_id=p_target;
 end if;
 insert into platform_private.audit_events(actor,tenant_id,action,detail)
 values(p_actor,p_tenant_id,'MERCHANT_ADMIN_GRANT_REVIEWED',jsonb_build_object('decision',p_decision,'target',p_target,'result','success'));
 return jsonb_build_object('status',p_decision);
end $$;
revoke all on function public.platform_merchant_admin_grants_review(text,uuid,timestamptz,text,text) from public,anon,authenticated;
grant execute on function public.platform_merchant_admin_grants_review(text,uuid,timestamptz,text,text) to service_role;

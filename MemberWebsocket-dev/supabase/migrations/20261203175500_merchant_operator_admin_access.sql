-- Issue #634: explicit root-reviewed, tenant-scoped operator access.
-- No notification-only grant is promoted automatically. Existing owners remain unchanged.
alter table platform_private.merchant_admin_grants
  drop constraint if exists merchant_admin_grants_role_check;
alter table platform_private.merchant_admin_grants
  add constraint merchant_admin_grants_role_check
  check (role in ('notification_admin','viewer','operator_admin'));
alter table platform_private.merchant_admin_grants
  add column if not exists feature_grants jsonb not null default '{}'::jsonb,
  add column if not exists version integer not null default 1;
alter table platform_private.merchant_admin_grants
  add constraint merchant_admin_grants_features_object
  check (jsonb_typeof(feature_grants)='object'),
  add constraint merchant_admin_grants_positive_version check(version>=1);
create index if not exists merchant_operator_active_by_tenant
 on platform_private.merchant_admin_grants(tenant_id,login_line_user_id)
 where role='operator_admin' and state='active';

-- A validated server-side LINE identity is required before this RPC. The RPC
-- cannot confer authorization based on a name, notification recipient or URL.
create or replace function public.platform_operator_authorization(
 p_actor text,p_tenant_id uuid,p_issued_at timestamptz
) returns jsonb language plpgsql stable set search_path='' as $fn$
declare g platform_private.merchant_admin_grants;t platform_private.tenants;
begin
 if p_actor !~ '^U[0-9a-f]{32}$' or p_issued_at is null
    or not isfinite(p_issued_at) or p_issued_at>clock_timestamp()+interval '60 seconds'
 then return null; end if;
 select * into t from platform_private.tenants where id=p_tenant_id
  and status='active' and (expires_at is null or expires_at>clock_timestamp());
 if not found or (t.access_revoked_before is not null and p_issued_at<=t.access_revoked_before)
 then return null; end if;
 if not exists (
  select 1 from platform_private.applications a
  join platform_private.admin_qualifications q on q.id=a.qualification_id
  where a.tenant_id=t.id and a.applicant_line_user_id=t.owner_line_user_id
    and a.status='approved' and q.status='approved'
    and (q.access_revoked_before is null or p_issued_at>q.access_revoked_before)
 ) then return null;end if;
 select * into g from platform_private.merchant_admin_grants
  where tenant_id=t.id and login_line_user_id=p_actor
    and role='operator_admin' and state='active'
    and (revoked_before is null or p_issued_at>revoked_before);
 if not found then return null;end if;
 if not exists (select 1 from jsonb_each(g.feature_grants) f
  where f.value='true'::jsonb and t.features->>f.key='true')
 then return null;end if;
 return (select coalesce(jsonb_object_agg(f.key,true),'{}'::jsonb)
   from jsonb_each(g.feature_grants) f
   where f.value='true'::jsonb and t.features->>f.key='true');
end $fn$;
revoke all on function public.platform_operator_authorization(text,uuid,timestamptz) from public,anon,authenticated;
grant execute on function public.platform_operator_authorization(text,uuid,timestamptz) to service_role;

create or replace function public.platform_root_merchant_operators(p_actor text)
returns jsonb language plpgsql stable set search_path='' as $fn$
begin
 if not public.platform_is_super_admin(p_actor) then raise exception 'PLATFORM_ADMIN_REQUIRED';end if;
 return coalesce((select jsonb_agg(jsonb_build_object(
  'tenantId',t.id,'business',t.slug,'businessName',t.name,
  'lineUserId',g.login_line_user_id,'displayName',g.display_name,
  'role',g.role,'status',g.state,'version',g.version,
  'featureGrants',g.feature_grants,'tenantFeatures',t.features,
  'requestedAt',g.requested_at,'approvedAt',g.approved_at
 ) order by g.requested_at desc)
 from platform_private.merchant_admin_grants g
 join platform_private.tenants t on t.id=g.tenant_id),'[]'::jsonb);
end $fn$;
revoke all on function public.platform_root_merchant_operators(text) from public,anon,authenticated;
grant execute on function public.platform_root_merchant_operators(text) to service_role;

-- Root approval is the ONLY way to grant operator access. The existing
-- merchant owner review continues to grant notification-only access.
create or replace function public.platform_root_review_merchant_operator(
 p_actor text,p_tenant_id uuid,p_target text,p_expected_version integer,
 p_decision text,p_features jsonb
) returns jsonb language plpgsql set search_path='' as $fn$
declare t platform_private.tenants;g platform_private.merchant_admin_grants;
  new_features jsonb:=coalesce(p_features,'{}'::jsonb);
  operator_name text;
begin
 if not public.platform_is_super_admin(p_actor) then raise exception 'PLATFORM_ADMIN_REQUIRED';end if;
 if p_target !~ '^U[0-9a-f]{32}$' or p_expected_version is null or p_expected_version<1
    or p_decision not in ('active','suspended') then raise exception 'PLATFORM_INVALID_INPUT';end if;
 select * into t from platform_private.tenants where id=p_tenant_id for update;
 if not found or t.status<>'active' or t.expires_at<=clock_timestamp()
   or coalesce(t.runtime_schema !~ '^business_[a-f0-9]{32}
 then raise exception 'BUSINESS_FORBIDDEN';end if;
 if t.owner_line_user_id=p_target then raise exception 'PLATFORM_SELF_OR_ROOT_REVIEW_FORBIDDEN';end if;
 select * into g from platform_private.merchant_admin_grants
  where tenant_id=t.id and login_line_user_id=p_target for update;
 if not found then raise exception 'PLATFORM_APPLICATION_NOT_FOUND';end if;
 if g.version<>p_expected_version then raise exception 'PLATFORM_CONFLICT';end if;
 if p_decision='active' then
  if jsonb_typeof(new_features)<>'object' or not exists(select 1 from jsonb_each(new_features))
  then raise exception 'PLATFORM_INVALID_ENTITLEMENTS';end if;
  if exists(select 1 from jsonb_each(new_features) f
    where f.key not in ('membership','points','events','calendar','booking','frontdesk')
       or f.value<>'true'::jsonb or t.features->>f.key is distinct from 'true')
  then raise exception 'PLATFORM_INVALID_ENTITLEMENTS';end if;
  if not exists(select 1 from platform_private.applications a
    join platform_private.admin_qualifications q on q.id=a.qualification_id
    where a.tenant_id=t.id and a.applicant_line_user_id=t.owner_line_user_id
      and a.status='approved' and q.status='approved')
  then raise exception 'PLATFORM_QUALIFICATION_REQUIRED';end if;
 end if;
 update platform_private.merchant_admin_grants
 set role=case when p_decision='active' then 'operator_admin' else role end,
     state=p_decision,
     feature_grants=case when p_decision='active' then new_features else '{}'::jsonb end,
     version=version+1,
     approved_by=p_actor,
     approved_at=case when p_decision='active' then clock_timestamp() else approved_at end,
     revoked_before=case
       when p_decision='suspended'
         or (p_decision='active' and (g.state<>'active' or g.role<>'operator_admin'
          or g.feature_grants<>new_features))
       then clock_timestamp() else revoked_before end
 where tenant_id=t.id and login_line_user_id=p_target;
 -- Only the reviewed, server-owned tenant schema is updated. The row-level
 -- Edge action policy and SQL pre-request authority provide independent gates.
 if p_decision='active' then
  execute format('insert into %I.admins(line_user_id,display_name,role,status)
    values($1,$2,''admin'',''active'')
    on conflict(line_user_id) do update
    set role=''admin'',status=''active'',display_name=excluded.display_name,updated_at=clock_timestamp()',t.runtime_schema)
    using p_target,g.display_name;
 else
  execute format('update %I.admins set status=''disabled'',updated_at=clock_timestamp()
    where line_user_id=$1',t.runtime_schema) using p_target;
  update platform_private.merchant_notification_recipients
    set status='revoked',revoked_at=clock_timestamp()
    where tenant_id=t.id and login_line_user_id=p_target and status='active';
  delete from platform_private.merchant_notification_challenges
    where tenant_id=t.id and login_line_user_id=p_target;
 end if;
 insert into platform_private.audit_events(actor,tenant_id,action,detail)
 values(p_actor,t.id,'MERCHANT_OPERATOR_REVIEWED',
   jsonb_build_object('decision',p_decision,'target',p_target,
     'features',case when p_decision='active' then new_features else '{}'::jsonb end,
     'result','success'));
 return jsonb_build_object('status',p_decision,'version',g.version+1);
end $fn$;
revoke all on function public.platform_root_review_merchant_operator(text,uuid,text,integer,text,jsonb) from public,anon,authenticated;
grant execute on function public.platform_root_review_merchant_operator(text,uuid,text,integer,text,jsonb) to service_role;

-- Existing owner authorization is identical. Delegated operator authority is
-- rechecked on EVERY tenant-scoped PostgREST request, including updates.
-- Read-only requests avoid row locks; writes serialize against grant revocation.
create or replace function platform_private.require_runtime_admin_request(p_headers jsonb)
returns void language plpgsql set search_path='' as $fn$
declare
 headers jsonb:=p_headers;
 actor text;tenant_id uuid;issued_at timestamptz;profile text;
 q platform_private.admin_qualifications;t platform_private.tenants;
 g platform_private.merchant_admin_grants;
 readonly boolean:=current_setting('transaction_read_only')='on';
begin
 if not (headers ?| array['x-platform-admin-actor','x-platform-admin-tenant','x-platform-admin-issued-at']) then return;end if;
 if current_user<>'service_role' then raise sqlstate 'PT403' using message='PLATFORM_RUNTIME_CONTEXT_INVALID';end if;
 actor:=headers->>'x-platform-admin-actor';
 profile:=coalesce(headers->>'content-profile',headers->>'accept-profile');
 if actor is null or actor !~ '^U[0-9a-f]{32}$' or profile is null
    or profile !~ '^business_[a-f0-9]{32}$' then
  raise sqlstate 'PT403' using message='PLATFORM_RUNTIME_CONTEXT_INVALID';end if;
 begin
  tenant_id:=(headers->>'x-platform-admin-tenant')::uuid;
  issued_at:=(headers->>'x-platform-admin-issued-at')::timestamptz;
 exception when invalid_text_representation or invalid_datetime_format or datetime_field_overflow then
  raise sqlstate 'PT403' using message='PLATFORM_RUNTIME_CONTEXT_INVALID';
 end;
 if tenant_id is null then raise sqlstate 'PT403' using message='PLATFORM_RUNTIME_CONTEXT_INVALID';end if;
 if not readonly then perform pg_advisory_xact_lock(hashtextextended('booking-prices:'||profile,0));end if;
 if readonly then
  select * into t from platform_private.tenants where id=tenant_id;
 else
  select * into t from platform_private.tenants where id=tenant_id for share;
 end if;
 if not found or t.runtime_schema is distinct from profile or t.status<>'active'
 then raise sqlstate 'PT403' using message='PLATFORM_TENANT_NOT_FOUND';end if;
 if issued_at is null or not isfinite(issued_at) or issued_at>clock_timestamp()+interval '60 seconds'
   or (t.access_revoked_before is not null and issued_at<=t.access_revoked_before)
 then raise sqlstate 'PT401' using message='TENANT_REAUTH_REQUIRED';end if;
 if t.expires_at<=clock_timestamp() then raise sqlstate 'PT403' using message='TENANT_EXPIRED';end if;
 if actor=t.owner_line_user_id then
  if readonly then
   select * into q from platform_private.admin_qualifications where applicant_line_user_id=actor;
  else
   select * into q from platform_private.admin_qualifications where applicant_line_user_id=actor for share;
  end if;
  if not found or q.status<>'approved' then raise sqlstate 'PT403' using message='PLATFORM_QUALIFICATION_REQUIRED';end if;
  if q.access_revoked_before is not null and issued_at<=q.access_revoked_before
  then raise sqlstate 'PT401' using message='TENANT_REAUTH_REQUIRED';end if;
  if not exists(select 1 from platform_private.applications a
    where a.tenant_id=t.id and a.applicant_line_user_id=actor and a.status='approved')
  then raise sqlstate 'PT403' using message='PLATFORM_APPLICATION_NOT_APPROVED';end if;
 else
  if readonly then
   select * into g from platform_private.merchant_admin_grants
    where tenant_id=t.id and login_line_user_id=actor;
  else
   select * into g from platform_private.merchant_admin_grants
    where tenant_id=t.id and login_line_user_id=actor for share;
  end if;
  if not found or g.role<>'operator_admin' or g.state<>'active'
    or not exists(select 1 from jsonb_each(g.feature_grants) f
      where f.value='true'::jsonb and t.features->>f.key='true')
  then raise sqlstate 'PT403' using message='BUSINESS_ADMIN_REQUIRED';end if;
  if g.revoked_before is not null and issued_at<=g.revoked_before
  then raise sqlstate 'PT401' using message='TENANT_REAUTH_REQUIRED';end if;
  if not exists(select 1 from platform_private.applications a
    join platform_private.admin_qualifications q on q.id=a.qualification_id
    where a.tenant_id=t.id and a.applicant_line_user_id=t.owner_line_user_id
      and a.status='approved' and q.status='approved'
      and (q.access_revoked_before is null or issued_at>q.access_revoked_before))
  then raise sqlstate 'PT403' using message='PLATFORM_QUALIFICATION_REQUIRED';end if;
 end if;
end $fn$;
revoke all on function platform_private.require_runtime_admin_request(jsonb) from public,anon,authenticated;
grant execute on function platform_private.require_runtime_admin_request(jsonb) to service_role;

-- Keep independent notification permissions for a reviewed operator when booking
-- is explicitly granted; notification-only recipients remain non-operators.
create or replace function platform_private.notification_admin_allowed(
 p_actor text,p_tenant_id uuid,p_issued_at timestamptz
) returns boolean language sql stable set search_path='' as $fn$
select exists(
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
    and ((g.role='notification_admin') or (g.role='operator_admin' and g.feature_grants->>'booking'='true'))
    and g.state='active'
    and (g.revoked_before is null or p_issued_at>g.revoked_before))
 )
)
$fn$;
revoke all on function platform_private.notification_admin_allowed(text,uuid,timestamptz) from public,anon,authenticated;
grant execute on function platform_private.notification_admin_allowed(text,uuid,timestamptz) to service_role;
,true)
 then raise exception 'BUSINESS_FORBIDDEN';end if;
 if t.owner_line_user_id=p_target then raise exception 'PLATFORM_SELF_OR_ROOT_REVIEW_FORBIDDEN';end if;
 select * into g from platform_private.merchant_admin_grants
  where tenant_id=t.id and login_line_user_id=p_target for update;
 if not found then raise exception 'PLATFORM_APPLICATION_NOT_FOUND';end if;
 if g.version<>p_expected_version then raise exception 'PLATFORM_CONFLICT';end if;
 if p_decision='active' then
  if jsonb_typeof(new_features)<>'object' or not exists(select 1 from jsonb_each(new_features))
  then raise exception 'PLATFORM_INVALID_ENTITLEMENTS';end if;
  if exists(select 1 from jsonb_each(new_features) f
    where f.key not in ('membership','points','events','calendar','booking','frontdesk')
       or f.value<>'true'::jsonb or t.features->>f.key is distinct from 'true')
  then raise exception 'PLATFORM_INVALID_ENTITLEMENTS';end if;
  if not exists(select 1 from platform_private.applications a
    join platform_private.admin_qualifications q on q.id=a.qualification_id
    where a.tenant_id=t.id and a.applicant_line_user_id=t.owner_line_user_id
      and a.status='approved' and q.status='approved')
  then raise exception 'PLATFORM_QUALIFICATION_REQUIRED';end if;
 end if;
 update platform_private.merchant_admin_grants
 set role=case when p_decision='active' then 'operator_admin' else role end,
     state=p_decision,
     feature_grants=case when p_decision='active' then new_features else '{}'::jsonb end,
     version=version+1,
     approved_by=p_actor,
     approved_at=case when p_decision='active' then clock_timestamp() else approved_at end,
     revoked_before=case
       when p_decision='suspended'
         or (p_decision='active' and (g.state<>'active' or g.role<>'operator_admin'
          or g.feature_grants<>new_features))
       then clock_timestamp() else revoked_before end
 where tenant_id=t.id and login_line_user_id=p_target;
 -- Only the reviewed, server-owned tenant schema is updated. The row-level
 -- Edge action policy and SQL pre-request authority provide independent gates.
 if p_decision='active' then
  execute format('insert into %I.admins(line_user_id,display_name,role,status)
    values($1,$2,''admin'',''active'')
    on conflict(line_user_id) do update
    set role=''admin'',status=''active'',display_name=excluded.display_name,updated_at=clock_timestamp()',t.runtime_schema)
    using p_target,g.display_name;
 else
  execute format('update %I.admins set status=''disabled'',updated_at=clock_timestamp()
    where line_user_id=$1',t.runtime_schema) using p_target;
  update platform_private.merchant_notification_recipients
    set status='revoked',revoked_at=clock_timestamp()
    where tenant_id=t.id and login_line_user_id=p_target and status='active';
  delete from platform_private.merchant_notification_challenges
    where tenant_id=t.id and login_line_user_id=p_target;
 end if;
 insert into platform_private.audit_events(actor,tenant_id,action,detail)
 values(p_actor,t.id,'MERCHANT_OPERATOR_REVIEWED',
   jsonb_build_object('decision',p_decision,'target',p_target,
     'features',case when p_decision='active' then new_features else '{}'::jsonb end,
     'result','success'));
 return jsonb_build_object('status',p_decision,'version',g.version+1);
end $fn$;
revoke all on function public.platform_root_review_merchant_operator(text,uuid,text,integer,text,jsonb) from public,anon,authenticated;
grant execute on function public.platform_root_review_merchant_operator(text,uuid,text,integer,text,jsonb) to service_role;

-- Existing owner authorization is identical. Delegated operator authority is
-- rechecked on EVERY tenant-scoped PostgREST request, including updates.
-- Read-only requests avoid row locks; writes serialize against grant revocation.
create or replace function platform_private.require_runtime_admin_request(p_headers jsonb)
returns void language plpgsql set search_path='' as $fn$
declare
 headers jsonb:=p_headers;
 actor text;tenant_id uuid;issued_at timestamptz;profile text;
 q platform_private.admin_qualifications;t platform_private.tenants;
 g platform_private.merchant_admin_grants;
 readonly boolean:=current_setting('transaction_read_only')='on';
begin
 if not (headers ?| array['x-platform-admin-actor','x-platform-admin-tenant','x-platform-admin-issued-at']) then return;end if;
 if current_user<>'service_role' then raise sqlstate 'PT403' using message='PLATFORM_RUNTIME_CONTEXT_INVALID';end if;
 actor:=headers->>'x-platform-admin-actor';
 profile:=coalesce(headers->>'content-profile',headers->>'accept-profile');
 if actor is null or actor !~ '^U[0-9a-f]{32}$' or profile is null
    or profile !~ '^business_[a-f0-9]{32}$' then
  raise sqlstate 'PT403' using message='PLATFORM_RUNTIME_CONTEXT_INVALID';end if;
 begin
  tenant_id:=(headers->>'x-platform-admin-tenant')::uuid;
  issued_at:=(headers->>'x-platform-admin-issued-at')::timestamptz;
 exception when invalid_text_representation or invalid_datetime_format or datetime_field_overflow then
  raise sqlstate 'PT403' using message='PLATFORM_RUNTIME_CONTEXT_INVALID';
 end;
 if tenant_id is null then raise sqlstate 'PT403' using message='PLATFORM_RUNTIME_CONTEXT_INVALID';end if;
 if not readonly then perform pg_advisory_xact_lock(hashtextextended('booking-prices:'||profile,0));end if;
 if readonly then
  select * into t from platform_private.tenants where id=tenant_id;
 else
  select * into t from platform_private.tenants where id=tenant_id for share;
 end if;
 if not found or t.runtime_schema is distinct from profile or t.status<>'active'
 then raise sqlstate 'PT403' using message='PLATFORM_TENANT_NOT_FOUND';end if;
 if issued_at is null or not isfinite(issued_at) or issued_at>clock_timestamp()+interval '60 seconds'
   or (t.access_revoked_before is not null and issued_at<=t.access_revoked_before)
 then raise sqlstate 'PT401' using message='TENANT_REAUTH_REQUIRED';end if;
 if t.expires_at<=clock_timestamp() then raise sqlstate 'PT403' using message='TENANT_EXPIRED';end if;
 if actor=t.owner_line_user_id then
  if readonly then
   select * into q from platform_private.admin_qualifications where applicant_line_user_id=actor;
  else
   select * into q from platform_private.admin_qualifications where applicant_line_user_id=actor for share;
  end if;
  if not found or q.status<>'approved' then raise sqlstate 'PT403' using message='PLATFORM_QUALIFICATION_REQUIRED';end if;
  if q.access_revoked_before is not null and issued_at<=q.access_revoked_before
  then raise sqlstate 'PT401' using message='TENANT_REAUTH_REQUIRED';end if;
  if not exists(select 1 from platform_private.applications a
    where a.tenant_id=t.id and a.applicant_line_user_id=actor and a.status='approved')
  then raise sqlstate 'PT403' using message='PLATFORM_APPLICATION_NOT_APPROVED';end if;
 else
  if readonly then
   select * into g from platform_private.merchant_admin_grants
    where tenant_id=t.id and login_line_user_id=actor;
  else
   select * into g from platform_private.merchant_admin_grants
    where tenant_id=t.id and login_line_user_id=actor for share;
  end if;
  if not found or g.role<>'operator_admin' or g.state<>'active'
    or not exists(select 1 from jsonb_each(g.feature_grants) f
      where f.value='true'::jsonb and t.features->>f.key='true')
  then raise sqlstate 'PT403' using message='BUSINESS_ADMIN_REQUIRED';end if;
  if g.revoked_before is not null and issued_at<=g.revoked_before
  then raise sqlstate 'PT401' using message='TENANT_REAUTH_REQUIRED';end if;
  if not exists(select 1 from platform_private.applications a
    join platform_private.admin_qualifications q on q.id=a.qualification_id
    where a.tenant_id=t.id and a.applicant_line_user_id=t.owner_line_user_id
      and a.status='approved' and q.status='approved'
      and (q.access_revoked_before is null or issued_at>q.access_revoked_before))
  then raise sqlstate 'PT403' using message='PLATFORM_QUALIFICATION_REQUIRED';end if;
 end if;
end $fn$;
revoke all on function platform_private.require_runtime_admin_request(jsonb) from public,anon,authenticated;
grant execute on function platform_private.require_runtime_admin_request(jsonb) to service_role;

-- Keep independent notification permissions for a reviewed operator when booking
-- is explicitly granted; notification-only recipients remain non-operators.
create or replace function platform_private.notification_admin_allowed(
 p_actor text,p_tenant_id uuid,p_issued_at timestamptz
) returns boolean language sql stable set search_path='' as $fn$
select exists(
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
    and ((g.role='notification_admin') or (g.role='operator_admin' and g.feature_grants->>'booking'='true'))
    and g.state='active'
    and (g.revoked_before is null or p_issued_at>g.revoked_before))
 )
)
$fn$;
revoke all on function platform_private.notification_admin_allowed(text,uuid,timestamptz) from public,anon,authenticated;
grant execute on function platform_private.notification_admin_allowed(text,uuid,timestamptz) to service_role;

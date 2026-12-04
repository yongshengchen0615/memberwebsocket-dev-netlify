-- Shared frontdesk OPERATIONS authorization only. This does not inspect or
-- change any OA delivery route, merchant credentials, local staff, or bookings.
-- No consumer can read customer data or mutate a booking through these RPCs.
create table platform_private.shared_frontdesk_portal (
 singleton boolean primary key default true check(singleton),
 enabled boolean not null default false,
 login_channel_id text,
 liff_id text,
 version integer not null default 1 check(version>0),
 identity_generation integer not null default 1 check(identity_generation>0),
 access_revoked_before timestamptz,
 rejection_policy jsonb,
 check((login_channel_id is null and liff_id is null and not enabled) or
       (login_channel_id is not null and liff_id is not null
        and login_channel_id ~ '^[0-9]{5,30}$' and liff_id ~ '^[0-9]{5,30}-[A-Za-z0-9_-]{1,80}$'
        and split_part(liff_id,'-',1)=login_channel_id))
);
insert into platform_private.shared_frontdesk_portal(singleton) values (true);

create table platform_private.shared_frontdesk_staff (
 id uuid primary key default gen_random_uuid(),
 login_channel_id text not null check(login_channel_id ~ '^[0-9]{5,30}$'),
 identity_generation integer not null check(identity_generation>0),
 line_user_id text not null check(line_user_id ~ '^U[0-9a-f]{32}$'),
 display_name text not null check(length(display_name) between 1 and 120),
 status text not null default 'pending' check(status in ('pending','approved','rejected','suspended')),
 version integer not null default 1 check(version>0),
 access_revoked_before timestamptz,
 requested_at timestamptz not null default clock_timestamp(),
 unique(login_channel_id,identity_generation,line_user_id)
);

create table platform_private.shared_frontdesk_stores (
 tenant_id uuid primary key references platform_private.tenants(id) on delete cascade,
 enabled boolean not null default false,
 share_staff_roster boolean not null default false,
 share_rejection_policy boolean not null default false,
 allow_confirm boolean not null default false,
 allow_reject boolean not null default false,
 allow_notify boolean not null default false,
 access_revoked_before timestamptz
);

-- Persist revocation for stores with no local LINE setup as well. The tenant
-- write already holds the tenant lock before this takes the shared-store lock.
create function platform_private.revoke_shared_frontdesk_on_feature_disable()
returns trigger language plpgsql security definer set search_path='' as $fn$
begin
 update platform_private.shared_frontdesk_stores
 set access_revoked_before=greatest(access_revoked_before,clock_timestamp())
 where tenant_id=new.id;
 return new;
end $fn$;
revoke all on function platform_private.revoke_shared_frontdesk_on_feature_disable() from public,anon,authenticated,service_role;
create trigger shared_frontdesk_feature_revocation after update of features
 on platform_private.tenants for each row
 when ((old.features->'booking'='true'::jsonb and new.features->'booking' is distinct from 'true'::jsonb)
    or (old.features->'frontdesk'='true'::jsonb and new.features->'frontdesk' is distinct from 'true'::jsonb))
 execute function platform_private.revoke_shared_frontdesk_on_feature_disable();

-- Merchant consent is separate from a root opt-in or staff assignment.
-- A merchant can decline while root configuration and grant rows remain.
create table platform_private.shared_frontdesk_merchant_consents (
 tenant_id uuid primary key references platform_private.tenants(id) on delete cascade,
 enabled boolean not null default false,
 access_revoked_before timestamptz,
 updated_at timestamptz not null default clock_timestamp()
);

create table platform_private.shared_frontdesk_grants (
 tenant_id uuid not null references platform_private.shared_frontdesk_stores(tenant_id) on delete cascade,
 staff_id uuid not null references platform_private.shared_frontdesk_staff(id) on delete cascade,
 can_review boolean not null default false,
 can_notify boolean not null default false,
 access_revoked_before timestamptz,
 primary key(tenant_id,staff_id)
);
create index shared_frontdesk_grants_staff on platform_private.shared_frontdesk_grants(staff_id,tenant_id);

alter table platform_private.shared_frontdesk_portal enable row level security;
alter table platform_private.shared_frontdesk_staff enable row level security;
alter table platform_private.shared_frontdesk_stores enable row level security;
alter table platform_private.shared_frontdesk_grants enable row level security;
alter table platform_private.shared_frontdesk_merchant_consents enable row level security;
revoke all on platform_private.shared_frontdesk_portal,platform_private.shared_frontdesk_staff,
 platform_private.shared_frontdesk_stores,platform_private.shared_frontdesk_grants,
 platform_private.shared_frontdesk_merchant_consents from public,anon,authenticated,service_role;

-- This deliberately contains no store list, person data, route credentials,
-- or provider proof. Edge can consume it to select the trusted Login audience.
create function public.platform_shared_frontdesk_public()
returns jsonb language sql stable security definer set search_path='' as $fn$
 select case when s.enabled then jsonb_build_object('enabled',true,'liffId',s.liff_id,'loginChannelId',s.login_channel_id)
             else jsonb_build_object('enabled',false) end
 from platform_private.shared_frontdesk_portal s where singleton=true;
$fn$;

-- An application is only an identity request; it carries no tenant, grant,
-- roles or OA credentials. The verified LINE token subject comes from Edge,
-- never from a future client payload. There is deliberately no consumer yet.
create function public.platform_shared_frontdesk_apply(
 p_actor text,p_channel_id text,p_issuer text,p_issued_at timestamptz,p_display_name text
) returns jsonb language plpgsql security definer set search_path='' as $fn$
declare v_cfg platform_private.shared_frontdesk_portal; v_staff platform_private.shared_frontdesk_staff;
 v_name text:=btrim(coalesce(p_display_name,''));
begin
 select * into strict v_cfg from platform_private.shared_frontdesk_portal where singleton=true for share;
 if not v_cfg.enabled then raise exception 'SHARED_FRONTDESK_UNAVAILABLE';end if;
 if p_issuer is distinct from 'https://access.line.me' or p_channel_id is distinct from v_cfg.login_channel_id
  or coalesce(p_actor,'') !~ '^U[0-9a-f]{32}$' or p_issued_at is null or not isfinite(p_issued_at)
  or p_issued_at>clock_timestamp()+interval '60 seconds'
  or p_issued_at<=coalesce(v_cfg.access_revoked_before,'-infinity'::timestamptz)
 then raise exception 'SHARED_FRONTDESK_AUTH_INVALID';end if;
 if length(v_name) not between 1 and 120 or v_name ~ '[[:cntrl:]]' then raise exception 'PLATFORM_INVALID_INPUT';end if;
 insert into platform_private.shared_frontdesk_staff(login_channel_id,identity_generation,line_user_id,display_name)
  values(p_channel_id,v_cfg.identity_generation,p_actor,v_name)
  on conflict(login_channel_id,identity_generation,line_user_id) do nothing;
 select * into strict v_staff from platform_private.shared_frontdesk_staff
  where login_channel_id=p_channel_id and identity_generation=v_cfg.identity_generation and line_user_id=p_actor for share;
 return jsonb_build_object('status',v_staff.status,'displayName',v_staff.display_name);
end $fn$;

-- Strictly an existing merchant owner's choice for their own store. This
-- cannot grant a staff role, enable root scopes, or alter an OA channel.
create function public.platform_shared_frontdesk_merchant_consent(
 p_actor text,p_tenant_id uuid,p_issued_at timestamptz,p_action text,p_enabled boolean
) returns jsonb language plpgsql security definer set search_path='' as $fn$
declare t platform_private.tenants; v_cfg platform_private.shared_frontdesk_portal;
 v_consent boolean; v_root boolean; v_configured boolean; v_active boolean;
begin
 if p_action is null or p_action not in ('get','save') or (p_action='save' and p_enabled is null)
 then raise exception 'PLATFORM_INVALID_INPUT';end if;
 t:=platform_private.require_merchant_access(p_actor,p_tenant_id,p_issued_at);
 if t.features->'booking' is distinct from 'true'::jsonb
  or t.features->'frontdesk' is distinct from 'true'::jsonb
  or t.runtime_schema is null then raise exception 'FRONTDESK_UNAVAILABLE';end if;
 if p_action='save' then
  insert into platform_private.shared_frontdesk_merchant_consents as previous(tenant_id,enabled,access_revoked_before)
   values(t.id,p_enabled,clock_timestamp())
   on conflict(tenant_id) do update set enabled=excluded.enabled,
    access_revoked_before=clock_timestamp(),updated_at=clock_timestamp()
   where previous.enabled is distinct from excluded.enabled;
  if found then
   insert into platform_private.audit_events(actor,tenant_id,action,detail)
    values(p_actor,t.id,'MERCHANT_SHARED_FRONTDESK_CONSENT_UPDATED',jsonb_build_object('enabled',p_enabled));
  end if;
 end if;
 select * into strict v_cfg from platform_private.shared_frontdesk_portal where singleton=true;
 select coalesce(s.enabled,false) into v_root from platform_private.shared_frontdesk_stores s where s.tenant_id=t.id;
 select coalesce(c.enabled,false) into v_consent from platform_private.shared_frontdesk_merchant_consents c where c.tenant_id=t.id;
 v_configured:=v_cfg.enabled and v_cfg.liff_id is not null;
 v_root:=coalesce(v_root,false);v_consent:=coalesce(v_consent,false);
 v_active:=v_configured and v_root and v_consent;
 return jsonb_build_object('enabled',v_consent,'rootConfigured',v_configured,'rootEnabled',v_root,
   'active',v_active,'sharedLiffId',case when v_active then v_cfg.liff_id else null end);
end $fn$;

-- Genuine root authority only: platform operators and merchant owners do not
-- get to enroll stores, approve identities, or change the shared preset.
-- All writes share the singleton lock; grant/policy mutations keep an
-- optimistic version and a durable request replay record without personal data.
create function public.platform_root_shared_frontdesk(
 p_actor text,p_action text,p_body jsonb
) returns jsonb language plpgsql security definer set search_path='' as $fn$
declare
 v_cfg platform_private.shared_frontdesk_portal; v_staff platform_private.shared_frontdesk_staff;
 v_tenant platform_private.tenants; v_store platform_private.shared_frontdesk_stores;
 v_existing platform_private.requests; v_hash text; v_result jsonb; v_request_id uuid; v_tenant_id uuid;
 v_channel text; v_liff text; v_enabled boolean; v_status text; v_changed boolean;
 v_roster jsonb; v_stores jsonb; v_grants jsonb;
 uuid_pattern constant text:='^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
begin
 if not public.platform_is_root_super_admin(p_actor) then raise exception 'PLATFORM_ROOT_REQUIRED';end if;
 if p_action is null or p_action not in ('get','portal.save','store.save','staff.review','grant.save','rejection-policy.save')
  or jsonb_typeof(p_body) is distinct from 'object' then raise exception 'PLATFORM_INVALID_INPUT';end if;
 if p_action<>'get' then
  if coalesce(p_body->>'requestId','') !~ uuid_pattern then raise exception 'PLATFORM_INVALID_INPUT';end if;
  v_request_id:=(p_body->>'requestId')::uuid;
  v_hash:=encode(sha256(convert_to(p_action||':'||(p_body-'requestId')::text,'UTF8')),'hex');
  perform pg_advisory_xact_lock(hashtextextended(v_request_id::text,0));
  select * into v_existing from platform_private.requests where request_id=v_request_id;
  if found then
   if v_existing.actor<>p_actor or v_existing.operation<>'root_shared_frontdesk' or v_existing.payload_hash<>v_hash
   then raise exception 'PLATFORM_REQUEST_CONFLICT';end if;
   return v_existing.result;
  end if;
  select * into strict v_cfg from platform_private.shared_frontdesk_portal where singleton=true for update;
  if p_body->'expectedVersion' is distinct from to_jsonb(v_cfg.version) then raise exception 'PLATFORM_CONFLICT';end if;
 else
  select * into strict v_cfg from platform_private.shared_frontdesk_portal where singleton=true;
 end if;

 if p_action='portal.save' then
  v_channel:=p_body->>'loginChannelId';v_liff:=p_body->>'liffId';
  if coalesce(v_channel,'') !~ '^[0-9]{5,30}$' or coalesce(v_liff,'') !~ '^[0-9]{5,30}-[A-Za-z0-9_-]{1,80}$'
   or split_part(v_liff,'-',1)<>v_channel or jsonb_typeof(p_body->'enabled') is distinct from 'boolean'
  then raise exception 'PLATFORM_INVALID_INPUT';end if;
  v_enabled:=(p_body->>'enabled')::boolean;
  v_changed:=v_channel is distinct from v_cfg.login_channel_id or v_liff is distinct from v_cfg.liff_id;
  update platform_private.shared_frontdesk_portal set
   enabled=v_enabled,login_channel_id=v_channel,liff_id=v_liff,
   identity_generation=identity_generation+case when v_changed then 1 else 0 end,
   access_revoked_before=case when v_changed or enabled<>v_enabled then clock_timestamp() else access_revoked_before end
  where singleton=true;
 elsif p_action in ('store.save','grant.save') then
  if coalesce(p_body->>'tenantId','') !~ uuid_pattern then raise exception 'PLATFORM_INVALID_INPUT';end if;
  v_tenant_id:=(p_body->>'tenantId')::uuid;
  -- Even root cannot add an active grant to an inactive/expired merchant or
  -- implicitly enable its regular booking/frontdesk capabilities.
  v_tenant:=platform_private.frontdesk_tenant(v_tenant_id);
  if p_action='store.save' then
   if exists(select 1 from unnest(array['enabled','shareStaffRoster','shareRejectionPolicy',
      'allowConfirm','allowReject','allowNotify']) k(key) where jsonb_typeof(p_body->k.key) is distinct from 'boolean')
   then raise exception 'PLATFORM_INVALID_INPUT';end if;
   insert into platform_private.shared_frontdesk_stores(tenant_id,enabled,share_staff_roster,share_rejection_policy,
     allow_confirm,allow_reject,allow_notify,access_revoked_before)
    values(v_tenant.id,(p_body->>'enabled')::boolean,(p_body->>'shareStaffRoster')::boolean,
    (p_body->>'shareRejectionPolicy')::boolean,(p_body->>'allowConfirm')::boolean,
    (p_body->>'allowReject')::boolean,(p_body->>'allowNotify')::boolean,clock_timestamp())
    on conflict(tenant_id) do update set enabled=excluded.enabled,share_staff_roster=excluded.share_staff_roster,
     share_rejection_policy=excluded.share_rejection_policy,allow_confirm=excluded.allow_confirm,
     allow_reject=excluded.allow_reject,allow_notify=excluded.allow_notify,access_revoked_before=clock_timestamp();
  else
   if coalesce(p_body->>'staffId','') !~ uuid_pattern or jsonb_typeof(p_body->'canReview') is distinct from 'boolean'
    or jsonb_typeof(p_body->'canNotify') is distinct from 'boolean' then raise exception 'PLATFORM_INVALID_INPUT';end if;
   select * into v_store from platform_private.shared_frontdesk_stores where tenant_id=v_tenant.id for share;
   if not found or (not v_store.enabled and ((p_body->>'canReview')::boolean or (p_body->>'canNotify')::boolean))
   then raise exception 'SHARED_FRONTDESK_STORE_NOT_OPTED_IN';end if;
   if ((p_body->>'canReview')::boolean and not (v_store.allow_confirm or v_store.allow_reject))
    or ((p_body->>'canNotify')::boolean and not v_store.allow_notify)
   then raise exception 'SHARED_FRONTDESK_STORE_FORBIDDEN';end if;
   select * into v_staff from platform_private.shared_frontdesk_staff where id=(p_body->>'staffId')::uuid
    and login_channel_id=v_cfg.login_channel_id and identity_generation=v_cfg.identity_generation for share;
   if not found or (v_staff.status<>'approved' and ((p_body->>'canReview')::boolean or (p_body->>'canNotify')::boolean))
   then raise exception 'SHARED_FRONTDESK_STAFF_NOT_APPROVED';end if;
   insert into platform_private.shared_frontdesk_grants(tenant_id,staff_id,can_review,can_notify,access_revoked_before)
    values(v_tenant.id,v_staff.id,(p_body->>'canReview')::boolean,(p_body->>'canNotify')::boolean,clock_timestamp())
    on conflict(tenant_id,staff_id) do update set can_review=excluded.can_review,can_notify=excluded.can_notify,
     access_revoked_before=clock_timestamp();
  end if;
 elsif p_action='staff.review' then
  if coalesce(p_body->>'staffId','') !~ uuid_pattern
   or coalesce(p_body->>'status','') not in ('approved','rejected','suspended')
   or jsonb_typeof(p_body->'staffVersion') is distinct from 'number' then raise exception 'PLATFORM_INVALID_INPUT';end if;
  v_status:=p_body->>'status';
  select * into v_staff from platform_private.shared_frontdesk_staff where id=(p_body->>'staffId')::uuid
   and login_channel_id=v_cfg.login_channel_id and identity_generation=v_cfg.identity_generation for update;
  if not found then raise exception 'SHARED_FRONTDESK_STAFF_NOT_FOUND';end if;
  if p_body->'staffVersion' is distinct from to_jsonb(v_staff.version) then raise exception 'PLATFORM_CONFLICT';end if;
  if v_staff.status<>v_status then
   update platform_private.shared_frontdesk_staff set status=v_status,version=version+1,
    access_revoked_before=case when v_status<>'approved' then clock_timestamp() else access_revoked_before end
    where id=v_staff.id;
  end if;
 elsif p_action='rejection-policy.save' then
  -- Separate versioned preset. Do not mutate regular/modification overrides
  -- in module_line; callers may resolve it only after per-tenant authorization.
  update platform_private.shared_frontdesk_portal set rejection_policy=
   platform_private.validate_frontdesk_rejection_settings(p_body->'rejectionPolicy',v_cfg.rejection_policy)
   where singleton=true;
 end if;

 if p_action<>'get' then
  update platform_private.shared_frontdesk_portal set version=version+1 where singleton=true returning * into v_cfg;
  v_result:=jsonb_build_object('version',v_cfg.version,'tenantId',v_tenant_id);
  insert into platform_private.audit_events(actor,tenant_id,action,detail)
   values(p_actor,v_tenant_id,'ROOT_SHARED_FRONTDESK_UPDATED',
     jsonb_strip_nulls(jsonb_build_object('operation',p_action,'version',v_cfg.version,'staffId',v_staff.id)));
  insert into platform_private.requests(request_id,actor,operation,payload_hash,result)
   values(v_request_id,p_actor,'root_shared_frontdesk',v_hash,v_result);
  return v_result;
 end if;

 select coalesce(jsonb_agg(jsonb_build_object('id',s.id,'displayName',s.display_name,'status',s.status,
    'version',s.version,'requestedAt',s.requested_at) order by s.requested_at desc,s.id),'[]'::jsonb) into v_roster
 from platform_private.shared_frontdesk_staff s
 where s.login_channel_id=v_cfg.login_channel_id and s.identity_generation=v_cfg.identity_generation;
 select coalesce(jsonb_agg(jsonb_build_object('tenantId',t.id,'name',t.name,'business',t.slug,
    'enabled',coalesce(s.enabled,false),'merchantOptedIn',coalesce(c.enabled,false),'shareStaffRoster',coalesce(s.share_staff_roster,false),
    'shareRejectionPolicy',coalesce(s.share_rejection_policy,false),'allowConfirm',coalesce(s.allow_confirm,false),
    'allowReject',coalesce(s.allow_reject,false),'allowNotify',coalesce(s.allow_notify,false))
    order by t.name,t.slug),'[]'::jsonb) into v_stores
 from platform_private.tenants t left join platform_private.shared_frontdesk_stores s on s.tenant_id=t.id
 left join platform_private.shared_frontdesk_merchant_consents c on c.tenant_id=t.id
 where t.status='active' and (t.expires_at is null or t.expires_at>clock_timestamp()) and t.runtime_schema is not null
  and t.features->'booking'='true'::jsonb and t.features->'frontdesk'='true'::jsonb;
 select coalesce(jsonb_agg(jsonb_build_object('tenantId',g.tenant_id,'staffId',g.staff_id,
    'canReview',g.can_review,'canNotify',g.can_notify) order by g.tenant_id,g.staff_id),'[]'::jsonb) into v_grants
 from platform_private.shared_frontdesk_grants g join platform_private.shared_frontdesk_staff s on s.id=g.staff_id
 where s.login_channel_id=v_cfg.login_channel_id and s.identity_generation=v_cfg.identity_generation;
 return jsonb_build_object('version',v_cfg.version,'portal',jsonb_build_object('enabled',v_cfg.enabled,
    'loginChannelId',coalesce(v_cfg.login_channel_id,''),'liffId',coalesce(v_cfg.liff_id,'')),
   'rejectionPolicy',coalesce(v_cfg.rejection_policy,platform_private.frontdesk_rejection_defaults()),
   'staff',v_roster,'stores',v_stores,'grants',v_grants);
end $fn$;

create function platform_private.require_shared_frontdesk_staff(
 p_actor text,p_channel_id text,p_issuer text,p_issued_at timestamptz
) returns platform_private.shared_frontdesk_staff
language plpgsql security invoker set search_path='' as $fn$
declare v_cfg platform_private.shared_frontdesk_portal; v_staff platform_private.shared_frontdesk_staff;
begin
 select * into strict v_cfg from platform_private.shared_frontdesk_portal where singleton=true for share;
 if not v_cfg.enabled then raise exception 'SHARED_FRONTDESK_UNAVAILABLE';end if;
 if p_issuer is distinct from 'https://access.line.me' or p_channel_id is distinct from v_cfg.login_channel_id
  or coalesce(p_actor,'') !~ '^U[0-9a-f]{32}$' or p_issued_at is null or not isfinite(p_issued_at)
  or p_issued_at>clock_timestamp()+interval '60 seconds'
  or p_issued_at<=coalesce(v_cfg.access_revoked_before,'-infinity'::timestamptz)
 then raise exception 'SHARED_FRONTDESK_AUTH_INVALID';end if;
 select * into v_staff from platform_private.shared_frontdesk_staff
  where login_channel_id=p_channel_id and identity_generation=v_cfg.identity_generation and line_user_id=p_actor for share;
 if not found or v_staff.status<>'approved' then raise exception 'SHARED_FRONTDESK_STAFF_NOT_APPROVED';end if;
 if p_issued_at<=coalesce(v_staff.access_revoked_before,'-infinity'::timestamptz)
 then raise exception 'SHARED_FRONTDESK_AUTH_INVALID';end if;
 return v_staff;
end $fn$;

-- Suitable for a switched list or future authorized aggregation. This is a
-- metadata projection, not an authorization token or a booking data source.
create function public.platform_shared_frontdesk_stores(
 p_actor text,p_channel_id text,p_issuer text,p_issued_at timestamptz
) returns jsonb language plpgsql security definer set search_path='' as $fn$
declare v_staff platform_private.shared_frontdesk_staff; v_list jsonb;
begin
 v_staff:=platform_private.require_shared_frontdesk_staff(p_actor,p_channel_id,p_issuer,p_issued_at);
 select coalesce(jsonb_agg(jsonb_build_object('business',t.slug,'name',t.name,
    'canConfirm',g.can_review and s.allow_confirm,'canReject',g.can_review and s.allow_reject,
    'canNotify',g.can_notify and s.allow_notify) order by t.name,t.slug),'[]'::jsonb)
  into v_list from platform_private.shared_frontdesk_grants g
  join platform_private.shared_frontdesk_stores s on s.tenant_id=g.tenant_id
  join platform_private.shared_frontdesk_merchant_consents c on c.tenant_id=s.tenant_id and c.enabled
  join platform_private.tenants t on t.id=s.tenant_id
  join platform_private.admin_qualifications q on q.applicant_line_user_id=t.owner_line_user_id
  where g.staff_id=v_staff.id and s.enabled
   and t.status='active' and t.runtime_schema is not null and (t.expires_at is null or t.expires_at>clock_timestamp())
   and q.status='approved' and t.features->'booking'='true'::jsonb and t.features->'frontdesk'='true'::jsonb
   and p_issued_at>coalesce(greatest(g.access_revoked_before,s.access_revoked_before,c.access_revoked_before,t.access_revoked_before,
     q.access_revoked_before,(t.module_line#>>'{booking,frontdesk,featureRevokedBefore}')::timestamptz),'-infinity'::timestamptz)
   and ((g.can_review and (s.allow_confirm or s.allow_reject)) or (g.can_notify and s.allow_notify));
 return jsonb_build_object('stores',v_list);
end $fn$;

-- Private capability resolution must be invoked by a future SQL operation in
-- the *same transaction* immediately before working on a merchant's data.
-- Neither a prior list response nor Edge's separate metadata check grants
-- access; do not return or trust a resolver result supplied by a browser.
create function platform_private.require_shared_frontdesk_store(
 p_actor text,p_channel_id text,p_issuer text,p_issued_at timestamptz,p_tenant_id uuid,p_scope text
) returns platform_private.tenants language plpgsql security invoker set search_path='' as $fn$
declare v_staff platform_private.shared_frontdesk_staff;v_tenant platform_private.tenants;
 v_store platform_private.shared_frontdesk_stores;v_grant platform_private.shared_frontdesk_grants;
 v_owner_cutoff timestamptz;v_consent platform_private.shared_frontdesk_merchant_consents;
begin
 if p_scope is null or p_scope not in ('read','confirm','reject','notify') then raise exception 'PLATFORM_INVALID_INPUT';end if;
 v_staff:=platform_private.require_shared_frontdesk_staff(p_actor,p_channel_id,p_issuer,p_issued_at);
 -- Avoid revealing unshared merchant status, and acquire the merchant lock
 -- before policy/grant row locks, matching tenant deletion's cascade order.
 if not exists(select 1 from platform_private.shared_frontdesk_stores s
  join platform_private.shared_frontdesk_grants g on g.tenant_id=s.tenant_id
  join platform_private.shared_frontdesk_merchant_consents c on c.tenant_id=s.tenant_id and c.enabled
  where s.tenant_id=p_tenant_id and s.enabled and g.staff_id=v_staff.id)
 then raise exception 'SHARED_FRONTDESK_STORE_FORBIDDEN';end if;
 v_tenant:=platform_private.frontdesk_tenant(p_tenant_id);
 select * into v_store from platform_private.shared_frontdesk_stores where tenant_id=p_tenant_id for share;
 if not found or not v_store.enabled then raise exception 'SHARED_FRONTDESK_STORE_FORBIDDEN';end if;
 select * into v_grant from platform_private.shared_frontdesk_grants
   where staff_id=v_staff.id and tenant_id=p_tenant_id for share;
 if not found or (case p_scope
   when 'read' then v_grant.can_review and (v_store.allow_confirm or v_store.allow_reject)
   when 'confirm' then v_grant.can_review and v_store.allow_confirm
   when 'reject' then v_grant.can_review and v_store.allow_reject
   when 'notify' then v_grant.can_notify and v_store.allow_notify
  end) is distinct from true then raise exception 'SHARED_FRONTDESK_STORE_FORBIDDEN';end if;
 select * into v_consent from platform_private.shared_frontdesk_merchant_consents where tenant_id=p_tenant_id for share;
 if not found or not v_consent.enabled then raise exception 'SHARED_FRONTDESK_STORE_FORBIDDEN';end if;
 select q.access_revoked_before into v_owner_cutoff from platform_private.admin_qualifications q
  where q.applicant_line_user_id=v_tenant.owner_line_user_id;
 if p_issued_at<=coalesce(greatest(v_grant.access_revoked_before,v_store.access_revoked_before,v_consent.access_revoked_before,v_tenant.access_revoked_before,
  v_owner_cutoff,(v_tenant.module_line#>>'{booking,frontdesk,featureRevokedBefore}')::timestamptz),'-infinity'::timestamptz) then raise exception 'SHARED_FRONTDESK_AUTH_INVALID';end if;
 return v_tenant;
end $fn$;

-- Metadata-only wrapper for validating a selected tenant. This deliberately
-- returns no runtime schema, root actor, globally scoped identifier or PII;
-- a later booking RPC must repeat the private capability check transactionally.
create function public.platform_shared_frontdesk_resolve(
 p_actor text,p_channel_id text,p_issuer text,p_issued_at timestamptz,p_tenant_id uuid,p_scope text
) returns jsonb language plpgsql security definer set search_path='' as $fn$
declare v_tenant platform_private.tenants;v_policy jsonb;
begin
 v_tenant:=platform_private.require_shared_frontdesk_store(p_actor,p_channel_id,p_issuer,p_issued_at,p_tenant_id,p_scope);
 if p_scope='reject' and exists(select 1 from platform_private.shared_frontdesk_stores s
   where s.tenant_id=v_tenant.id and s.share_rejection_policy) then
  select coalesce(rejection_policy,platform_private.frontdesk_rejection_defaults()) into v_policy
   from platform_private.shared_frontdesk_portal where singleton=true;
 end if;
 return jsonb_build_object('business',v_tenant.slug,'name',v_tenant.name,'scope',p_scope)
  ||case when v_policy is null then '{}'::jsonb else jsonb_build_object('sharedRejectionPolicy',v_policy) end;
end $fn$;

revoke all on function public.platform_shared_frontdesk_public(),
 public.platform_shared_frontdesk_apply(text,text,text,timestamptz,text),
 public.platform_root_shared_frontdesk(text,text,jsonb),
 public.platform_shared_frontdesk_merchant_consent(text,uuid,timestamptz,text,boolean),
 public.platform_shared_frontdesk_stores(text,text,text,timestamptz),
 public.platform_shared_frontdesk_resolve(text,text,text,timestamptz,uuid,text),
 platform_private.require_shared_frontdesk_staff(text,text,text,timestamptz),
 platform_private.require_shared_frontdesk_store(text,text,text,timestamptz,uuid,text)
 from public,anon,authenticated,service_role;
grant execute on function public.platform_shared_frontdesk_public(),
 public.platform_shared_frontdesk_apply(text,text,text,timestamptz,text),
 public.platform_root_shared_frontdesk(text,text,jsonb),
 public.platform_shared_frontdesk_merchant_consent(text,uuid,timestamptz,text,boolean),
 public.platform_shared_frontdesk_stores(text,text,text,timestamptz),
 public.platform_shared_frontdesk_resolve(text,text,text,timestamptz,uuid,text) to service_role;
notify pgrst,'reload schema';

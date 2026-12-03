-- Merchant backend access is distinct from ownership and notification-only access.
begin;
alter table platform_private.tenants add column backend_admin_version integer not null default 1 check (backend_admin_version=1),
 add column backend_admin_started_at timestamptz;
create table platform_private.backend_admin_grants (
 id uuid primary key default gen_random_uuid(),
 tenant_id uuid not null references platform_private.tenants(id),
 login_channel_id text not null check(login_channel_id ~ '^[0-9]{5,30}$'),
 line_user_id text not null check(line_user_id ~ '^U[0-9a-f]{32}$'),
 display_name text not null check(char_length(display_name) between 1 and 100),
 status text not null default 'pending' check(status in ('pending','approved','rejected','suspended')),
 permissions jsonb not null default '{}' check(jsonb_typeof(permissions)='object'),
 version integer not null default 1 check(version>0),
 origin text not null default 'application' check(origin in ('application','legacy_owner')),
 requested_at timestamptz not null default clock_timestamp(), reviewed_at timestamptz,
 reviewed_by text, review_reason text, revoked_before timestamptz,
 unique(tenant_id,login_channel_id,line_user_id)
);
alter table platform_private.backend_admin_grants enable row level security;
revoke all on platform_private.backend_admin_grants from public,anon,authenticated;
grant select,insert,update on platform_private.backend_admin_grants to service_role;

create function platform_private.backend_channel(t platform_private.tenants)
returns text language sql immutable security invoker set search_path='' as $$
 select case when (t.line_config->>'adminChannelId') ~ '^[0-9]{5,30}$' and
 (t.line_config->>'adminLiffId') ~ ('^'||(t.line_config->>'adminChannelId')||'-[A-Za-z0-9_-]+$')
 then t.line_config->>'adminChannelId' end
$$;
create function platform_private.backend_permissions(t platform_private.tenants)
returns jsonb language sql immutable security invoker set search_path='' as $$
 select jsonb_build_object('line_settings',true,'notifications',true) ||
 coalesce(jsonb_object_agg(key,value),'{}') from jsonb_each(t.features)
 where key in ('membership','points','events','calendar','integrations','booking','frontdesk','testing','usage')
$$;
create function platform_private.backend_grant_json(g platform_private.backend_admin_grants)
returns jsonb language sql immutable security invoker set search_path='' as $$
 select jsonb_build_object('id',g.id,'tenantId',g.tenant_id,'loginChannelId',g.login_channel_id,
  'lineUserId',g.line_user_id,'displayName',g.display_name,'status',g.status,'permissions',g.permissions,
  'version',g.version,'requestedAt',g.requested_at,'reviewedAt',g.reviewed_at,'reviewReason',g.review_reason)
$$;
-- The owner qualification is the business sponsor. Its revocation must also stop delegation.
create function platform_private.backend_tenant(p_id uuid,p_issued_at timestamptz,p_write boolean)
returns platform_private.tenants language plpgsql security invoker set search_path='' as $$
declare t platform_private.tenants; q platform_private.admin_qualifications;
begin
 if p_write then select * into t from platform_private.tenants where id=p_id for update;
 elsif current_setting('transaction_read_only')='off' then select * into t from platform_private.tenants where id=p_id for share;
 else select * into t from platform_private.tenants where id=p_id; end if;
 if t.id is null or t.status<>'active' or t.runtime_schema !~ '^business_[a-f0-9]{32}$' or t.isolation_verified_at is null
  or t.isolation_version is distinct from 'business-v1-20261019' then raise exception 'BUSINESS_FORBIDDEN';end if;
 if t.expires_at<=clock_timestamp() then raise exception 'TENANT_EXPIRED';end if;
 if current_setting('transaction_read_only')='on' then
  select * into q from platform_private.admin_qualifications where applicant_line_user_id=t.owner_line_user_id;
 else select * into q from platform_private.admin_qualifications where applicant_line_user_id=t.owner_line_user_id for share;
 end if;
 if q.status is distinct from 'approved' or not exists(select 1 from platform_private.applications a
  where a.tenant_id=t.id and a.qualification_id=q.id and a.applicant_line_user_id=t.owner_line_user_id and a.status='approved')
  then raise exception 'PLATFORM_QUALIFICATION_REQUIRED';end if;
 if p_issued_at is null or not isfinite(p_issued_at) or p_issued_at>clock_timestamp()+interval '60 seconds'
  or p_issued_at<=greatest(t.access_revoked_before,q.access_revoked_before) then raise exception 'TENANT_REAUTH_REQUIRED';end if;
 return t;
end $$;
create function public.platform_backend_admin_authorize(p_actor text,p_tenant_id uuid,p_channel text,p_issued_at timestamptz,p_required text[])
returns jsonb language plpgsql security invoker set search_path='' as $$
declare t platform_private.tenants; g platform_private.backend_admin_grants; effective jsonb;
begin
 t:=platform_private.backend_tenant(p_tenant_id,p_issued_at,false);
 if p_channel is null or p_channel is distinct from platform_private.backend_channel(t) then raise exception 'BUSINESS_FORBIDDEN';end if;
 select * into g from platform_private.backend_admin_grants
 where tenant_id=t.id and login_channel_id=p_channel and line_user_id=p_actor;
 if g.status is distinct from 'approved' then raise exception 'BUSINESS_FORBIDDEN';end if;
 if p_issued_at<=g.revoked_before then raise exception 'TENANT_REAUTH_REQUIRED';end if;
 select coalesce(jsonb_object_agg(key,true),'{}') into effective from jsonb_each(platform_private.backend_permissions(t))
 where value='true' and g.permissions->key='true';
 if p_required is null or exists(select 1 from unnest(p_required) k where (effective->k) is distinct from 'true'::jsonb)
 then raise exception 'PLATFORM_FEATURE_DISABLED';end if;
 return effective;
end $$;
create function public.platform_backend_admin_request(p_actor text,p_tenant_id uuid,p_channel text,p_issued_at timestamptz,p_display_name text,p_resubmit boolean)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare t platform_private.tenants; g platform_private.backend_admin_grants;
begin
 t:=platform_private.backend_tenant(p_tenant_id,p_issued_at,true);
 if p_channel is null or p_channel is distinct from platform_private.backend_channel(t) then raise exception 'BUSINESS_FORBIDDEN';end if;
 if p_actor is null or p_actor !~ '^U[0-9a-f]{32}$' or p_display_name is null or char_length(btrim(p_display_name)) not between 1 and 100
  or p_resubmit is null then raise exception 'PLATFORM_INVALID_INPUT';end if;
 select * into g from platform_private.backend_admin_grants where tenant_id=t.id and login_channel_id=p_channel and line_user_id=p_actor;
 if g.id is null then
  insert into platform_private.backend_admin_grants(tenant_id,login_channel_id,line_user_id,display_name)
   values(t.id,p_channel,p_actor,btrim(p_display_name)) returning * into g;
 elsif g.status='rejected' and p_resubmit then
  update platform_private.backend_admin_grants set status='pending',version=version+1,display_name=btrim(p_display_name),
   requested_at=clock_timestamp(),reviewed_at=null,reviewed_by=null,review_reason=null where id=g.id returning * into g;
 else return platform_private.backend_grant_json(g);
 end if;
 insert into platform_private.audit_events(actor,tenant_id,action,detail)
 values(p_actor,t.id,'BACKEND_ADMIN_REQUEST',jsonb_build_object('grantId',g.id,'version',g.version));
 return platform_private.backend_grant_json(g);
end $$;
create function public.platform_backend_admin_list(p_actor text)
returns jsonb language plpgsql security invoker set search_path='' as $$
begin
 if not public.platform_is_root_super_admin(p_actor) then raise exception 'PLATFORM_ROOT_REQUIRED';end if;
 return (select coalesce(jsonb_agg(platform_private.backend_grant_json(g)||jsonb_build_object('business',t.slug,'businessName',t.name,
 'availableFeatures',platform_private.backend_permissions(t),'currentChannel',platform_private.backend_channel(t))
 order by g.requested_at desc,g.id),'[]') from platform_private.backend_admin_grants g join platform_private.tenants t on t.id=g.tenant_id);
end $$;
create function public.platform_backend_admin_review(p_actor text,p_grant_id uuid,p_expected_version integer,p_decision text,
 p_permissions jsonb,p_reason text,p_request_id uuid)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare t platform_private.tenants; g platform_private.backend_admin_grants; prior platform_private.requests;
 h text; effective jsonb; result jsonb; target uuid; previous_status text;
begin
 perform pg_advisory_xact_lock_shared(hashtextextended('platform:reviewer:'||p_actor,0));
 if not public.platform_is_root_super_admin(p_actor) then raise exception 'PLATFORM_ROOT_REQUIRED';end if;
 if p_request_id is null or p_grant_id is null or p_expected_version is null or p_expected_version<1
  or p_decision is null or p_decision not in ('approved','rejected','suspended')
  or jsonb_typeof(p_permissions) is distinct from 'object' or p_reason is null or char_length(btrim(p_reason))>500
  or (p_decision in ('suspended','rejected') and (p_permissions<>'{}' or btrim(p_reason)=''))
  or exists(select 1 from jsonb_each(p_permissions) where key not in ('membership','points','events','calendar',
    'integrations','booking','frontdesk','testing','usage','line_settings','notifications') or jsonb_typeof(value)<>'boolean')
  then raise exception 'PLATFORM_INVALID_INPUT';end if;
 h:=encode(sha256(convert_to(jsonb_build_array(p_grant_id,p_expected_version,p_decision,p_permissions,btrim(p_reason))::text,'UTF8')),'hex');
 perform pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));
 select tenant_id into target from platform_private.backend_admin_grants where id=p_grant_id;
 if target is null then raise exception 'PLATFORM_INVALID_INPUT';end if;
 select * into t from platform_private.tenants where id=target for update;
 select * into g from platform_private.backend_admin_grants where id=p_grant_id;
 select * into prior from platform_private.requests where request_id=p_request_id;
 if found then
  if prior.actor<>p_actor or prior.operation<>'backend_admin_review' or prior.payload_hash<>h then raise exception 'PLATFORM_REQUEST_CONFLICT';end if;
  if (prior.result->>'version')::integer<>g.version then raise exception 'PLATFORM_CONFLICT';end if;
  return platform_private.backend_grant_json(g);
 end if;
 if g.version<>p_expected_version then raise exception 'PLATFORM_CONFLICT';end if;
 if (p_decision='approved' and g.status not in ('pending','approved','suspended'))
  or (p_decision='rejected' and g.status<>'pending') or (p_decision='suspended' and g.status<>'approved')
  then raise exception 'PLATFORM_QUALIFICATION_TRANSITION';end if;
 select coalesce(jsonb_object_agg(key,true),'{}') into effective from jsonb_each(p_permissions) where value='true';
 if p_decision='approved' then
  perform platform_private.backend_tenant(t.id,clock_timestamp(),false);
  if g.login_channel_id is distinct from platform_private.backend_channel(t) then raise exception 'BUSINESS_FORBIDDEN';end if;
  if effective='{}' then raise exception 'PLATFORM_INVALID_INPUT';end if;
  if exists(select 1 from jsonb_object_keys(effective) k where platform_private.backend_permissions(t)->k is distinct from 'true'::jsonb)
  then raise exception 'PLATFORM_FEATURE_DISABLED';end if;
 end if;
 previous_status:=g.status;
 update platform_private.backend_admin_grants set status=p_decision,permissions=effective,version=version+1,
  reviewed_by=p_actor,reviewed_at=clock_timestamp(),review_reason=nullif(btrim(p_reason),''),
  revoked_before=case when status='approved' and (p_decision<>'approved' or not (effective @> permissions))
    then clock_timestamp() else revoked_before end where id=p_grant_id returning * into g;
 if p_decision='approved' then
  update platform_private.tenants set backend_admin_started_at=clock_timestamp() where id=t.id and backend_admin_started_at is null;
 end if;
 if g.login_channel_id=platform_private.backend_channel(t) then
  if p_decision='approved' then
   execute format('insert into %I.admins(line_user_id,display_name,status,role) values($1,$2,''active'',''admin'')
    on conflict(line_user_id) do update set display_name=excluded.display_name,status=''active'',role=''admin'',updated_at=clock_timestamp()',t.runtime_schema)
    using g.line_user_id,g.display_name;
  elsif previous_status='approved' then
   execute format('update %I.admins set status=''disabled'',updated_at=clock_timestamp() where line_user_id=$1',t.runtime_schema) using g.line_user_id;
  end if;
 end if;
 result:=platform_private.backend_grant_json(g);
 insert into platform_private.audit_events(actor,tenant_id,action,detail) values(p_actor,t.id,'BACKEND_ADMIN_REVIEW',
  jsonb_build_object('before',previous_status,'after',result,'requestId',p_request_id));
 insert into platform_private.requests(request_id,actor,operation,payload_hash,result) values(p_request_id,p_actor,'backend_admin_review',h,result);
 return result;
end $$;
-- One-time snapshot only. Future business provisioning never calls this block.
do $$ declare t platform_private.tenants; name text; begin
 for t in select x.* from platform_private.tenants x join platform_private.applications a
  on a.tenant_id=x.id and a.applicant_line_user_id=x.owner_line_user_id and a.status='approved'
  join platform_private.admin_qualifications q on q.id=a.qualification_id and q.status='approved'
  where x.status='active' and (x.expires_at is null or x.expires_at>clock_timestamp()) and x.isolation_verified_at is not null
  and x.isolation_version='business-v1-20261019' and x.runtime_schema ~ '^business_[a-f0-9]{32}$'
  and platform_private.backend_channel(x) is not null loop
  execute format('select display_name from %I.admins where line_user_id=$1 and status=''active'' and role=''admin''',t.runtime_schema) into name using t.owner_line_user_id;
  if name is not null then
   insert into platform_private.backend_admin_grants(tenant_id,login_channel_id,line_user_id,display_name,status,permissions,origin,reviewed_at)
   values(t.id,platform_private.backend_channel(t),t.owner_line_user_id,left(coalesce(nullif(btrim(name),''),t.name),100),'approved',
   platform_private.backend_permissions(t),'legacy_owner',clock_timestamp());
   update platform_private.tenants set backend_admin_started_at=clock_timestamp() where id=t.id;
  end if;
 end loop;
end $$;
do $$ declare f regprocedure; begin
 for f in select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid=p.pronamespace
  where (n.nspname='public' and p.proname like 'platform_backend_admin_%') or
        (n.nspname='platform_private' and p.proname in ('backend_channel','backend_permissions','backend_grant_json','backend_tenant')) loop
  execute format('revoke all on function %s from public,anon,authenticated',f);
  execute format('grant execute on function %s to service_role',f);
 end loop;
end $$;
notify pgrst,'reload schema';
commit;

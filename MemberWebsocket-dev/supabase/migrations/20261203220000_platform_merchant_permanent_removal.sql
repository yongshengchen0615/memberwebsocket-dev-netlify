
-- Only operation metadata survives deletion. No names, contact data, files or credentials.
create table platform_private.merchant_removals (
 tenant_id uuid primary key, request_id uuid not null unique, actor text not null,
 expected_version integer not null, confirmation_hash bytea not null,
 completed_at timestamptz
);
create table platform_private.operator_removal_fences (
 tenant_id uuid not null references platform_private.tenants(id) on delete cascade,
 identity_hash bytea not null, version integer not null, revoked_at timestamptz not null,
 primary key(tenant_id,identity_hash)
);
alter table platform_private.merchant_removals enable row level security;
alter table platform_private.operator_removal_fences enable row level security;
revoke all on platform_private.merchant_removals,platform_private.operator_removal_fences
 from public,anon,authenticated,service_role;

create function platform_private.block_merchant_removal_resume() returns trigger
language plpgsql security definer set search_path='' as $fn$
begin
 if exists(select 1 from platform_private.merchant_removals where tenant_id=old.id and completed_at is null)
 then raise exception 'PLATFORM_REMOVAL_IN_PROGRESS'; end if;
 return new;
end $fn$;
revoke all on function platform_private.block_merchant_removal_resume() from public,anon,authenticated,service_role;
create trigger block_merchant_removal_resume before update on platform_private.tenants
 for each row execute function platform_private.block_merchant_removal_resume();

-- Lock the tenant for the duration of each Storage object create. This orders in-flight
-- signed uploads before suspension; they cannot appear just after the final manifest.
create function platform_private.merchant_removal_storage_fence() returns trigger
language plpgsql security definer set search_path='' as $fn$
declare v_prefix text; v_id uuid;
begin
 if new.bucket_id not in ('booking-receipts','e2e-failure-artifacts') then return new; end if;
 v_prefix:=split_part(new.name,'/',1);
 if v_prefix !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
 then return new; end if;
 v_id:=v_prefix::uuid;
 perform 1 from platform_private.tenants where id=v_id for key share;
 if exists (select 1 from platform_private.merchant_removals where tenant_id=v_id)
 then raise exception 'TENANT_NOT_ACTIVE'; end if;
 return new;
end $fn$;
revoke all on function platform_private.merchant_removal_storage_fence() from public,anon,authenticated,service_role;
create trigger merchant_removal_storage_fence before insert or update of bucket_id,name on storage.objects
 for each row execute function platform_private.merchant_removal_storage_fence();

-- Both provisioning and removal change the same PostgREST role setting. Serialize
-- both read/modify/write operations at the actual base provisioning function.
do $patch$
declare base_function regprocedure; stem text; before_statement constant text := 'select split_part(v,''='',2) into exposed';
begin
 select p.oid::regprocedure into strict base_function
 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
 where n.nspname='public' and p.proname like 'platform_provision_business%'
 and strpos(p.prosrc,before_statement)>0;
 stem:=pg_get_functiondef(base_function);
 execute replace(stem,before_statement,
  'perform pg_advisory_xact_lock(hashtextextended(''platform:postgrest-schema-registry'',0)); '||before_statement);
end $patch$;

-- Fail closed for catalog dependencies outside the immutable workspace, including
-- external views, constraints and triggers. Internal TOAST rows are not user objects.
create function platform_private.assert_isolated_merchant_removal(p_name text) returns void
language plpgsql set search_path='' as $fn$
begin
 if exists (
  with recursive owned(classid,objid,deptype) as (
   select 'pg_namespace'::regclass::oid,n.oid,'n'::"char" from pg_namespace n where n.nspname=p_name
   union
   select d.classid,d.objid,d.deptype from owned o join pg_depend d
    on d.refclassid=o.classid and d.refobjid=o.objid
    where d.classid<>'pg_namespace'::regclass
  )
  select 1 from owned o
  left join pg_rewrite rw on o.classid='pg_rewrite'::regclass and rw.oid=o.objid
  left join pg_trigger tr on o.classid='pg_trigger'::regclass and tr.oid=o.objid
  left join pg_attrdef ad on o.classid='pg_attrdef'::regclass and ad.oid=o.objid
  left join pg_policy pol on o.classid='pg_policy'::regclass and pol.oid=o.objid
  left join pg_class related on related.oid=coalesce(rw.ev_class,tr.tgrelid,ad.adrelid,pol.polrelid)
  left join pg_namespace owner_ns on owner_ns.oid=related.relnamespace
  cross join lateral pg_identify_object(o.classid,o.objid,0) obj
  where o.classid<>'pg_namespace'::regclass
    and coalesce(owner_ns.nspname,obj.schema,'')<>p_name
    and not (coalesce(owner_ns.nspname,obj.schema,'')='pg_toast' and o.deptype in ('i','a'))
 ) then raise exception 'PLATFORM_REMOVAL_SCOPE_INVALID'; end if;
end $fn$;
revoke all on function platform_private.assert_isolated_merchant_removal(text) from public,anon,authenticated,service_role;

create function public.platform_root_merchant_removal_start(
 p_actor text,p_tenant_id uuid,p_expected_version integer,p_confirmation_slug text,p_request_id uuid
) returns jsonb language plpgsql security definer set search_path='' as $fn$
declare t platform_private.tenants;j platform_private.merchant_removals;
 v_hash bytea:=sha256(convert_to(p_confirmation_slug,'UTF8')); files jsonb;
begin
 if public.platform_is_super_admin(p_actor) is distinct from true then raise exception 'PLATFORM_ADMIN_REQUIRED'; end if;
 if p_request_id is null or p_tenant_id is null or p_expected_version is null or p_expected_version<1
  or p_confirmation_slug is null or p_confirmation_slug !~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*$'
  or char_length(p_confirmation_slug) not between 3 and 40 then raise exception 'PLATFORM_INVALID_INPUT'; end if;
 perform pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));
 select * into j from platform_private.merchant_removals where request_id=p_request_id;
 if found then
  if j.tenant_id<>p_tenant_id or j.confirmation_hash<>v_hash or j.expected_version<>p_expected_version
   or j.actor<>p_actor then raise exception 'PLATFORM_REQUEST_CONFLICT'; end if;
  if j.completed_at is not null then return jsonb_build_object('status','removed'); end if;
 end if;
 select * into t from platform_private.tenants where id=p_tenant_id for update;
 if not found then raise exception 'PLATFORM_TENANT_NOT_FOUND';end if;
 if t.slug<>p_confirmation_slug then raise exception 'PLATFORM_REMOVAL_CONFIRMATION';end if;
 if t.runtime_schema is not null and t.runtime_schema<>'business_'||replace(t.id::text,'-','')
 then raise exception 'PLATFORM_REMOVAL_SCOPE_INVALID';end if;
 select * into j from platform_private.merchant_removals where tenant_id=t.id;
 if not found then
  if t.version<>p_expected_version then raise exception 'PLATFORM_CONFLICT';end if;
  if t.runtime_schema is not null then perform platform_private.assert_isolated_merchant_removal(t.runtime_schema);end if;
  update platform_private.tenants set status='suspended',version=version+1,access_revoked_before=clock_timestamp(),
   updated_at=clock_timestamp(),updated_by=p_actor where id=t.id;
  insert into platform_private.merchant_removals(tenant_id,request_id,actor,expected_version,confirmation_hash)
   values(t.id,p_request_id,p_actor,p_expected_version,v_hash) returning * into j;
 elsif (p_request_id<>j.request_id and p_expected_version<>t.version) or t.status<>'suspended' then
  raise exception 'PLATFORM_CONFLICT';
 end if;
 select coalesce(jsonb_agg(jsonb_build_object('bucket',bucket_id,'path',name)),'[]'::jsonb) into files
 from (select bucket_id,name from storage.objects where starts_with(name,t.id::text||'/')
       order by bucket_id,name limit 100) batch;
 return jsonb_build_object('status','removing','requestId',j.request_id,'files',files);
end $fn$;

create function public.platform_root_merchant_removal_finish(p_actor text,p_tenant_id uuid,p_request_id uuid)
returns jsonb language plpgsql security definer set search_path='' as $fn$
declare t platform_private.tenants;j platform_private.merchant_removals; v_schemas text; v_remaining text;
 v_application_ids text[];
begin
 if public.platform_is_super_admin(p_actor) is distinct from true then raise exception 'PLATFORM_ADMIN_REQUIRED';end if;
 select * into t from platform_private.tenants where id=p_tenant_id for update;
 select * into j from platform_private.merchant_removals where tenant_id=p_tenant_id and request_id=p_request_id for update;
 if not found then raise exception 'PLATFORM_TENANT_NOT_FOUND';end if;
 if j.completed_at is not null then return jsonb_build_object('status','removed');end if;
 if t.id is null or t.status<>'suspended'
  or (t.runtime_schema is not null and t.runtime_schema<>'business_'||replace(t.id::text,'-',''))
 then raise exception 'PLATFORM_REMOVAL_SCOPE_INVALID';end if;
 if exists(select 1 from storage.objects where starts_with(name,t.id::text||'/'))
 then return jsonb_build_object('status','removing');end if;
 if t.runtime_schema is not null then
  perform pg_advisory_xact_lock(hashtextextended('platform:postgrest-schema-registry',0));
  perform platform_private.assert_isolated_merchant_removal(t.runtime_schema);
  execute format('drop schema if exists %I cascade',t.runtime_schema);
  select substring(value from length('pgrst.db_schemas=')+1) into v_schemas
   from pg_roles r cross join lateral unnest(r.rolconfig) as v(value)
   where r.rolname='authenticator' and starts_with(value,'pgrst.db_schemas=');
  if v_schemas is not null then
   select string_agg(btrim(name),',' order by ord) into v_remaining
    from unnest(string_to_array(v_schemas,',')) with ordinality as v(name,ord)
    where btrim(name)<>t.runtime_schema;
   if nullif(v_remaining,'') is null then raise exception 'PLATFORM_REMOVAL_SCOPE_INVALID';end if;
   if v_remaining<>v_schemas then execute format('alter role authenticator set pgrst.db_schemas=%L',v_remaining);end if;
  end if;
  perform pg_notify('pgrst','reload config');
  perform pg_notify('pgrst','reload schema');
 end if;
 select coalesce(array_agg(id::text),'{}'::text[]) into v_application_ids
  from platform_private.applications where tenant_id=t.id;
 delete from platform_private.requests r where
  r.result->>'id'=t.id::text or r.result->>'tenantId'=t.id::text or r.result->>'tenant_id'=t.id::text
  or r.result#>>'{tenant,id}'=t.id::text or r.result#>>'{application,id}'=any(v_application_ids)
  or r.result->>'id'=any(v_application_ids)
  or (r.operation='access' and starts_with(r.payload_hash,t.id::text||':'))
  or (r.operation like 'frontdesk:%' and t.id::text=any(string_to_array(r.operation,':')))
  or r.operation in ('admin:booking:walkin:'||t.id::text,'admin:booking:vacation:'||t.id::text,
                       'notification_recipient_self_test:'||t.id::text);
 delete from platform_private.applications where tenant_id=t.id;
 delete from platform_private.audit_events where tenant_id=t.id
  or (tenant_id is null and detail->>'applicationId'=any(v_application_ids));
 delete from platform_private.frontdesk_staff where tenant_id=t.id;
 delete from platform_private.module_notification_routes where tenant_id=t.id;
 delete from platform_private.module_secrets where tenant_id=t.id;
 delete from platform_private.tenant_secrets where tenant_id=t.id;
 delete from platform_private.tenants where id=t.id;
 update platform_private.merchant_removals set completed_at=clock_timestamp() where tenant_id=t.id;
 return jsonb_build_object('status','removed');
end $fn$;

-- A non-identifying scoped fingerprint prevents stale optimistic-lock versions
-- and pre-removal sessions from coming back after a new application is approved.
create function platform_private.restore_operator_removal_fence() returns trigger
language plpgsql security definer set search_path='' as $fn$
declare prior platform_private.operator_removal_fences;
begin
 perform 1 from platform_private.tenants where id=new.tenant_id for key share;
 select * into prior from platform_private.operator_removal_fences
  where tenant_id=new.tenant_id
   and identity_hash=sha256(convert_to(new.tenant_id::text||':'||new.login_line_user_id,'UTF8'));
 if found then
  new.version:=greatest(new.version,prior.version+1);
  new.revoked_before:=greatest(new.revoked_before,prior.revoked_at);
 end if;
 return new;
end $fn$;
revoke all on function platform_private.restore_operator_removal_fence() from public,anon,authenticated,service_role;
create trigger restore_operator_removal_fence before insert on platform_private.merchant_admin_grants
 for each row execute function platform_private.restore_operator_removal_fence();

create function public.platform_root_purge_merchant_operator(
 p_actor text,p_tenant_id uuid,p_target text,p_expected_version integer,p_request_id uuid
) returns jsonb language plpgsql security definer set search_path='' as $fn$
declare t platform_private.tenants; g platform_private.merchant_admin_grants;r platform_private.requests;
 key bytea:=sha256(convert_to(p_tenant_id::text||':'||p_target,'UTF8'));
 h text:=encode(sha256(convert_to(p_tenant_id::text||':'||p_target||':'||p_expected_version::text,'UTF8')),'hex');
begin
 if public.platform_is_super_admin(p_actor) is distinct from true then raise exception 'PLATFORM_ADMIN_REQUIRED';end if;
 if p_request_id is null or p_tenant_id is null or p_target is null or p_target !~ '^U[0-9a-f]{32}$'
  or p_expected_version is null or p_expected_version<1 then raise exception 'PLATFORM_INVALID_INPUT';end if;
 if p_actor=p_target then raise exception 'PLATFORM_SELF_OR_ROOT_REVIEW_FORBIDDEN';end if;
 perform pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));
 select * into r from platform_private.requests where request_id=p_request_id;
 if found then
  if r.actor<>p_actor or r.operation<>'operator_purge' or r.payload_hash<>h
  then raise exception 'PLATFORM_REQUEST_CONFLICT';end if;
  return r.result;
 end if;
 select * into t from platform_private.tenants where id=p_tenant_id for update;
 if not found then raise exception 'PLATFORM_TENANT_NOT_FOUND';end if;
 if t.owner_line_user_id=p_target then raise exception 'PLATFORM_SELF_OR_ROOT_REVIEW_FORBIDDEN';end if;
 if t.runtime_schema is distinct from 'business_'||replace(t.id::text,'-','')
 then raise exception 'PLATFORM_REMOVAL_SCOPE_INVALID';end if;
 select * into g from platform_private.merchant_admin_grants where tenant_id=t.id and login_line_user_id=p_target for update;
 if not found then raise exception 'PLATFORM_APPLICATION_NOT_FOUND';end if;
 if g.version<>p_expected_version then raise exception 'PLATFORM_CONFLICT';end if;
 insert into platform_private.operator_removal_fences(tenant_id,identity_hash,version,revoked_at)
  values(t.id,key,g.version,clock_timestamp())
  on conflict(tenant_id,identity_hash) do update set version=excluded.version,revoked_at=excluded.revoked_at;
 delete from platform_private.merchant_notification_challenges where tenant_id=t.id and login_line_user_id=p_target;
 delete from platform_private.merchant_notification_recipients where tenant_id=t.id and login_line_user_id=p_target;
 delete from platform_private.merchant_admin_grants where tenant_id=t.id and login_line_user_id=p_target;
 execute format('delete from %I.admins where line_user_id=$1',t.runtime_schema) using p_target;
 delete from platform_private.audit_events where tenant_id=t.id
  and ((action in ('MERCHANT_OPERATOR_REVIEWED','MERCHANT_OPERATOR_REMOVED') and detail->>'target'=p_target)
       or (action='NOTIFICATION_RECIPIENT_SELF_TEST' and actor=p_target));
 delete from platform_private.requests where actor=p_target and operation='notification_recipient_self_test:'||t.id::text;
 insert into platform_private.requests(request_id,actor,operation,payload_hash,result)
  values(p_request_id,p_actor,'operator_purge',h,jsonb_build_object('status','removed','tenantId',t.id));
 return jsonb_build_object('status','removed','tenantId',t.id);
end $fn$;

revoke all on function public.platform_root_merchant_removal_start(text,uuid,integer,text,uuid),
 public.platform_root_merchant_removal_finish(text,uuid,uuid),
 public.platform_root_purge_merchant_operator(text,uuid,text,integer,uuid) from public,anon,authenticated,service_role;
grant execute on function public.platform_root_merchant_removal_start(text,uuid,integer,text,uuid),
 public.platform_root_merchant_removal_finish(text,uuid,uuid),
 public.platform_root_purge_merchant_operator(text,uuid,text,integer,uuid) to service_role;
notify pgrst,'reload schema';

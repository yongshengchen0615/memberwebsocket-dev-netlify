-- Independent, per-tenant, per-administrator access to configuration only.
-- Existing owners retain settings access by default; approved operators do not.
create table platform_private.merchant_setting_grants (
 tenant_id uuid not null references platform_private.tenants(id) on delete cascade,
 admin_line_user_id text not null check(admin_line_user_id ~ '^U[0-9a-f]{32}$'),
 member_line boolean not null,
 client_title boolean not null,
 version integer not null check(version>0),
 primary key(tenant_id,admin_line_user_id)
);
alter table platform_private.merchant_setting_grants enable row level security;
revoke all on platform_private.merchant_setting_grants from public,anon,authenticated;
grant select,insert,update,delete on platform_private.merchant_setting_grants to service_role;

create function platform_private.clear_removed_merchant_setting_grants() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
 if tg_op='DELETE' then
  delete from platform_private.merchant_setting_grants where tenant_id=old.tenant_id and admin_line_user_id=old.login_line_user_id;
 elsif old.role='operator_admin' and old.state='active' and (new.state<>'active' or new.role<>'operator_admin') then
  delete from platform_private.merchant_setting_grants where tenant_id=old.tenant_id and admin_line_user_id=old.login_line_user_id;
 end if;
 return null;
end $$;
create trigger merchant_setting_grants_revoke after update of role,state or delete on platform_private.merchant_admin_grants
for each row execute function platform_private.clear_removed_merchant_setting_grants();

create function platform_private.merchant_setting_acl(p_tenant_id uuid,p_actor text,p_owner boolean)
returns jsonb language sql stable security invoker set search_path='' as $$
 select jsonb_build_object('memberLineSettings',coalesce(g.member_line,p_owner),
  'clientPageTitle',coalesce(g.client_title,p_owner),'version',coalesce(g.version,0))
 from (select 1) v left join platform_private.merchant_setting_grants g
 on g.tenant_id=p_tenant_id and g.admin_line_user_id=p_actor
$$;

create function platform_private.require_merchant_setting_access(p_actor text,p_tenant_id uuid,p_issued_at timestamptz,p_setting text)
returns platform_private.tenants language plpgsql security invoker set search_path='' as $$
declare t platform_private.tenants; is_owner boolean;
begin
 -- Shared with the root grant writer and operator suspension: do not permit
 -- an authorization check to race an already committed revocation.
 select * into t from platform_private.tenants where id=p_tenant_id for update;
 if not found then raise exception 'BUSINESS_FORBIDDEN';end if;
 is_owner:=t.owner_line_user_id=p_actor;
 if is_owner then
  t:=platform_private.require_merchant_access(p_actor,p_tenant_id,p_issued_at);
 elsif public.platform_operator_authorization(p_actor,p_tenant_id,p_issued_at) is null then
  raise exception 'BUSINESS_FORBIDDEN';
 end if;
 if p_setting is not null and not coalesce((platform_private.merchant_setting_acl(t.id,p_actor,is_owner)->>p_setting)::boolean,false)
 then raise exception 'MERCHANT_SETTING_FORBIDDEN';end if;
 return t;
end $$;

create function public.platform_merchant_setting_context(p_actor text,p_tenant_id uuid,p_issued_at timestamptz)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare t platform_private.tenants; acl jsonb;
begin
 t:=platform_private.require_merchant_setting_access(p_actor,p_tenant_id,p_issued_at,null);
 acl:=platform_private.merchant_setting_acl(t.id,p_actor,t.owner_line_user_id=p_actor);
 return jsonb_build_object('tenant',to_jsonb(t),'permissions',acl-'version','owner',t.owner_line_user_id=p_actor);
end $$;

create function public.platform_root_get_merchant_settings(p_actor text,p_tenant_id uuid)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare t platform_private.tenants;
begin
 if not public.platform_is_super_admin(p_actor) then raise exception 'PLATFORM_ADMIN_REQUIRED';end if;
 select * into t from platform_private.tenants where id=p_tenant_id and status='active'
  and (expires_at is null or expires_at>clock_timestamp());
 if not found then raise exception 'BUSINESS_FORBIDDEN';end if;
 return (select coalesce(jsonb_agg(jsonb_build_object('lineUserId',g.actor,'displayName',g.label,'owner',g.owner,
  'accessVersion',g.access_version,'grants',platform_private.merchant_setting_acl(t.id,g.actor,g.owner))
  order by g.owner desc,g.label,g.actor),'[]'::jsonb)
  from (select t.owner_line_user_id actor,'原申請商家管理員' label,true owner,0 access_version
   union all select login_line_user_id,display_name,false,version from platform_private.merchant_admin_grants
    where tenant_id=t.id and login_line_user_id<>t.owner_line_user_id and role='operator_admin' and state='active') g);
end $$;

create function public.platform_root_set_merchant_settings(p_actor text,p_tenant_id uuid,p_target text,p_expected_version integer,
 p_member_line boolean,p_client_title boolean,p_access_version integer default null)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare t platform_private.tenants;current_version integer;actual_access_version integer;
begin
 if not public.platform_is_super_admin(p_actor) then raise exception 'PLATFORM_ADMIN_REQUIRED';end if;
 if p_target is null or p_target !~ '^U[0-9a-f]{32}$' or p_expected_version is null or p_expected_version<0
  or p_member_line is null or p_client_title is null then raise exception 'PLATFORM_INVALID_INPUT';end if;
 select * into t from platform_private.tenants where id=p_tenant_id and status='active'
  and (expires_at is null or expires_at>clock_timestamp()) for update;
 if not found or not exists(select 1 from platform_private.applications a
  join platform_private.admin_qualifications q on q.id=a.qualification_id
  where a.tenant_id=t.id and a.applicant_line_user_id=t.owner_line_user_id and a.status='approved' and q.status='approved')
  then raise exception 'BUSINESS_FORBIDDEN';end if;
 if p_target<>t.owner_line_user_id then
  select version into actual_access_version from platform_private.merchant_admin_grants
   where tenant_id=t.id and login_line_user_id=p_target and role='operator_admin' and state='active';
  if not found then raise exception 'BUSINESS_FORBIDDEN';end if;
  if p_access_version is distinct from actual_access_version then raise exception 'PLATFORM_CONFLICT';end if;
 elsif p_access_version is distinct from 0 then raise exception 'PLATFORM_CONFLICT';end if;
 select version into current_version from platform_private.merchant_setting_grants where tenant_id=t.id and admin_line_user_id=p_target;
 if coalesce(current_version,0)<>p_expected_version then raise exception 'PLATFORM_CONFLICT';end if;
 insert into platform_private.merchant_setting_grants(tenant_id,admin_line_user_id,member_line,client_title,version)
 values(t.id,p_target,p_member_line,p_client_title,p_expected_version+1)
 on conflict(tenant_id,admin_line_user_id) do update
 set member_line=excluded.member_line,client_title=excluded.client_title,version=excluded.version;
 insert into platform_private.audit_events(actor,tenant_id,action,detail)
 values(p_actor,t.id,'MERCHANT_SETTING_GRANTS_UPDATED',jsonb_build_object('target',p_target,'memberLineSettings',p_member_line,'clientPageTitle',p_client_title,'version',p_expected_version+1));
 return platform_private.merchant_setting_acl(t.id,p_target,p_target=t.owner_line_user_id);
end $$;

revoke all on function platform_private.clear_removed_merchant_setting_grants(),platform_private.merchant_setting_acl(uuid,text,boolean),
 platform_private.require_merchant_setting_access(text,uuid,timestamptz,text),
 public.platform_merchant_setting_context(text,uuid,timestamptz),public.platform_root_get_merchant_settings(text,uuid),
 public.platform_root_set_merchant_settings(text,uuid,text,integer,boolean,boolean,integer)
 from public,anon,authenticated;
grant execute on function platform_private.clear_removed_merchant_setting_grants(),platform_private.merchant_setting_acl(uuid,text,boolean),
 platform_private.require_merchant_setting_access(text,uuid,timestamptz,text),
 public.platform_merchant_setting_context(text,uuid,timestamptz),public.platform_root_get_merchant_settings(text,uuid),
 public.platform_root_set_merchant_settings(text,uuid,text,integer,boolean,boolean,integer) to service_role;

-- Keep the already tested transactions (request replay, version, module
-- isolation, token encryption, audit) and change only the permission gate.
-- These replacements target explicit merchant RPCs, not unrelated owner APIs.
do $scoped$
declare def text; sig text; old_gate text; new_gate text;
begin
 old_gate:='perform platform_private.require_merchant_access(p_actor,p_tenant_id,p_issued_at);';
 foreach sig in array array[
  'public.platform_save_module_line_for_merchant(text,uuid,timestamptz,text,integer,uuid,text,jsonb,jsonb)',
  'public.platform_save_notification_route_for_merchant(text,uuid,timestamptz,text,text,text,integer,uuid,text,text,jsonb)',
  'public.platform_notification_test_for_merchant(text,uuid,timestamptz,text,text,integer,uuid,text,jsonb)',
  'public.platform_save_my_line_for_merchant(text,uuid,timestamptz,integer,uuid,text,jsonb,jsonb)'
 ] loop
  select pg_get_functiondef(sig::regprocedure) into def;
  if position(old_gate in def)=0 then raise exception 'MERCHANT_SETTING_RPC_DRIFT: %',sig;end if;
  new_gate:='perform platform_private.require_merchant_setting_access(p_actor,p_tenant_id,p_issued_at,''memberLineSettings'');';
  if sig like 'public.platform_save_my_line_for_merchant%' then
   -- Legacy monolithic settings cannot be delegated.
   new_gate:=old_gate||new_gate;
  else
   if position('where id=p_tenant_id and owner_line_user_id=p_actor for update' in def)=0
   then raise exception 'MERCHANT_SETTING_SCOPE_DRIFT: %',sig;end if;
   def:=replace(def,'where id=p_tenant_id and owner_line_user_id=p_actor for update','where id=p_tenant_id for update');
   def:=replace(def,'tenant_id=t.id and applicant_line_user_id=p_actor and status=''approved''',
    'tenant_id=t.id and applicant_line_user_id=t.owner_line_user_id and status=''approved''');
   if sig like 'public.platform_save_notification_route%' or sig like 'public.platform_notification_test%' then
    new_gate:='if p_purpose=''member'' then '||new_gate||' else '||old_gate||' end if;';
   end if;
   if sig like 'public.platform_notification_test%' then
    -- Never resend an unaccepted test for a changed notification configuration.
    if position('if p_result is not null and r.result' in def)=0 then raise exception 'MERCHANT_SETTING_TEST_REPLAY_DRIFT';end if;
    def:=replace(def,'if p_result is not null and r.result',
     'if p_result is null and r.result->>''state''<>''accepted'' and p_expected_version is distinct from t.version then raise exception ''PLATFORM_CONFLICT'';end if; if p_result is not null and r.result');
   end if;
  end if;
  execute replace(def,old_gate,new_gate);
 end loop;
 select pg_get_functiondef('public.platform_save_title_for_merchant(text,uuid,timestamptz,integer,uuid,text,text)'::regprocedure) into def;
 old_gate:='platform_private.require_merchant_access(p_actor, p_tenant_id, p_issued_at)';
 if position(old_gate in def)=0 then raise exception 'MERCHANT_TITLE_RPC_DRIFT';end if;
 execute replace(def,old_gate,'platform_private.require_merchant_setting_access(p_actor, p_tenant_id, p_issued_at, ''clientPageTitle'')');
 select pg_get_functiondef('public.platform_configuration_replay(text,uuid,timestamptz,text,text,uuid,text,boolean)'::regprocedure) into def;
 old_gate:='t:=platform_private.require_merchant_access(p_actor,p_tenant_id,p_issued_at);';
 if position(old_gate in def)=0 then raise exception 'MERCHANT_SETTING_REPLAY_RPC_DRIFT';end if;
 def:=replace(def,old_gate,
  'if p_operation=''notification:booking:admin'' then '||old_gate||' else t:=platform_private.require_merchant_setting_access(p_actor,p_tenant_id,p_issued_at,''memberLineSettings'');end if;');
 -- Claim locks must be acquired tenant-first, like all settings writers.
 if position('perform pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));' in def)=0
  or position('select * into r from platform_private.requests' in def)=0 then raise exception 'MERCHANT_SETTING_LOCK_ORDER_DRIFT';end if;
 def:=replace(def,'perform pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));','');
 execute replace(def,'select * into r from platform_private.requests',
  'perform pg_advisory_xact_lock(hashtextextended(p_request_id::text,0)); select * into r from platform_private.requests');
end $scoped$;

notify pgrst,'reload schema';

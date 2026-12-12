-- Display name only; URL routing, LINE identities and merchant activation stay independent.

alter table platform_private.merchant_setting_grants add column merchant_name boolean;
comment on column platform_private.merchant_setting_grants.merchant_name is
  'Independent name-only edit entitlement; NULL preserves owner-only defaults.';

create function platform_private.can_rename_merchant(p_tenant_id uuid,p_actor text,p_owner boolean)
returns boolean language sql stable security invoker set search_path='' as $fn$
  select coalesce((select g.merchant_name from platform_private.merchant_setting_grants g
    where g.tenant_id=p_tenant_id and g.admin_line_user_id=p_actor),p_owner,false)
$fn$;
revoke all on function platform_private.can_rename_merchant(uuid,text,boolean) from public,anon,authenticated;
grant execute on function platform_private.can_rename_merchant(uuid,text,boolean) to service_role;

create function public.platform_merchant_name_access(p_actor text,p_tenant_id uuid,p_issued_at timestamptz)
returns jsonb language plpgsql security invoker set search_path='' as $fn$
declare t platform_private.tenants; allowed boolean;
begin
  t:=platform_private.require_merchant_setting_access(p_actor,p_tenant_id,p_issued_at,null);
  allowed:=platform_private.can_rename_merchant(t.id,p_actor,t.owner_line_user_id=p_actor);
  if not allowed then return jsonb_build_object('canRename',false); end if;
  return jsonb_build_object('canRename',true,'tenant',
    jsonb_build_object('id',t.id,'name',t.name,'slug',t.slug,'status',t.status,'version',t.version));
end $fn$;
revoke all on function public.platform_merchant_name_access(text,uuid,timestamptz) from public,anon,authenticated;
grant execute on function public.platform_merchant_name_access(text,uuid,timestamptz) to service_role;

create function public.platform_root_merchant_settings_with_name(p_actor text,p_tenant_id uuid)
returns jsonb language plpgsql security invoker set search_path='' as $fn$
declare rows jsonb;
begin
  rows:=public.platform_root_get_merchant_settings(p_actor,p_tenant_id);
  if public.platform_is_root_super_admin(p_actor) is distinct from true then return rows; end if;
  return (select coalesce(jsonb_agg(row||jsonb_build_object('grants',row->'grants'||jsonb_build_object(
    'merchantName',platform_private.can_rename_merchant(p_tenant_id,row->>'lineUserId',(row->>'owner')::boolean))) order by ordinal),'[]'::jsonb)
    from jsonb_array_elements(rows) with ordinality as a(row,ordinal));
end $fn$;
revoke all on function public.platform_root_merchant_settings_with_name(text,uuid) from public,anon,authenticated;
grant execute on function public.platform_root_merchant_settings_with_name(text,uuid) to service_role;

create function public.platform_root_set_merchant_settings_with_name(
  p_actor text,p_tenant_id uuid,p_target text,p_expected_version integer,p_member_line boolean,
  p_client_title boolean,p_access_version integer,p_merchant_name boolean
) returns jsonb language plpgsql security invoker set search_path='' as $fn$
declare grants jsonb;
begin
  if p_merchant_name is null then raise exception 'PLATFORM_INVALID_INPUT'; end if;
  perform 1 from platform_private.super_admins s join public.admins a on a.id=s.admin_id
    where s.singleton is true and s.enabled is true and s.line_user_id=p_actor
      and a.role='admin' and a.status='active' for share of s,a;
  if not found then raise exception 'PLATFORM_ADMIN_REQUIRED'; end if;
  grants:=public.platform_root_set_merchant_settings(p_actor,p_tenant_id,p_target,p_expected_version,
    p_member_line,p_client_title,p_access_version);
  update platform_private.merchant_setting_grants set merchant_name=p_merchant_name
    where tenant_id=p_tenant_id and admin_line_user_id=p_target;
  insert into platform_private.audit_events(actor,tenant_id,action,detail)
    values(p_actor,p_tenant_id,'MERCHANT_NAME_PERMISSION_UPDATED',
      jsonb_build_object('target',p_target,'allowed',p_merchant_name,'version',p_expected_version+1));
  return grants||jsonb_build_object('merchantName',p_merchant_name);
end $fn$;
revoke all on function public.platform_root_set_merchant_settings_with_name(text,uuid,text,integer,boolean,boolean,integer,boolean)
  from public,anon,authenticated;
grant execute on function public.platform_root_set_merchant_settings_with_name(text,uuid,text,integer,boolean,boolean,integer,boolean)
  to service_role;

create function public.platform_rename_merchant(
  p_actor text,p_tenant_id uuid,p_issued_at timestamptz,p_expected_version integer,
  p_request_id uuid,p_name text,p_root boolean
) returns jsonb
language plpgsql volatile security invoker set search_path='' as $fn$
declare
  t platform_private.tenants;
  prior platform_private.requests;
  hash text;
  operation text;
  result jsonb;
  old_name text;
begin
  if p_tenant_id is null or p_request_id is null or p_root is null
    or coalesce(p_expected_version,0)<1 or p_name is null or p_name<>btrim(p_name)
    or char_length(p_name) not between 1 and 100 or p_name~'[[:cntrl:]]' or p_name~'^[[:space:]]*$'
    or p_issued_at is null or not isfinite(p_issued_at) or p_issued_at>clock_timestamp()+interval '60 seconds'
  then raise exception 'PLATFORM_INVALID_INPUT'; end if;

  if p_root then
    -- The privileged setting is narrower than the historical platform staff predicate.
    perform 1 from platform_private.super_admins s join public.admins a on a.id=s.admin_id
      where s.singleton is true and s.enabled is true and s.line_user_id=p_actor
        and a.role='admin' and a.status='active' for share of s,a;
    if not found then raise exception 'PLATFORM_ADMIN_REQUIRED'; end if;
    select * into t from platform_private.tenants where id=p_tenant_id for update;
    if not found then raise exception 'BUSINESS_FORBIDDEN'; end if;
    operation:='root_merchant_name';
  else
    t:=platform_private.require_merchant_setting_access(p_actor,p_tenant_id,p_issued_at,null);
    if not platform_private.can_rename_merchant(t.id,p_actor,t.owner_line_user_id=p_actor)
    then raise exception 'MERCHANT_SETTING_FORBIDDEN'; end if;
    operation:='merchant_name';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));
  hash:=encode(sha256(convert_to(jsonb_build_array(t.id,p_expected_version,p_name)::text,'UTF8')),'hex');
  select * into prior from platform_private.requests where request_id=p_request_id;
  if found then
    if prior.actor is distinct from p_actor or prior.operation is distinct from operation
      or prior.payload_hash is distinct from hash
    then raise exception 'PLATFORM_REQUEST_CONFLICT'; end if;
    return jsonb_build_object('id',t.id,'name',t.name,'slug',t.slug,'status',t.status,'version',t.version);
  end if;
  if t.version<>p_expected_version then raise exception 'PLATFORM_CONFLICT'; end if;

  old_name:=t.name;
  if t.name is distinct from p_name then
    update platform_private.tenants set name=p_name,version=version+1,
      updated_by=p_actor,updated_at=clock_timestamp() where id=t.id returning * into t;
    insert into platform_private.audit_events(actor,tenant_id,action,detail)
      values(p_actor,t.id,'MERCHANT_NAME_UPDATED',
        jsonb_build_object('previousName',old_name,'name',t.name,'version',t.version,'root',p_root));
  end if;
  result:=jsonb_build_object('id',t.id,'name',t.name,'slug',t.slug,'status',t.status,'version',t.version);
  insert into platform_private.requests(request_id,actor,operation,payload_hash,result)
    values(p_request_id,p_actor,operation,hash,result);
  return result;
end $fn$;
revoke all on function public.platform_rename_merchant(text,uuid,timestamptz,integer,uuid,text,boolean)
  from public,anon,authenticated;
grant execute on function public.platform_rename_merchant(text,uuid,timestamptz,integer,uuid,text,boolean)
  to service_role;

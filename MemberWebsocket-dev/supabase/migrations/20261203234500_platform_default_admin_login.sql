-- Global LIFF for unscoped /admin/, separate from merchant and root identities.
create table if not exists platform_private.default_admin_login(
 singleton boolean primary key default true check(singleton),
 admin_liff_id text not null check(admin_liff_id ~ '^[0-9]{10}-[A-Za-z0-9_-]+$'),
 version integer not null default 1 check(version>0),
 updated_by text not null default 'migration',
 updated_at timestamptz not null default clock_timestamp()
);
insert into platform_private.default_admin_login(singleton,admin_liff_id)
values(true,'2010791619-vhevCvvD') on conflict(singleton) do nothing;
revoke all on platform_private.default_admin_login from public,anon,authenticated;
grant select,update on platform_private.default_admin_login to service_role;

create or replace function public.platform_default_admin_login_get()
returns jsonb language sql stable set search_path='' as $sql$
 select jsonb_build_object('adminLiffId',admin_liff_id,'version',version)
 from platform_private.default_admin_login where singleton=true;
$sql$;
revoke all on function public.platform_default_admin_login_get() from public,anon,authenticated;
grant execute on function public.platform_default_admin_login_get() to service_role;

create or replace function public.platform_root_default_admin_login_save(
 p_actor text,p_expected_version integer,p_request_id uuid,
 p_payload_hash text,p_admin_liff_id text
) returns jsonb language plpgsql set search_path='' as $fn$
declare
 existing platform_private.requests;
 current_login platform_private.default_admin_login;
 output jsonb;
begin
 if not public.platform_is_super_admin(p_actor) then raise exception 'PLATFORM_ADMIN_REQUIRED';end if;
 if p_expected_version is null or p_expected_version<1 or
    p_request_id is null or p_payload_hash is null or p_payload_hash !~ '^[0-9a-f]{64}$'
    or p_admin_liff_id is null or p_admin_liff_id !~ '^[0-9]{10}-[A-Za-z0-9_-]+$'
 then raise exception 'PLATFORM_INVALID_INPUT';end if;
 perform pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));
 select * into existing from platform_private.requests where request_id=p_request_id;
 if found then
  if existing.actor<>p_actor or existing.operation<>'root_default_admin_login'
     or existing.payload_hash<>p_payload_hash then raise exception 'PLATFORM_REQUEST_CONFLICT';end if;
  return existing.result;
 end if;
 select * into current_login from platform_private.default_admin_login
 where singleton=true for update;
 if not found then raise exception 'LINE_CONFIG_UNAVAILABLE';end if;
 if current_login.version<>p_expected_version then raise exception 'PLATFORM_CONFLICT';end if;
 update platform_private.default_admin_login
 set admin_liff_id=p_admin_liff_id,version=version+1,
     updated_by=p_actor,updated_at=clock_timestamp()
 where singleton=true returning * into current_login;
 output=jsonb_build_object('adminLiffId',current_login.admin_liff_id,'version',current_login.version);
 insert into platform_private.audit_events(actor,tenant_id,action,detail)
 values(p_actor,null,'ROOT_DEFAULT_ADMIN_LOGIN_UPDATED',
 jsonb_build_object('version',current_login.version,'channelId',split_part(current_login.admin_liff_id,'-',1),'result','success'));
 insert into platform_private.requests(request_id,actor,operation,payload_hash,result)
 values(p_request_id,p_actor,'root_default_admin_login',p_payload_hash,output);
 return output;
end $fn$;
revoke all on function public.platform_root_default_admin_login_save(text,integer,uuid,text,text)
 from public,anon,authenticated;
grant execute on function public.platform_root_default_admin_login_save(text,integer,uuid,text,text) to service_role;

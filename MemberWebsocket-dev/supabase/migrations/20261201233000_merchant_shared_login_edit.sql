-- AC-SHARED-LOGIN-001..007. Merchant-scoped edit of the *displayed*
-- common management LIFF identity. The actual admin authentication audience
-- remains pinned by the deployment's trusted config and is never client-chosen.
create or replace function public.platform_save_shared_login_for_merchant(
 p_actor text, p_tenant_id uuid, p_issued_at timestamptz,
 p_expected_version integer, p_request_id uuid, p_payload_hash text,
 p_admin_channel_id text, p_admin_liff_id text, p_trusted_channel_id text
) returns jsonb
language plpgsql
set search_path to ''
as $function$
declare
 t platform_private.tenants;
 existing platform_private.requests;
 scoped_hash text;
 updated_modules jsonb;
begin
 -- Do not require newer booking-price locks for merchant LINE-only writes.
 -- On runtimes with that contract, the existing BEFORE UPDATE trigger obtains
 -- the lock itself; the independent LINE transaction never changes pricing.
 if p_actor is null or p_tenant_id is null or p_issued_at is null
   or p_expected_version is null or p_expected_version < 1
   or p_request_id is null or p_payload_hash is null
   or p_payload_hash !~ '^[a-f0-9]{64}$'
   or p_trusted_channel_id is null
   or p_admin_channel_id is distinct from p_trusted_channel_id
   or p_admin_channel_id !~ '^[0-9]{5,30}$'
   or not coalesce(p_admin_liff_id ~ ('^' || p_admin_channel_id || '-[A-Za-z0-9_-]+$'),false)
 then raise exception 'PLATFORM_SHARED_LOGIN_PINNED_CHANNEL'; end if;

 -- Lock and authorize *before* replay. Replayed writes never bypass a revoked
 -- merchant or expired LINE login, and cannot cross tenant ownership.
 t := platform_private.require_merchant_access(p_actor,p_tenant_id,p_issued_at);
 select * into t from platform_private.tenants
 where id=p_tenant_id and owner_line_user_id=p_actor for update;
 if not found or t.status<>'active' or t.expires_at<=clock_timestamp()
 then raise exception 'PLATFORM_TENANT_NOT_FOUND'; end if;

 perform pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));
 scoped_hash:=encode(sha256(convert_to(p_tenant_id::text || ':' || p_payload_hash,'UTF8')),'hex');
 select * into existing from platform_private.requests where request_id=p_request_id;
 if found then
  if existing.actor<>p_actor or existing.operation<>'merchant_shared_login'
    or existing.payload_hash<>scoped_hash
    or existing.result->>'id' is distinct from t.id::text
  then raise exception 'PLATFORM_REQUEST_CONFLICT'; end if;
  return to_jsonb(t);
 end if;
 if t.version<>p_expected_version then raise exception 'PLATFORM_CONFLICT';end if;

 -- Other modules keep their own Login Channel, LIFF ID, notification routing,
 -- credential state and feature grants. Only duplicated admin fields change.
 select coalesce(jsonb_object_agg(k,
   case when jsonb_typeof(v)='object' then
    v || jsonb_build_object('line',
      coalesce(v->'line','{}'::jsonb) ||
      jsonb_build_object('adminChannelId',p_admin_channel_id,'adminLiffId',p_admin_liff_id))
   else v end),'{}'::jsonb)
 into updated_modules from jsonb_each(coalesce(t.module_line,'{}'::jsonb)) as module(k,v);

 update platform_private.tenants
 set line_config=coalesce(line_config,'{}'::jsonb)
       || jsonb_build_object('adminChannelId',p_admin_channel_id,'adminLiffId',p_admin_liff_id),
     module_line=updated_modules,
     version=version+1,updated_by=p_actor,updated_at=clock_timestamp()
 where id=t.id returning * into t;

 insert into platform_private.audit_events(actor,tenant_id,action,detail)
 values(p_actor,t.id,'MERCHANT_SHARED_LOGIN_UPDATED',
   jsonb_build_object('version',t.version,'adminChannelId',p_admin_channel_id,
     'result','success'));
 insert into platform_private.requests(request_id,actor,operation,payload_hash,result)
 values(p_request_id,p_actor,'merchant_shared_login',scoped_hash,to_jsonb(t));
 return to_jsonb(t);
end
$function$;

-- Invoked only by the trusted platform-api service role, never by browser roles.
revoke all on function public.platform_save_shared_login_for_merchant(
 text,uuid,timestamptz,integer,uuid,text,text,text,text
) from public,anon,authenticated;
grant execute on function public.platform_save_shared_login_for_merchant(
 text,uuid,timestamptz,integer,uuid,text,text,text,text
) to service_role;

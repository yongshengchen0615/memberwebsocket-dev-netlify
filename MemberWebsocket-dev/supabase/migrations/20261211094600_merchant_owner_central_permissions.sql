-- Additional restriction on an already authorized owner path, not a grant
-- or proof of identity. Call only after existing merchant/role checks.
create function platform_private.merchant_owner_permission_allows(
 p_actor text,p_tenant_id uuid,p_modules text[],p_any_action text[] default '{}'
) returns boolean language plpgsql stable security invoker set search_path='' as $fn$
declare permitted jsonb; actions jsonb; tenant_features jsonb;
begin
 select owner_grant.feature_grants,owner_grant.action_grants,t.features
 into permitted,actions,tenant_features
 from platform_private.tenants t
 join platform_private.merchant_owner_permissions owner_grant on owner_grant.tenant_id=t.id
   and owner_grant.owner_line_user_id=t.owner_line_user_id
 where t.id=p_tenant_id and t.owner_line_user_id=p_actor;
 if not found or permitted is null then return true;end if;
 if exists(select 1 from unnest(p_modules) as m(key)
   where permitted->m.key is distinct from 'true'::jsonb or tenant_features->m.key is distinct from 'true'::jsonb)
 then return false;end if;
 return cardinality(p_any_action)=0 or actions is null or actions ?| p_any_action;
end $fn$;
revoke all on function platform_private.merchant_owner_permission_allows(text,uuid,text[],text[]) from public,anon,authenticated;
grant execute on function platform_private.merchant_owner_permission_allows(text,uuid,text[],text[]) to service_role;

do $patch$
declare
 d text;
 owner_filter constant text := ' if exists(select 1 from platform_private.tenants where id=p_tenant_id and owner_line_user_id=p_actor)';
 owner_return constant text := ' if exists(select 1 from platform_private.tenants where id=p_tenant_id and owner_line_user_id=p_actor)'||E'\n then return;end if;';
 fd_anchor constant text := '  t:=platform_private.require_merchant_access(p_actor,p_tenant_id,p_issued_at);';
 confirm_anchor constant text := '   t:=platform_private.require_merchant_access(p_actor,t.id,p_issued_at);';
begin
 select pg_get_functiondef('platform_private.require_operator_action(text,uuid,timestamptz,text)'::regprocedure) into strict d;
 if length(d)-length(replace(d,owner_return,''))<>length(owner_return)
 then raise exception 'OWNER_CENTRAL_OPERATION_CONTRACT_CHANGED';end if;
 execute replace(d,owner_return,owner_filter||$guard$ then
  if not platform_private.merchant_owner_permission_allows(p_actor,p_tenant_id,array[split_part(p_permission,'.',1)],
   case when p_permission='booking.technician-review' then array[p_permission,'booking.roster'] else array[p_permission] end)
  then raise exception 'BUSINESS_FORBIDDEN';end if;
  return;
 end if;$guard$);

 select pg_get_functiondef('platform_private.require_frontdesk_settings_access(text,uuid,timestamptz)'::regprocedure) into strict d;
 if length(d)-length(replace(d,fd_anchor,''))<>length(fd_anchor)
 then raise exception 'OWNER_CENTRAL_FRONTDESK_CONTRACT_CHANGED';end if;
 execute replace(d,fd_anchor,fd_anchor||$frontdesk$
  if not platform_private.merchant_owner_permission_allows(p_actor,p_tenant_id,array['booking','frontdesk'])
   then raise exception 'BUSINESS_FORBIDDEN';end if;
$frontdesk$);

 select pg_get_functiondef('public.platform_admin_confirm_booking(uuid,text,timestamptz,uuid,timestamptz,text)'::regprocedure) into strict d;
 if length(d)-length(replace(d,confirm_anchor,''))<>length(confirm_anchor)
 then raise exception 'OWNER_CENTRAL_CONFIRM_CONTRACT_CHANGED';end if;
 execute replace(d,confirm_anchor,confirm_anchor||$confirm$
   if not platform_private.merchant_owner_permission_allows(p_actor,t.id,array['booking'],array['booking.review','booking.customer'])
    then raise exception 'BUSINESS_FORBIDDEN';end if;
$confirm$);
end $patch$;

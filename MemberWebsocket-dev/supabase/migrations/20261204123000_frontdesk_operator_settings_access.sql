-- The root-reviewed booking and frontdesk flags already exist for an operator.
-- Do not create any grants, and never substitute the merchant owner's actor.
create function platform_private.require_frontdesk_settings_access(p_actor text,p_tenant_id uuid,p_issued_at timestamptz)
returns platform_private.tenants language plpgsql security invoker set search_path='' as $$
declare t platform_private.tenants; effective jsonb;
begin
 select * into t from platform_private.tenants where id=p_tenant_id for update;
 if not found then raise exception 'BUSINESS_FORBIDDEN';end if;
 if t.owner_line_user_id=p_actor then
  t:=platform_private.require_merchant_access(p_actor,p_tenant_id,p_issued_at);
 else
  -- Root reviews/revocations and merchant feature changes share the tenant lock.
  effective:=public.platform_operator_authorization(p_actor,p_tenant_id,p_issued_at);
  if effective->'booking' is distinct from 'true'::jsonb or effective->'frontdesk' is distinct from 'true'::jsonb
   then raise exception 'BUSINESS_FORBIDDEN';end if;
 end if;
 if t.features->'booking' is distinct from 'true'::jsonb or t.features->'frontdesk' is distinct from 'true'::jsonb
  then raise exception 'FRONTDESK_UNAVAILABLE';end if;
 return t;
end $$;

create function public.platform_frontdesk_settings_access(p_actor text,p_tenant_id uuid,p_issued_at timestamptz)
returns boolean language plpgsql security invoker set search_path='' as $$
begin
 perform platform_private.require_frontdesk_settings_access(p_actor,p_tenant_id,p_issued_at);
 return true;
end $$;

revoke all on function platform_private.require_frontdesk_settings_access(text,uuid,timestamptz),
 public.platform_frontdesk_settings_access(text,uuid,timestamptz) from public,anon,authenticated;
grant execute on function platform_private.require_frontdesk_settings_access(text,uuid,timestamptz),
 public.platform_frontdesk_settings_access(text,uuid,timestamptz) to service_role;

-- Preserve deployed frontdesk persistence, staff, encrypted route, audit,
-- history and idempotency logic. Only replace their authorization boundary.
do $$
declare signature regprocedure; definition text; guard constant text:='platform_private.require_merchant_access(p_actor,p_tenant_id,p_issued_at)';
begin
 foreach signature in array array[
  'public.platform_frontdesk_admin(text,uuid,timestamptz,text,jsonb)'::regprocedure,
  'public.platform_frontdesk_history(text,uuid,timestamptz,text)'::regprocedure,
  'public.platform_frontdesk_replay(text,uuid,timestamptz,uuid,text,text)'::regprocedure
 ] loop
  definition:=pg_get_functiondef(signature);
  if strpos(definition,guard)=0 then raise exception 'Frontdesk authorization guard changed: %', signature;end if;
  execute replace(definition,guard,'platform_private.require_frontdesk_settings_access(p_actor,p_tenant_id,p_issued_at)');
 end loop;
end $$;

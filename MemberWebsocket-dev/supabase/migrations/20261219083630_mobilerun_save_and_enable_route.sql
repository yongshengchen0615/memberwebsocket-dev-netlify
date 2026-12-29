-- A new, explicit root-only action. Old save clients and existing settings do
-- not activate forwarding or expand contact grants.
create function public.platform_mobilerun_save_enabled_route(
 p_actor text,p_tenant uuid,p_epoch uuid,p_revision uuid,p_names text[]
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
 shop platform_private.tenants%rowtype;
 saved jsonb;
 legacy boolean;
 on_save boolean;
 audit_rel regclass;
begin
 perform platform_private.mobilerun_require_platform_root(p_actor);
 if p_tenant is null or p_names is null then raise exception 'RELAY_ROUTE_INVALID';end if;
 on_save:=cardinality(p_names)>0;
 legacy:=p_tenant is not distinct from public.mobilerun_relay_test_tenant();
 if on_save and not legacy then
  select * into shop from platform_private.tenants t where t.id=p_tenant;
  if not found or shop.status is distinct from 'active' or shop.expires_at<=clock_timestamp()
   or shop.runtime_schema is distinct from ('business_'||replace(p_tenant::text,'-',''))
  then raise exception 'RELAY_UNSUPPORTED_SHOP';end if;
  audit_rel:=pg_catalog.to_regclass(pg_catalog.format('%I.booking_audit_events',shop.runtime_schema));
  if audit_rel is null or not exists(select 1 from pg_catalog.pg_class c where c.oid=audit_rel and c.relkind='r')
  then raise exception 'RELAY_BOOKING_SCHEMA_NOT_READY';end if;
  -- Preserve audit table -> relay mutex -> setting rows lock order.
  execute pg_catalog.format('lock table %I.booking_audit_events in share row exclusive mode',shop.runtime_schema);
 end if;
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 saved:=public.platform_mobilerun_route_settings(p_actor,p_tenant,'save',
  case when on_save then 'dedicated' else 'off' end,p_epoch,p_revision,p_names);
 if on_save then
  if not public.platform_mobilerun_activate_confirmed_shop(
   p_actor,p_tenant,(saved->>'epoch')::uuid,(saved->>'revision')::uuid,true)
  then raise exception 'RELAY_ROUTE_CHANGED';end if;
 elsif not legacy then
  perform platform_private.mobilerun_activate_shop_impl(p_actor,p_tenant,false,null,null,false);
 end if;
 return public.platform_mobilerun_route_settings(p_actor,p_tenant,'read',null,null,null,null);
end $$;
revoke all on function public.platform_mobilerun_save_enabled_route(text,uuid,uuid,uuid,text[])
 from public,anon,authenticated,service_role;
grant execute on function public.platform_mobilerun_save_enabled_route(text,uuid,uuid,uuid,text[]) to service_role;

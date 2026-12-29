-- Explicit confirmation for existing dedicated TEST rooms, without changing dispatch.
-- Separate a saved list from consent and from active dispatch. No grant details leave the DB.
create or replace function platform_private.mobilerun_shop_activation_state(p_tenant uuid)
returns jsonb language plpgsql set search_path='' as $$
declare enabled boolean; ready boolean; result text; shop platform_private.tenants%rowtype;
begin
 select coalesce((select l.enabled from platform_private.mobilerun_booking_relay_lanes l where l.tenant_id=p_tenant),false) into enabled;
 if p_tenant is not null and p_tenant=public.mobilerun_relay_test_tenant()
 then
  select coalesce(bool_or(not exists(select 1 from platform_private.mobilerun_contact_grants g
   where g.tenant_id=p_tenant and g.destination_id=d.destination_id and g.route_epoch=d.route_epoch
    and g.booking_id is null and g.granted_at<=clock_timestamp() and g.expires_at>clock_timestamp())),false)
  into ready from platform_private.mobilerun_destination_targets(p_tenant) d where d.route_mode='dedicated';
  return jsonb_build_object('state','legacy','enabled',enabled,'contactAuthorizationRequired',ready);
 end if;
 select * into shop from platform_private.tenants where id=p_tenant;
 if not found or shop.status is distinct from 'active' or shop.expires_at<=clock_timestamp()
  or shop.runtime_schema is distinct from ('business_'||replace(p_tenant::text,'-',''))
 then result:='unavailable';
 elsif not exists(select 1 from platform_private.mobilerun_destination_targets(p_tenant) d where d.route_mode='dedicated')
 then result:='route_required';
 else
  select coalesce(bool_and(exists(select 1 from platform_private.mobilerun_contact_grants g
   where g.tenant_id=p_tenant and g.destination_id=d.destination_id and g.route_epoch=d.route_epoch
   and g.booking_id is null and g.granted_at<=clock_timestamp() and g.expires_at>clock_timestamp())),false)
  into ready from platform_private.mobilerun_destination_targets(p_tenant) d where d.route_mode='dedicated';
  result:=case when not ready then 'authorization_required' when enabled then 'active' else 'inactive' end;
 end if;
 return jsonb_build_object('state',result,'enabled',enabled);
end $$;
revoke all on function platform_private.mobilerun_shop_activation_state(uuid) from public,anon,authenticated,service_role;

create or replace function public.platform_mobilerun_activate_confirmed_shop(
 p_actor text,p_tenant uuid,p_expected_epoch uuid,p_expected_revision uuid,p_confirm_recipients boolean
) returns boolean language plpgsql security definer set search_path='' as $$
begin
 perform platform_private.mobilerun_require_platform_root(p_actor);
 if p_confirm_recipients is distinct from true then raise exception 'RELAY_CONTACT_GRANTS_REQUIRED';end if;
 if p_tenant is not null and p_tenant=public.mobilerun_relay_test_tenant() then
  -- This shop already has its own event trigger and device lane. Only consent
  -- changes here; do not activate, change queue state, or backfill events.
  perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
  perform 1 from platform_private.tenants t where t.id=p_tenant and t.status='active'
   and (t.expires_at is null or t.expires_at>clock_timestamp());
  if not found then raise exception 'RELAY_UNSUPPORTED_SHOP';end if;
  perform 1 from platform_private.mobilerun_destination_lists
   where tenant_id=p_tenant and revision=p_expected_revision for share;
  if not found then raise exception 'RELAY_ROUTE_CHANGED';end if;
  perform 1 from platform_private.mobilerun_route_modes
   where tenant_id=p_tenant and mode='dedicated' and epoch=p_expected_epoch for share;
  if not found then raise exception 'RELAY_ROUTE_CHANGED';end if;
  if not exists(select 1 from platform_private.mobilerun_destination_targets(p_tenant) d
    where d.route_mode='dedicated' and d.route_epoch=p_expected_epoch)
  then raise exception 'RELAY_CONTACT_GRANTS_REQUIRED';end if;
  insert into platform_private.mobilerun_contact_grants as prior
   (tenant_id,destination_id,route_epoch,granted_at,expires_at,confirmed_by,confirmed_revision)
  select p_tenant,d.destination_id,d.route_epoch,clock_timestamp(),'infinity',p_actor,p_expected_revision
   from platform_private.mobilerun_destination_targets(p_tenant) d
   where d.route_mode='dedicated' and d.route_epoch=p_expected_epoch
  on conflict(tenant_id,destination_id,route_epoch) do update
   set booking_id=null,granted_at=excluded.granted_at,expires_at=excluded.expires_at,
       confirmed_by=excluded.confirmed_by,confirmed_revision=excluded.confirmed_revision
   where prior.booking_id is not null or prior.expires_at<=clock_timestamp();
  return true;
 end if;
 return platform_private.mobilerun_activate_shop_impl(p_actor,p_tenant,true,p_expected_epoch,p_expected_revision,true);
end $$;
revoke all on function public.platform_mobilerun_activate_confirmed_shop(text,uuid,uuid,uuid,boolean)
 from public,anon,authenticated,service_role;
grant execute on function public.platform_mobilerun_activate_confirmed_shop(text,uuid,uuid,uuid,boolean) to service_role;

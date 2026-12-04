-- Install both sides of the roster transaction together. Do not activate
-- any merchant or alter any existing reservations during provisioning.
create function platform_private.install_booking_roster_write_contract(p_tenant uuid,p_schema text)
returns void language plpgsql security definer set search_path='' as $fn$
begin
 perform platform_private.install_booking_roster_phone_clock(p_tenant,p_schema);
 perform platform_private.install_booking_roster_benefit_bridge(p_tenant,p_schema);
 perform platform_private.install_booking_roster_admin_edit_bridge(p_tenant,p_schema);
end
$fn$;
revoke all on function platform_private.install_booking_roster_write_contract(uuid,text)
 from public,anon,authenticated,service_role;

alter function public.platform_provision_business(uuid) rename to platform_provision_business_before_roster_writers;
revoke all on function public.platform_provision_business_before_roster_writers(uuid)
 from public,anon,authenticated,service_role;
create function public.platform_provision_business(p_tenant_id uuid)
returns void language plpgsql security definer set search_path='' as $fn$
declare s text;
begin
 perform public.platform_provision_business_before_roster_writers(p_tenant_id);
 select runtime_schema into strict s from platform_private.tenants where id=p_tenant_id;
 perform platform_private.install_booking_roster_write_contract(p_tenant_id,s);
end
$fn$;
revoke all on function public.platform_provision_business(uuid) from public,anon,authenticated;
grant execute on function public.platform_provision_business(uuid) to service_role;

do $install$
declare t record;
begin
 for t in select id,runtime_schema from platform_private.tenants where runtime_schema is not null order by runtime_schema loop
   perform platform_private.install_booking_roster_write_contract(t.id,t.runtime_schema);
 end loop;
end
$install$;
notify pgrst,'reload schema';

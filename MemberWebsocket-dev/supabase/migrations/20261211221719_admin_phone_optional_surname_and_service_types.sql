-- Only the standalone management registration accepts a blank surname and
-- different services of the same type. The frontdesk replacement transaction
-- and member validators retain their distinct contracts.
create function platform_private.install_admin_phone_registration_contact_items(s text)
returns void language plpgsql security definer set search_path='' as $install$
declare src text; target regprocedure; type_guard text;
 old_surname constant text:='char_length(v_surname) not between 1 and 40';
 new_surname constant text:='char_length(v_surname) > 40';
begin
 target:=format('%I.admin_create_phone_booking_request(text,text,date,time without time zone,text,text,text,jsonb,text)',s)::regprocedure;
 select pg_get_functiondef(target) into strict src;
 if position('PHONE_BOOKING_SINGLE_SERVICE_QUANTITY' in src)=0
    or position('REQUEST_ID_CONFLICT' in src)=0 then
  raise exception 'ADMIN_PHONE_CONTACT_ITEMS_BASE_CONTRACT: %',s;
 end if;
 if position(new_surname in src)>0 and position('PHONE_BOOKING_DUPLICATE_SERVICE_TYPE' in src)=0 then return; end if;
 type_guard:=format($guard$  if exists(
    select 1 from jsonb_array_elements(v_request_items) x
    join %I.booking_services bs on bs.id=(x->>'serviceId')::uuid
    group by lower(coalesce(nullif(btrim(bs.service_type),''),nullif(
      case when starts_with(btrim(bs.description),'__TYPE__:') then btrim(substr(btrim(bs.description),10)) end,''),'其他'))
    having count(*)>1
  ) then raise exception 'PHONE_BOOKING_DUPLICATE_SERVICE_TYPE'; end if;
$guard$,s);
 if length(src)-length(replace(src,old_surname,''))<>length(old_surname)
 or length(src)-length(replace(src,type_guard,''))<>length(type_guard) then
  raise exception 'ADMIN_PHONE_CONTACT_ITEMS_UPGRADE_CONTRACT: %',s;
 end if;
 execute replace(replace(src,old_surname,new_surname),type_guard,'');
end $install$;
revoke all on function platform_private.install_admin_phone_registration_contact_items(text)
 from public,anon,authenticated,service_role;
-- A provisioning retry may revisit the preceding installer. It must not
-- reintroduce the retired type gate or append a second single-quantity guard.
do $provision_retry$
declare src text;
 old_guard constant text:=$old$if position('PHONE_BOOKING_DUPLICATE_SERVICE_TYPE' in original)>0
    and position('PHONE_BOOKING_SINGLE_SERVICE_QUANTITY' in original)>0 then return; end if;$old$;
 new_guard constant text:=$new$if position('PHONE_BOOKING_SINGLE_SERVICE_QUANTITY' in original)>0
    and (position('PHONE_BOOKING_DUPLICATE_SERVICE_TYPE' in original)>0
      or position('char_length(v_surname) > 40' in original)>0) then return; end if;$new$;
begin
 select pg_get_functiondef('platform_private.install_admin_phone_booking_service_type_parity(text)'::regprocedure) into strict src;
 if length(src)-length(replace(src,old_guard,''))<>length(old_guard) then
  raise exception 'ADMIN_PHONE_CONTACT_ITEMS_INSTALLER_CONTRACT';
 end if;
 execute replace(src,old_guard,new_guard);
end $provision_retry$;
do $patch$
declare s text;
begin
 perform platform_private.install_admin_phone_registration_contact_items('public');
 for s in select runtime_schema from platform_private.tenants where runtime_schema is not null order by runtime_schema loop
  perform platform_private.install_admin_phone_registration_contact_items(s);
 end loop;
end $patch$;
alter function public.platform_provision_business(uuid) rename to platform_provision_before_admin_phone_contact_items;
revoke all on function public.platform_provision_before_admin_phone_contact_items(uuid) from public,anon,authenticated,service_role;
create function public.platform_provision_business(p_tenant_id uuid)
returns void language plpgsql security definer set search_path='' as $provision$
declare s text;
begin
 perform public.platform_provision_before_admin_phone_contact_items(p_tenant_id);
 select runtime_schema into strict s from platform_private.tenants where id=p_tenant_id;
 perform platform_private.install_admin_phone_registration_contact_items(s);
end $provision$;
revoke all on function public.platform_provision_business(uuid) from public,anon,authenticated;
grant execute on function public.platform_provision_business(uuid) to service_role;
notify pgrst,'reload schema';

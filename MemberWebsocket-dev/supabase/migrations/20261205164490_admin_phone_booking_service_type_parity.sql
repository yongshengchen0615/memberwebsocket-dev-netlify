-- Only new admin phone registrations enforce the member-style picker policy.
-- Do not change the independent front desk conflict registration or old rows.
create function platform_private.install_admin_phone_booking_service_type_parity(s text)
returns void language plpgsql security definer set search_path='' as $install$
declare original text; next_body text; target regprocedure;
 anchor constant text:=$anchor$    return v_saved;
  end if;$anchor$;
begin
 target:=format('%I.admin_create_phone_booking_request(text,text,date,time without time zone,text,text,text,jsonb,text)',s)::regprocedure;
 select pg_get_functiondef(target) into strict original;
 -- Merchant provisioning can be retried against an existing tenant.
 if position('PHONE_BOOKING_DUPLICATE_SERVICE_TYPE' in original)>0
    and position('PHONE_BOOKING_SINGLE_SERVICE_QUANTITY' in original)>0 then return; end if;
 if length(original)-length(replace(original,anchor,''))<>length(anchor) then
  raise exception 'ADMIN_PHONE_BOOKING_PARITY_CONTRACT: %',s;
 end if;
 -- Validate the service rows that the canonical transaction has already locked.
 -- Keep the preceding exact request ID replay, including historical quantities.
 next_body:=format($guard$
  if exists(select 1 from jsonb_array_elements(v_request_items) x where (x->>'quantity')::integer<>1) then
    raise exception 'PHONE_BOOKING_SINGLE_SERVICE_QUANTITY';
  end if;
  if exists(
    select 1 from jsonb_array_elements(v_request_items) x
    join %I.booking_services bs on bs.id=(x->>'serviceId')::uuid
    group by lower(coalesce(nullif(btrim(bs.service_type),''),nullif(
      case when starts_with(btrim(bs.description),'__TYPE__:') then btrim(substr(btrim(bs.description),10)) end,''),'其他'))
    having count(*)>1
  ) then raise exception 'PHONE_BOOKING_DUPLICATE_SERVICE_TYPE'; end if;
 $guard$,s);
 execute replace(original,anchor,anchor||next_body);
end $install$;
revoke all on function platform_private.install_admin_phone_booking_service_type_parity(text)
 from public,anon,authenticated,service_role;
do $patch$
declare s text;
begin
 perform platform_private.install_admin_phone_booking_service_type_parity('public');
 for s in select runtime_schema from platform_private.tenants where runtime_schema is not null order by runtime_schema loop
  perform platform_private.install_admin_phone_booking_service_type_parity(s);
 end loop;
end $patch$;
alter function public.platform_provision_business(uuid) rename to platform_provision_before_admin_phone_type_parity;
revoke all on function public.platform_provision_before_admin_phone_type_parity(uuid) from public,anon,authenticated,service_role;
create function public.platform_provision_business(p_tenant_id uuid)
returns void language plpgsql security definer set search_path='' as $provision$
declare s text;
begin
 perform public.platform_provision_before_admin_phone_type_parity(p_tenant_id);
 select runtime_schema into strict s from platform_private.tenants where id=p_tenant_id;
 perform platform_private.install_admin_phone_booking_service_type_parity(s);
end $provision$;
revoke all on function public.platform_provision_business(uuid) from public,anon,authenticated;
grant execute on function public.platform_provision_business(uuid) to service_role;
notify pgrst,'reload schema';

-- Preserve the existing conflict precedence on explicit price writes:
-- stale quoted price/version must yield BOOKING_PRICE_CHANGED before the
-- price-publishing-only guard can yield BOOKING_PRICE_USE_PUBLISHING.
-- No column, data or price publication records are changed.

create or replace function platform_private.install_booking_price_quote_precedence(p_schema text)
returns void language plpgsql security definer set search_path='' as $installer$
begin
  if p_schema <> 'public' and
    (p_schema !~ '^business_[a-f0-9]{32}$' or
     not exists(select 1 from platform_private.tenants where runtime_schema=p_schema)) then
    raise exception 'BUSINESS_SCHEMA_INVALID';
  end if;
  if to_regprocedure(format('%I.booking_price_check_quote(uuid,jsonb)',p_schema)) is null or
     to_regprocedure(format('%I.booking_price_resolve(uuid)',p_schema)) is null or
     to_regprocedure(format('%I.booking_price_explicit_amount_write()',p_schema)) is null then
    raise exception 'BOOKING_PRICE_SCHEMA_MISSING';
  end if;

  execute format($ddl$
    create or replace function %1$I.booking_price_explicit_amount_write()
    returns trigger language plpgsql security invoker set search_path='' as $body$
    declare actual jsonb;
    begin
      if new.id='00000000-0000-4000-8000-000000000010'::uuid then return new;end if;
      if coalesce(nullif(current_setting('request.headers',true),'')::jsonb
           ->>'x-booking-price-preview','0')='1'
         and new.deleted_at is not distinct from old.deleted_at then
        actual:=%1$I.booking_price_resolve(old.id);
        -- Check the accepted quote before checking whether a direct update
        -- attempts to overwrite the effective published price.
        perform %1$I.booking_price_check_quote(old.id,actual);
        if new.price_amount is distinct from (actual->>'priceAmount')::integer then
          raise exception 'BOOKING_PRICE_USE_PUBLISHING';
        end if;
      end if;
      return new;
    end $body$;
  $ddl$,p_schema);
end $installer$;

revoke all on function platform_private.install_booking_price_quote_precedence(text)
from public,anon,authenticated;
grant execute on function platform_private.install_booking_price_quote_precedence(text)
to service_role;

select platform_private.install_booking_price_quote_precedence('public');
do $upgrade$
declare s record;
begin
 for s in select runtime_schema from platform_private.tenants
          where runtime_schema is not null loop
  perform platform_private.install_booking_price_quote_precedence(s.runtime_schema);
 end loop;
end $upgrade$;

-- Keep the type-rename provisioning wrapper installed by the preceding
-- compatibility migration, and augment it rather than stacking another
-- platform_provision_business wrapper.
do $assert$
begin
 if to_regprocedure('public.platform_provision_business_before_type_rename(uuid)') is null then
  raise exception 'BOOKING_TYPE_RENAME_PROVISIONING_MISSING';
 end if;
end $assert$;

create or replace function public.platform_provision_business(p_tenant_id uuid)
returns void language plpgsql security definer set search_path='' as $provision$
declare s text;
begin
 perform public.platform_provision_business_before_type_rename(p_tenant_id);
 select runtime_schema into strict s from platform_private.tenants where id=p_tenant_id;
 perform platform_private.install_booking_type_rename_compat(s);
 perform platform_private.install_booking_price_quote_precedence(s);
end $provision$;

revoke all on function public.platform_provision_business(uuid)
from public,anon,authenticated;
grant execute on function public.platform_provision_business(uuid) to service_role;

notify pgrst,'reload schema';

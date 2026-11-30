-- Editing a booking service type cascades to booking_services.service_type and
-- description. This must not be treated as an explicit price update when an
-- effective published price differs from its preserved legacy base price.
--
-- Keep the stale-base write protection for statements that SET price_amount,
-- including SET price_amount = its unchanged legacy base value.

create or replace function platform_private.install_booking_price_metadata_guard(p_schema text)
returns void language plpgsql security definer set search_path='' as $installer$
begin
  if p_schema <> 'public' and (
    p_schema !~ '^business_[a-f0-9]{32}$'
    or not exists (select 1 from platform_private.tenants where runtime_schema = p_schema)
  ) then
    raise exception 'BUSINESS_SCHEMA_INVALID';
  end if;
  if to_regclass(format('%I.booking_services', p_schema)) is null
     or to_regprocedure(format('%I.booking_price_resolve(uuid)', p_schema)) is null then
    raise exception 'BOOKING_PRICE_SCHEMA_MISSING';
  end if;

  execute format($ddl$
    -- Alphabetically before booking_prices_base, so explicit requests are
    -- checked against the effective price before the base-preservation trigger.
    create or replace function %1$I.booking_price_explicit_amount_write()
    returns trigger language plpgsql security invoker set search_path='' as $body$
    begin
      if new.id = '00000000-0000-4000-8000-000000000010'::uuid then return new; end if;
      if coalesce(nullif(current_setting('request.headers', true), '')::jsonb
            ->>'x-booking-price-preview', '0') = '1'
         and new.deleted_at is not distinct from old.deleted_at
         and new.price_amount is distinct from
              (%1$I.booking_price_resolve(old.id)->>'priceAmount')::integer then
        raise exception 'BOOKING_PRICE_USE_PUBLISHING';
      end if;
      return new;
    end $body$;

    drop trigger if exists booking_prices_a_explicit_amount on %1$I.booking_services;
    create trigger booking_prices_a_explicit_amount
      before update of price_amount on %1$I.booking_services
      for each row execute function %1$I.booking_price_explicit_amount_write();

    -- Leave the quote check, base-price preservation, base-version changes,
    -- and future-publication cancellation unchanged. Only the explicit
    -- price_amount guard moves to the column-specific trigger above.
    create or replace function %1$I.booking_price_base_change()
    returns trigger language plpgsql security invoker set search_path='' as $body$
    begin
      if new.id = '00000000-0000-4000-8000-000000000010'::uuid then return new; end if;
      if coalesce(nullif(current_setting('request.headers', true), '')::jsonb
            ->>'x-booking-price-preview', '0') = '1' then
        perform %1$I.booking_price_check_quote(old.id, %1$I.booking_price_resolve(old.id));
        new.price_amount := old.price_amount;
      elsif new.price_amount is distinct from old.price_amount then
        new.price_base_at := clock_timestamp();
        new.price_base_version := gen_random_uuid();
      end if;
      if old.deleted_at is null and new.deleted_at is not null then
        update %1$I.booking_service_price_publications
        set cancelled_at = clock_timestamp(), updated_at = clock_timestamp(),
            cancelled_by = 'system', cancellation_reason = 'service_deleted'
        where service_id = old.id and cancelled_at is null
          and publish_at > clock_timestamp();
      end if;
      return new;
    end $body$;
  $ddl$, p_schema);
  execute format(
    'revoke all on function %I.booking_price_explicit_amount_write() from public,anon,authenticated',
    p_schema
  );
  execute format(
    'grant execute on function %I.booking_price_explicit_amount_write() to service_role',
    p_schema
  );
end $installer$;

revoke all on function platform_private.install_booking_price_metadata_guard(text)
  from public, anon, authenticated;
grant execute on function platform_private.install_booking_price_metadata_guard(text)
  to service_role;

select platform_private.install_booking_price_metadata_guard('public');
do $upgrade$
declare s record;
begin
  for s in select runtime_schema from platform_private.tenants
           where runtime_schema is not null loop
    perform platform_private.install_booking_price_metadata_guard(s.runtime_schema);
  end loop;
end $upgrade$;

-- Existing tenants are patched above; hook the same fix into provisioning so
-- newly created merchants do not inherit the older generic price guard.
do $wrap$
begin
  if to_regprocedure('public.platform_provision_business_before_price_metadata(uuid)') is null then
    alter function public.platform_provision_business(uuid)
      rename to platform_provision_business_before_price_metadata;
  end if;
end $wrap$;

create or replace function public.platform_provision_business(p_tenant_id uuid)
returns void language plpgsql security definer set search_path='' as $provision$
declare s text;
begin
  perform public.platform_provision_business_before_price_metadata(p_tenant_id);
  select runtime_schema into strict s from platform_private.tenants
    where id = p_tenant_id;
  perform platform_private.install_booking_price_metadata_guard(s);
end $provision$;

revoke all on function public.platform_provision_business(uuid),
  public.platform_provision_business_before_price_metadata(uuid)
  from public, anon, authenticated;
grant execute on function public.platform_provision_business(uuid),
  public.platform_provision_business_before_price_metadata(uuid)
  to service_role;

notify pgrst, 'reload schema';

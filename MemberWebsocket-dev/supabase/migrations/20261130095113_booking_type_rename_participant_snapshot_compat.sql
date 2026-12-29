-- The service-type rename RPC was written assuming booking_participant_items
-- has a service_type column. The live schema has never had that column:
-- booking_items stores the classification snapshot instead. Remove only the
-- unreachable participant-items UPDATE, without creating an unused column.
--
-- Preserve the complete existing function body, ACL, signature, search path,
-- audit/reward behavior, and tenant-specific schema references.

create or replace function platform_private.install_booking_type_rename_compat(p_schema text)
returns void language plpgsql security definer set search_path='' as $installer$
declare
  definition text;
  marker text;
  statement text;
  beginning integer;
  ending integer;
begin
  if p_schema <> 'public' and
     (p_schema !~ '^business_[a-f0-9]{32}$'
       or not exists (select 1 from platform_private.tenants where runtime_schema=p_schema)) then
    raise exception 'BUSINESS_SCHEMA_INVALID';
  end if;
  if to_regclass(format('%I.booking_participant_items',p_schema)) is null then
    raise exception 'BOOKING_PARTICIPANT_ITEMS_MISSING';
  end if;

  -- If a future schema really owns this column, leave that version's
  -- classification contract in place rather than rewriting it.
  if exists (
    select 1 from pg_attribute
    where attrelid=to_regclass(format('%I.booking_participant_items',p_schema))
      and attname='service_type' and not attisdropped
  ) then return; end if;

  select pg_get_functiondef(p.oid) into definition
  from pg_proc p join pg_namespace n on n.oid=p.pronamespace
  where n.nspname=p_schema and p.proname='save_booking_service_type'
    and pg_get_function_identity_arguments(p.oid) like 'p_type_id uuid, p_name text,%'
  limit 1;

  if definition is null then
    -- Lightweight SQL test fixtures and disabled-booking tenants may not
    -- contain this optional RPC. There is nothing to patch in that case.
    return;
  end if;

  marker:=format('update %I.booking_participant_items bpi',p_schema);
  beginning:=strpos(definition,marker);
  if beginning=0 then return; end if; -- already fixed
  ending:=strpos(substr(definition,beginning),';');
  if ending=0 then raise exception 'BOOKING_TYPE_RENAME_PATCH_MISMATCH'; end if;

  statement:=substr(definition,beginning,ending);
  if strpos(lower(statement),'set service_type = v_name')=0
    or strpos(lower(statement),'bpi.service_type')=0
    or strpos(lower(statement),'booking_participants bp')=0 then
    raise exception 'BOOKING_TYPE_RENAME_PATCH_MISMATCH';
  end if;

  definition:=substr(definition,1,beginning-1)
    || E'-- No booking_participant_items.service_type column; classification is stored on booking_items.\n'
    || substr(definition,beginning+ending);
  execute definition;
end $installer$;

revoke all on function platform_private.install_booking_type_rename_compat(text)
  from public,anon,authenticated;
grant execute on function platform_private.install_booking_type_rename_compat(text) to service_role;

select platform_private.install_booking_type_rename_compat('public');
do $upgrade$
declare s record;
begin
  for s in select runtime_schema from platform_private.tenants
           where runtime_schema is not null loop
    perform platform_private.install_booking_type_rename_compat(s.runtime_schema);
  end loop;
end $upgrade$;

-- The existing provisioning wrapper installs price guards. This separate
-- final hook handles schemas cloned from older business blueprints too.
do $wrap$
begin
  if to_regprocedure('public.platform_provision_business_before_type_rename(uuid)') is null then
    alter function public.platform_provision_business(uuid)
      rename to platform_provision_business_before_type_rename;
  end if;
end $wrap$;

create or replace function public.platform_provision_business(p_tenant_id uuid)
returns void language plpgsql security definer set search_path='' as $provision$
declare s text;
begin
  perform public.platform_provision_business_before_type_rename(p_tenant_id);
  select runtime_schema into strict s from platform_private.tenants where id=p_tenant_id;
  perform platform_private.install_booking_type_rename_compat(s);
end $provision$;

revoke all on function public.platform_provision_business(uuid),
  public.platform_provision_business_before_type_rename(uuid)
  from public,anon,authenticated;
grant execute on function public.platform_provision_business(uuid),
  public.platform_provision_business_before_type_rename(uuid) to service_role;

notify pgrst,'reload schema';

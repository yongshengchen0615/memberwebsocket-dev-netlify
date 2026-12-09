-- Keep the old column as a compatibility projection for existing readers
-- and booking RPCs. Only the selected technician determines the policy.
create function platform_private.booking_primary_policy_from_selection()
returns trigger language plpgsql set search_path='' as $fn$
begin
 new.require_primary_technician:=new.primary_technician_id is not null;
 return new;
end $fn$;

create function platform_private.install_booking_primary_selection_policy(p_schema text)
returns void language plpgsql security definer set search_path='' as $fn$
begin
 if p_schema is distinct from 'public' and not exists(
  select 1 from platform_private.tenants t where t.runtime_schema=p_schema
   and p_schema=('business_'||replace(t.id::text,'-',''))
 ) then raise exception 'PLATFORM_INVALID_BUSINESS_SCHEMA';end if;
 -- Replace the legacy trigger that implicitly restored a cleared selection
 -- when a caller still sent the former checkbox as true.
 execute format('drop trigger if exists booking_settings_protect_primary_technician on %I.booking_settings',p_schema);
 execute format('drop trigger if exists booking_settings_derive_primary_requirement on %I.booking_settings',p_schema);
 execute format('create trigger booking_settings_derive_primary_requirement
  before insert or update of primary_technician_id,require_primary_technician on %I.booking_settings
  for each row execute function platform_private.booking_primary_policy_from_selection()',p_schema);
 execute format('update %I.booking_settings
  set require_primary_technician=(primary_technician_id is not null)
  where require_primary_technician is distinct from (primary_technician_id is not null)',p_schema);
end $fn$;

create function platform_private.provision_booking_primary_selection_policy()
returns trigger language plpgsql security definer set search_path='' as $fn$
begin
 if new.runtime_schema is not null and
    (TG_OP='INSERT' or new.runtime_schema is distinct from old.runtime_schema)
 then perform platform_private.install_booking_primary_selection_policy(new.runtime_schema);end if;
 return null;
end $fn$;

revoke all on function platform_private.booking_primary_policy_from_selection(),
 platform_private.install_booking_primary_selection_policy(text),platform_private.provision_booking_primary_selection_policy()
 from public,anon,authenticated,service_role;

do $install$
declare merchant record;
begin
 if to_regclass('public.booking_settings') is not null then
  perform platform_private.install_booking_primary_selection_policy('public');
 end if;
 for merchant in select runtime_schema from platform_private.tenants where runtime_schema is not null order by runtime_schema
 loop
  perform platform_private.install_booking_primary_selection_policy(merchant.runtime_schema);
 end loop;
end $install$;

create trigger zz_booking_primary_selection_policy after insert or update of runtime_schema
 on platform_private.tenants for each row execute function platform_private.provision_booking_primary_selection_policy();
notify pgrst,'reload schema';

-- Preserve existing unspecified values until this technician's profile is edited.
-- Restrict merchant writes, without touching scheduling, visibility, or history.
create function platform_private.require_booking_technician_gender()
returns trigger language plpgsql security invoker set search_path='' as $f$
begin
 if new.gender is null or new.gender not in ('male','female') then
  raise exception 'INVALID_TECHNICIAN_GENDER';
 end if;
 return new;
end $f$;
revoke all on function platform_private.require_booking_technician_gender() from public,anon,authenticated,service_role;

create function platform_private.install_required_technician_gender(s text)
returns void language plpgsql security definer set search_path='' as $f$
begin
 if s !~ '^business_[0-9a-f]{32}$' or not exists(
  select 1 from platform_private.tenants t where t.runtime_schema=s
 ) then raise exception 'PLATFORM_INVALID_BUSINESS_SCHEMA';end if;
 execute format('create trigger booking_technician_gender_required
  before insert or update of name,sort_order,gender,allowed_service_ids on %I.booking_technicians
  for each row execute function platform_private.require_booking_technician_gender()',s);
end $f$;
revoke all on function platform_private.install_required_technician_gender(text) from public,anon,authenticated,service_role;

create function platform_private.provision_required_technician_gender()
returns trigger language plpgsql security definer set search_path='' as $f$
begin
 perform platform_private.install_required_technician_gender(new.runtime_schema);
 return null;
end $f$;
revoke all on function platform_private.provision_required_technician_gender() from public,anon,authenticated,service_role;
create trigger zzzz_provision_required_technician_gender after update of runtime_schema on platform_private.tenants
 for each row when (new.runtime_schema is not null and old.runtime_schema is distinct from new.runtime_schema)
 execute function platform_private.provision_required_technician_gender();

do $install$
declare s text;
begin
 for s in select runtime_schema from platform_private.tenants where runtime_schema is not null loop
  perform platform_private.install_required_technician_gender(s);
 end loop;
end $install$;

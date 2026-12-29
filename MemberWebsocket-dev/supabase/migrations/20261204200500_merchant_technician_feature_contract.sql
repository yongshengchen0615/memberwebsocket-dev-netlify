-- Allow root to disable the technician workspace without changing booking.
-- A missing grant retains the prior behavior for existing and legacy clients.
create or replace function public.platform_features_valid(p jsonb) returns boolean
language sql immutable set search_path='' as $$
 select case when jsonb_typeof(p)='object' then
   p ?& array['membership','points','events','calendar','integrations','booking','testing','usage']
   and not exists(select 1 from jsonb_each(p) f where
     f.key not in ('membership','points','events','calendar','integrations','booking','testing','usage','frontdesk','technician')
     or jsonb_typeof(f.value)<>'boolean')
 else false end
$$;

-- Old settings pages can omit the new switch but cannot reset an explicit grant.
create function platform_private.preserve_technician_feature()
returns trigger language plpgsql security invoker set search_path='' as $fn$
begin
 if old.features ? 'technician' and not (new.features ? 'technician') then
   new.features:=new.features||jsonb_build_object('technician',old.features->'technician');
 end if;
 return new;
end $fn$;
revoke all on function platform_private.preserve_technician_feature() from public,anon,authenticated;
create trigger aa_preserve_technician_feature before update of features on platform_private.tenants
for each row execute function platform_private.preserve_technician_feature();

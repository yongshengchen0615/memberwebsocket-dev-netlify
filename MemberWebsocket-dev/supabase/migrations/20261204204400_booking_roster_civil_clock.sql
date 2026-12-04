-- Keep immutable legacy starts_next_day values on existing, unchanged
-- reservations. A roster-mode writer will explicitly mark civil date input.
-- Neither the new clock nor the member UI is activated by this migration.
-- The shared public fallback never enables per-tenant roster scheduling.
alter table public.booking_settings add column if not exists technician_hours_enabled boolean not null default false;
alter table public.booking_settings add constraint booking_public_legacy_hours check (not technician_hours_enabled);

create function platform_private.install_booking_roster_civil_clock(p_tenant uuid,p_schema text)
returns void language plpgsql security definer set search_path='' as $installer$
declare sig text; body text; anchor text;
begin
 if p_schema is distinct from ('business_'||replace(p_tenant::text,'-','')) or not exists(
  select 1 from platform_private.tenants t where t.id=p_tenant and t.runtime_schema=p_schema
 ) then raise exception 'PLATFORM_INVALID_BUSINESS_SCHEMA';end if;

 execute format('alter table %I.booking_settings add column if not exists technician_hours_enabled boolean not null default false',p_schema);
 execute format('alter table %I.bookings add column if not exists roster_civil_date boolean not null default false',p_schema);

 execute format($ddl$
 create or replace function %1$I.set_booking_start_day()
 returns trigger language plpgsql set search_path='' as $fn$
 declare v %1$I.booking_settings%%rowtype;
 begin
   if tg_op='UPDATE' and (new.booking_date,new.start_time,new.roster_civil_date)
       is not distinct from (old.booking_date,old.start_time,old.roster_civil_date)
   then new.starts_next_day:=old.starts_next_day;return new;end if;
   if new.roster_civil_date then new.starts_next_day:=false;return new;end if;
   select * into v from %1$I.booking_settings where id=1;
   if not found then raise exception 'BOOKING_SETTINGS_MISSING';end if;
   new.starts_next_day:=v.work_end_time<v.work_start_time and new.start_time<v.work_end_time;
   return new;
 end
 $fn$;
 $ddl$,p_schema);

 -- Preserve all tier and receipt branches of the latest date-window guard.
 sig:=format('%I.enforce_booking_advance_window()',p_schema);
 body:=pg_get_functiondef(sig::regprocedure);
 if position('IF new.roster_civil_date THEN v_today' in body)>0 then return;end if;
 anchor:=format($text$v_today:=%1$I.booking_business_date(
      clock_timestamp() AT TIME ZONE 'Asia/Taipei',
      v_settings.work_start_time,v_settings.work_end_time);$text$,p_schema);
 if length(body)-length(replace(body,anchor,''))<>length(anchor) then
   raise exception 'BOOKING_ROSTER_ADVANCE_CLOCK_CONTRACT_CHANGED: %',sig;
 end if;
 execute replace(body,anchor,'IF new.roster_civil_date THEN v_today:=(clock_timestamp() AT TIME ZONE ''Asia/Taipei'')::date; ELSE '||anchor||' END IF;');
end
$installer$;

-- The existing provisioner chains the current membership-tier guard after
-- assigning runtime_schema. Wrap it rather than attaching an earlier trigger.
alter function public.platform_provision_business(uuid) rename to platform_provision_business_before_roster_civil_clock;
revoke all on function public.platform_provision_business_before_roster_civil_clock(uuid)
 from public,anon,authenticated,service_role;
create function public.platform_provision_business(p_tenant_id uuid)
returns void language plpgsql security definer set search_path='' as $fn$
declare s text;
begin
 perform public.platform_provision_business_before_roster_civil_clock(p_tenant_id);
 select runtime_schema into strict s from platform_private.tenants where id=p_tenant_id;
 perform platform_private.install_booking_roster_civil_clock(p_tenant_id,s);
end
$fn$;
revoke all on function public.platform_provision_business(uuid) from public,anon,authenticated;
grant execute on function public.platform_provision_business(uuid) to service_role;

do $install$
declare t record;
begin
 for t in select id,runtime_schema from platform_private.tenants where runtime_schema is not null order by runtime_schema loop
  perform platform_private.install_booking_roster_civil_clock(t.id,t.runtime_schema);
 end loop;
end $install$;
revoke all on function platform_private.install_booking_roster_civil_clock(uuid,text) from public,anon,authenticated,service_role;
notify pgrst,'reload schema';

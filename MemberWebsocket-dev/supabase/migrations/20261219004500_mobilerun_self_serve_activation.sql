-- TEST portal opt-in. Only record the authenticated root and authorized route,
-- never a booking contact or message. Keep the legacy activation RPC compatible.
alter table platform_private.mobilerun_contact_grants
 add column confirmed_by text,
 add column confirmed_revision uuid;

create function platform_private.mobilerun_activate_shop_impl(
 p_actor text,p_tenant uuid,p_enabled boolean,p_expected_epoch uuid,p_expected_revision uuid, p_confirm_recipients boolean
) returns boolean language plpgsql set search_path='' as $$
declare
 shop platform_private.tenants%rowtype;
 audit_rel regclass;
 room_count integer;
 all_authorized boolean;
begin
 perform platform_private.mobilerun_require_platform_root(p_actor);
 if p_tenant is null or p_enabled is null or p_tenant is not distinct from public.mobilerun_relay_test_tenant()
 then raise exception 'RELAY_UNSUPPORTED_SHOP';end if;
 select * into shop from platform_private.tenants where id=p_tenant;
 if not found then raise exception 'PLATFORM_TENANT_NOT_FOUND';end if;

 if not p_enabled then
  perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
  update platform_private.mobilerun_booking_relay_lanes set enabled=false where tenant_id=p_tenant;
  -- A delayed retry using the formerly confirmed revision must not reopen a stopped shop.
  update platform_private.mobilerun_destination_lists set revision=gen_random_uuid() where tenant_id=p_tenant;
  update platform_private.mobilerun_booking_relay_jobs
   set status='cancelled',failure_reason='route_revoked',updated_at=clock_timestamp()
   where tenant_id=p_tenant and status='queued';
  return false;
 end if;
 if shop.status is distinct from 'active' or shop.expires_at<=clock_timestamp()
  or shop.runtime_schema is distinct from ('business_'||replace(p_tenant::text,'-',''))
 then raise exception 'RELAY_UNSUPPORTED_SHOP';end if;
 if p_expected_epoch is null or p_expected_revision is null then raise exception 'RELAY_ROUTE_CHANGED';end if;
 audit_rel:=to_regclass(format('%I.booking_audit_events',shop.runtime_schema));
 if audit_rel is null or not exists(select 1 from pg_catalog.pg_class c where c.oid=audit_rel and c.relkind='r')
 then raise exception 'RELAY_BOOKING_SCHEMA_NOT_READY';end if;
 -- Audit writes hold their table lock before the deferred enqueue lock.
 -- Keep the same ordering for activation and take no DDL locks on disable.
 execute format('lock table %I.booking_audit_events in share row exclusive mode',shop.runtime_schema);
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 perform 1 from platform_private.mobilerun_destination_lists
 where tenant_id=p_tenant and revision=p_expected_revision for share;
 if not found then raise exception 'RELAY_ROUTE_CHANGED';end if;
 perform 1 from platform_private.mobilerun_route_modes
 where tenant_id=p_tenant and mode='dedicated' and epoch=p_expected_epoch for share;
 if not found then raise exception 'RELAY_ROUTE_CHANGED';end if;
 -- The explicit opt-in is bound to the locked shop, list revision and epoch.
 -- Saving names alone never writes a grant or activates dispatch.
 if p_confirm_recipients is true then
  insert into platform_private.mobilerun_contact_grants as prior
   (tenant_id,destination_id,route_epoch,granted_at,expires_at,confirmed_by,confirmed_revision)
  select p_tenant,d.destination_id,d.route_epoch,clock_timestamp(),'infinity',p_actor,p_expected_revision
  from platform_private.mobilerun_destination_targets(p_tenant) d
  where d.route_mode='dedicated' and d.route_epoch=p_expected_epoch
  on conflict(tenant_id,destination_id,route_epoch) do update
  set booking_id=null,granted_at=excluded.granted_at,expires_at=excluded.expires_at,
      confirmed_by=excluded.confirmed_by,confirmed_revision=excluded.confirmed_revision
  where prior.booking_id is not null or prior.expires_at<=clock_timestamp();
 end if;
 select count(*)::int,coalesce(bool_and(exists(
  select 1 from platform_private.mobilerun_contact_grants g
  where g.tenant_id=p_tenant and g.destination_id=d.destination_id and g.route_epoch=d.route_epoch
   and g.booking_id is null and g.granted_at<=clock_timestamp() and g.expires_at>clock_timestamp()
 )),false)
 into room_count,all_authorized
 from platform_private.mobilerun_destination_targets(p_tenant) d
 where d.route_mode='dedicated' and d.route_epoch=p_expected_epoch;
 if room_count=0 or not all_authorized then raise exception 'RELAY_CONTACT_GRANTS_REQUIRED';end if;
 if not exists(select 1 from platform_private.tenants t where t.id=p_tenant
  and t.runtime_schema=shop.runtime_schema and t.status='active'
  and (t.expires_at is null or t.expires_at>clock_timestamp()))
 then raise exception 'RELAY_UNSUPPORTED_SHOP';end if;

 if not exists(select 1 from pg_catalog.pg_trigger where tgrelid=audit_rel and tgname='mobilerun_relay_member_creation') then
  execute format('create constraint trigger mobilerun_relay_member_creation after insert on %I.booking_audit_events deferrable initially deferred for each row execute function platform_private.mobilerun_relay_member_create()',shop.runtime_schema);
 end if;
 if not exists(select 1 from pg_catalog.pg_trigger where tgrelid=audit_rel and tgname='mobilerun_relay_member_creation'
  and tgfoid='platform_private.mobilerun_relay_member_create()'::regprocedure
  and tgtype=5 and tgenabled in ('O','A') and tgdeferrable and tginitdeferred and tgconstraint<>0 and tgqual is null)
 then raise exception 'RELAY_BOOKING_TRIGGER_MISMATCH';end if;

 insert into platform_private.mobilerun_booking_relay_lanes(tenant_id,enabled) values(p_tenant,true)
 on conflict(tenant_id) do update set enabled=true;
 return true;
end $$;

revoke all on function platform_private.mobilerun_activate_shop_impl(text,uuid,boolean,uuid,uuid,boolean)
 from public,anon,authenticated,service_role;

create or replace function public.platform_mobilerun_activate_shop(
 p_actor text,p_tenant uuid,p_enabled boolean,p_expected_epoch uuid,p_expected_revision uuid
) returns boolean language sql security definer set search_path='' as $$
 select platform_private.mobilerun_activate_shop_impl(p_actor,p_tenant,p_enabled,p_expected_epoch,p_expected_revision,false)
$$;

create function public.platform_mobilerun_activate_confirmed_shop(
 p_actor text,p_tenant uuid,p_expected_epoch uuid,p_expected_revision uuid,p_confirm_recipients boolean
) returns boolean language plpgsql security definer set search_path='' as $$
begin
 perform platform_private.mobilerun_require_platform_root(p_actor);
 if p_confirm_recipients is distinct from true then raise exception 'RELAY_CONTACT_GRANTS_REQUIRED';end if;
 return platform_private.mobilerun_activate_shop_impl(p_actor,p_tenant,true,p_expected_epoch,p_expected_revision,true);
end $$;
revoke all on function public.platform_mobilerun_activate_confirmed_shop(text,uuid,uuid,uuid,boolean)
 from public,anon,authenticated,service_role;
grant execute on function public.platform_mobilerun_activate_confirmed_shop(text,uuid,uuid,uuid,boolean) to service_role;

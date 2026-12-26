-- TEST only. A missing row means off. The preference never activates a lane,
-- changes recipient consent or requeues jobs. It is separate from route/quota CAS.
create table platform_private.mobilerun_force_room_settings (
 tenant_id uuid primary key references platform_private.tenants(id) on delete cascade,
 enabled boolean not null default false,
 revision uuid not null default gen_random_uuid()
);
alter table platform_private.mobilerun_force_room_settings enable row level security;
revoke all on platform_private.mobilerun_force_room_settings from public,anon,authenticated,service_role;

-- Show only the count for the current dedicated route. A one-off booking grant
-- is not proof that a room can receive a future booking. No quota is spent here.
create function platform_private.mobilerun_force_room_view(p_tenant uuid)
returns jsonb language sql volatile set search_path='' as $$
 select jsonb_build_object('enabled',coalesce(s.enabled,false),'revision',s.revision,
  'eligibleRooms',case when l.enabled and t.status='active' and (t.expires_at is null or t.expires_at>clock_timestamp())
   then (select count(*) from platform_private.mobilerun_destination_targets(t.id) d
    where d.route_mode='dedicated' and platform_private.mobilerun_current_contact_grant(
      t.id,d.destination_id,d.route_epoch,null,clock_timestamp()))
   else 0 end)
 from platform_private.tenants t
 left join platform_private.mobilerun_force_room_settings s on s.tenant_id=t.id
 left join platform_private.mobilerun_booking_relay_lanes l on l.tenant_id=t.id
 where t.id=p_tenant
$$;
revoke all on function platform_private.mobilerun_force_room_view(uuid) from public,anon,authenticated,service_role;

-- Reuse the existing quota read (including root and tenant checks) in a single
-- service call. The original quota RPC and merchant usage response stay intact.
create function public.platform_mobilerun_delivery_controls(p_actor text,p_tenant uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare quota jsonb;
begin
 quota:=public.platform_mobilerun_quota_settings(p_actor,p_tenant,'read',null,null);
 return jsonb_build_object('quota',quota,'forceAllRooms',platform_private.mobilerun_force_room_view(p_tenant));
end $$;
revoke all on function public.platform_mobilerun_delivery_controls(text,uuid) from public,anon,authenticated,service_role;
grant execute on function public.platform_mobilerun_delivery_controls(text,uuid) to service_role;

create function public.platform_mobilerun_force_all_rooms(
 p_actor text,p_tenant uuid,p_enabled boolean,p_expected_revision uuid
) returns jsonb language plpgsql security definer set search_path='' as $$
begin
 perform platform_private.mobilerun_require_platform_root(p_actor);
 if p_tenant is null or not exists(select 1 from platform_private.tenants where id=p_tenant)
 then raise exception 'PLATFORM_TENANT_NOT_FOUND';end if;
 if p_enabled is null then raise exception 'RELAY_ROUTE_INVALID';end if;

 -- A null expected version can only create a first row. An older writer
 -- cannot overwrite a newer version, even on simultaneous first saves.
 if p_expected_revision is null then
  insert into platform_private.mobilerun_force_room_settings(tenant_id,enabled)
   values(p_tenant,p_enabled) on conflict(tenant_id) do nothing;
 else
  update platform_private.mobilerun_force_room_settings set enabled=p_enabled,revision=gen_random_uuid()
   where tenant_id=p_tenant and revision=p_expected_revision;
 end if;
 if not found then raise exception 'RELAY_CONFIG_CONFLICT';end if;
 return platform_private.mobilerun_force_room_view(p_tenant);
end $$;
revoke all on function public.platform_mobilerun_force_all_rooms(text,uuid,boolean,uuid) from public,anon,authenticated,service_role;
grant execute on function public.platform_mobilerun_force_all_rooms(text,uuid,boolean,uuid) to service_role;

-- Pin the effective policy to the original event, never to the later
-- cancellation. Existing receipts keep false. Delivery still has to check
-- the original binding, current consent and credits at each dispatch.
alter table platform_private.mobilerun_dispatch_events
 add column force_all_rooms boolean not null default false
 check(not force_all_rooms or event_kind='created');

create function platform_private.mobilerun_snapshot_force_rooms()
returns trigger language plpgsql set search_path='' as $$
declare settings jsonb;
begin
 new.force_all_rooms:=false;
 if exists(select 1 from platform_private.mobilerun_force_room_settings s
   where s.tenant_id=new.tenant_id and s.enabled) then
  settings:=platform_private.mobilerun_force_room_view(new.tenant_id);
  new.force_all_rooms:=coalesce((settings->>'enabled')::boolean and (settings->>'eligibleRooms')::integer>=2,false);
 end if;
 return new;
end $$;
revoke all on function platform_private.mobilerun_snapshot_force_rooms() from public,anon,authenticated,service_role;
create trigger mobilerun_force_rooms_on_create
 before insert on platform_private.mobilerun_dispatch_events
 for each row when (new.event_kind='created') execute function platform_private.mobilerun_snapshot_force_rooms();

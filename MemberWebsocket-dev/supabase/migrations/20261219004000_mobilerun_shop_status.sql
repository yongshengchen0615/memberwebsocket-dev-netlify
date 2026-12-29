-- Separate a saved list from consent and from active dispatch. No grant details leave the DB.
create function platform_private.mobilerun_shop_activation_state(p_tenant uuid)
returns jsonb language plpgsql set search_path='' as $$
declare enabled boolean; ready boolean; result text; shop platform_private.tenants%rowtype;
begin
 select coalesce((select l.enabled from platform_private.mobilerun_booking_relay_lanes l where l.tenant_id=p_tenant),false) into enabled;
 if p_tenant is not null and p_tenant=public.mobilerun_relay_test_tenant()
 then return jsonb_build_object('state','legacy','enabled',enabled);end if;
 select * into shop from platform_private.tenants where id=p_tenant;
 if not found or shop.status is distinct from 'active' or shop.expires_at<=clock_timestamp()
  or shop.runtime_schema is distinct from ('business_'||replace(p_tenant::text,'-',''))
 then result:='unavailable';
 elsif not exists(select 1 from platform_private.mobilerun_destination_targets(p_tenant) d where d.route_mode='dedicated')
 then result:='route_required';
 else
  select coalesce(bool_and(exists(select 1 from platform_private.mobilerun_contact_grants g
   where g.tenant_id=p_tenant and g.destination_id=d.destination_id and g.route_epoch=d.route_epoch
   and g.booking_id is null and g.granted_at<=clock_timestamp() and g.expires_at>clock_timestamp())),false)
  into ready from platform_private.mobilerun_destination_targets(p_tenant) d where d.route_mode='dedicated';
  result:=case when not ready then 'authorization_required' when enabled then 'active' else 'inactive' end;
 end if;
 return jsonb_build_object('state',result,'enabled',enabled);
end $$;
revoke all on function platform_private.mobilerun_shop_activation_state(uuid) from public,anon,authenticated,service_role;

create or replace function public.platform_mobilerun_route_settings(
 p_actor text,p_tenant uuid,p_action text,p_mode text,p_epoch uuid,p_revision uuid,p_names text[]
) returns jsonb language plpgsql security definer set search_path='' as $$
declare current_mode text; current_epoch uuid; current_revision uuid; current_names jsonb; activation jsonb;
begin
 perform platform_private.mobilerun_require_platform_root(p_actor);
 if p_tenant is not null and not exists(select 1 from platform_private.tenants t where t.id=p_tenant) then
  raise exception 'PLATFORM_TENANT_NOT_FOUND';
 end if;
 if p_action='save' then
  if p_names is null or (p_tenant is null and p_mode is not null) or (p_tenant is not null and p_mode is null) then
   raise exception 'RELAY_ROUTE_INVALID';
  end if;
  perform platform_private.mobilerun_save_destination_list(p_tenant,p_revision,p_names);
  if p_tenant is not null then
   perform platform_private.mobilerun_save_route_mode(p_tenant,p_epoch,p_mode);
  end if;
 elsif p_action is distinct from 'read' then
  raise exception 'RELAY_ROUTE_INVALID';
 end if;

 select l.revision,coalesce(jsonb_agg(d.chat_name order by d.position,d.id) filter(where d.id is not null),'[]'::jsonb)
 into current_revision,current_names from platform_private.mobilerun_destination_lists l
 left join platform_private.mobilerun_destination_bindings d on d.list_id=l.id and d.active
 where l.tenant_id is not distinct from p_tenant group by l.revision;
 if p_tenant is not null then
  select mode,epoch into current_mode,current_epoch from platform_private.mobilerun_route_modes where tenant_id=p_tenant;
 end if;
 activation:=platform_private.mobilerun_shop_activation_state(p_tenant);
 return jsonb_build_object('mode',case when p_tenant is not null then coalesce(current_mode,'off') end,
  'configured',current_epoch is not null,'epoch',current_epoch,'revision',current_revision,
  'names',coalesce(current_names,'[]'::jsonb),
  'testDispatchAvailable',activation->>'state' in ('legacy','active'),
  'activation',activation);
end $$;

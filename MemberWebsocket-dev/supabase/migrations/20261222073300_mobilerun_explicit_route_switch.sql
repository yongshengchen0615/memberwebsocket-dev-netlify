-- TEST only: an explicit per-merchant switch preserves the saved room list.
-- Retain the original save-and-enable RPC for previously served clients.
create function public.platform_mobilerun_save_route_switch(
 p_actor text,p_tenant uuid,p_epoch uuid,p_revision uuid,p_names text[],p_enabled boolean
) returns jsonb language plpgsql security definer set search_path='' as $$
begin
 perform platform_private.mobilerun_require_platform_root(p_actor);
 if p_tenant is null or p_names is null or p_enabled is null
  or (p_enabled and cardinality(p_names)=0) then raise exception 'RELAY_ROUTE_INVALID';end if;
 if p_enabled then
  -- Existing root, shop, grant, schema, trigger, and CAS checks remain authoritative.
  return public.platform_mobilerun_save_enabled_route(p_actor,p_tenant,p_epoch,p_revision,p_names);
 end if;
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 -- Serialize with any claim before invalidating the route; running/submitting
 -- outcomes are retained for reconciliation, and are never replayed.
 perform 1 from platform_private.mobilerun_booking_relay_lanes where tenant_id=p_tenant for update;
 perform public.platform_mobilerun_route_settings(p_actor,p_tenant,'save','off',p_epoch,p_revision,p_names);
 if p_tenant is distinct from public.mobilerun_relay_test_tenant() then
  perform platform_private.mobilerun_activate_shop_impl(p_actor,p_tenant,false,null,null,false);
 else
  -- Legacy entitlement is intentionally left untouched: the explicit off mode
  -- prevents both configured and fallback enqueue and revokes the old epoch.
  -- Cancel unclaimed jobs atomically; no new lane, trigger, grant, or activation.
  update platform_private.mobilerun_booking_relay_jobs
   set status='cancelled',failure_reason='route_revoked',updated_at=clock_timestamp()
   where tenant_id=p_tenant and status='queued';
 end if;
 return public.platform_mobilerun_route_settings(p_actor,p_tenant,'read',null,null,null,null);
end $$;
revoke all on function public.platform_mobilerun_save_route_switch(text,uuid,uuid,uuid,text[],boolean)
 from public,anon,authenticated,service_role;
grant execute on function public.platform_mobilerun_save_route_switch(text,uuid,uuid,uuid,text[],boolean) to service_role;

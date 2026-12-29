-- Only the existing authorized service-grant READ gets the merchant's
-- category order and price sort metadata. The canonical preview, eligibility,
-- grant write, notice, RLS and request-deduplication functions are unchanged.
create function platform_private.install_service_grant_catalog_categories(s text)
returns void language plpgsql security definer set search_path='' as $install$
begin
 if s is null or (s<>'public' and (s!~'^business_[a-f0-9]{32}$' or not exists(select 1 from platform_private.tenants where runtime_schema=s)))
 then raise exception 'BUSINESS_FORBIDDEN';end if;
 if to_regprocedure(format('%I.admin_service_grant_catalog(text)',s)) is null then raise exception 'SERVICE_GRANT_CATALOG_CONTRACT_CHANGED';end if;
 execute format($catalog$
 create or replace function %1$I.admin_service_grant_catalog(p_actor text)
 returns jsonb language plpgsql security invoker set search_path='' as $body$
 begin
  if not exists(select 1 from %1$I.admins where line_user_id=p_actor and role='admin' and status='active') then raise exception 'ADMIN_REQUIRED';end if;
  return jsonb_build_object('serviceTypes',coalesce((
    select jsonb_agg(name order by sort_order,created_at,id) from %1$I.booking_service_types
   ),'[]'::jsonb),'services',coalesce((
    select jsonb_agg(jsonb_build_object(
      'serviceId',id,'title',title,'serviceType',service_type,'durationMinutes',duration_minutes,'priceAmount',price_amount,
      'countsTowardMembership',counts_toward_membership,'requiresCompanionService',requires_companion_service
    ) order by service_type,title,id) from %1$I.booking_services where is_active and deleted_at is null
   ),'[]'::jsonb));
 end $body$
 $catalog$,s);
 execute format('revoke all on function %1$I.admin_service_grant_catalog(text) from public,anon,authenticated; grant execute on function %1$I.admin_service_grant_catalog(text) to service_role',s);
end $install$;
revoke all on function platform_private.install_service_grant_catalog_categories(text) from public,anon,authenticated,service_role;

do $upgrade$
declare s text;
begin
 perform platform_private.install_service_grant_catalog_categories('public');
 for s in select runtime_schema from platform_private.tenants where runtime_schema is not null order by runtime_schema loop
  perform platform_private.install_service_grant_catalog_categories(s);
 end loop;
end $upgrade$;

alter function public.platform_provision_business(uuid) rename to platform_provision_before_grant_categories;
revoke all on function public.platform_provision_before_grant_categories(uuid) from public,anon,authenticated,service_role;
create function public.platform_provision_business(p_tenant_id uuid)
returns void language plpgsql security definer set search_path='' as $provision$
declare s text;
begin
 perform public.platform_provision_before_grant_categories(p_tenant_id);
 select runtime_schema into strict s from platform_private.tenants where id=p_tenant_id;
 perform platform_private.install_service_grant_catalog_categories(s);
end $provision$;
revoke all on function public.platform_provision_business(uuid) from public,anon,authenticated;
grant execute on function public.platform_provision_business(uuid) to service_role;

CREATE OR REPLACE FUNCTION public.platform_root_native_service_grant_catalog(p_slug text,p_session_hash text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE a jsonb; t platform_private.tenants; result jsonb;
BEGIN
 a:=public.platform_root_merchant_workbench_session(p_slug,'admin',p_session_hash);
 SELECT * INTO STRICT t FROM platform_private.tenants WHERE id=(a->>'tenantId')::uuid;
 a:=platform_private.lock_root_native_workbench_session_target(p_slug,'admin',p_session_hash,t.id,t.runtime_schema);
 SELECT x.* INTO STRICT t FROM platform_private.tenants x WHERE x.id=t.id;
 IF (t.features @> '{"membership":true,"points":true,"booking":true}'::jsonb) IS DISTINCT FROM true THEN
  RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED';
 END IF;
 EXECUTE format($catalog$SELECT jsonb_build_object('serviceTypes',coalesce((select jsonb_agg(name order by sort_order,created_at,id) from %1$I.booking_service_types),'[]'::jsonb),'services',coalesce(jsonb_agg(jsonb_build_object(
    'serviceId',id,'title',title,'serviceType',service_type,'durationMinutes',duration_minutes,'priceAmount',price_amount,
    'countsTowardMembership',counts_toward_membership,'requiresCompanionService',requires_companion_service
    ) ORDER BY service_type,title,id),'[]'::jsonb))
   FROM %1$I.booking_services WHERE is_active AND deleted_at IS NULL$catalog$,t.runtime_schema) INTO result;
 IF (a->>'sessionExpiresAt')::timestamptz <= clock_timestamp() THEN RAISE EXCEPTION 'WORKBENCH_SESSION_INVALID'; END IF;
 RETURN result;
END $fn$;
REVOKE ALL ON FUNCTION public.platform_root_native_service_grant_catalog(text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_root_native_service_grant_catalog(text,text) TO service_role;

notify pgrst,'reload schema';

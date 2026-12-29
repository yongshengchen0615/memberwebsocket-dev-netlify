-- Keep foreground permission reconciliation scoped to the selected merchant.
create function public.platform_root_merchant_operator_live_snapshot(
 p_actor text,p_tenant_id uuid,p_include_owner boolean
) returns jsonb language plpgsql stable security invoker set search_path='' as $fn$
declare t platform_private.tenants; operators jsonb; owner_permissions jsonb;
begin
 if public.platform_is_super_admin(p_actor) is distinct from true then raise exception 'PLATFORM_ADMIN_REQUIRED';end if;
 select * into t from platform_private.tenants where id=p_tenant_id;
 if not found then raise exception 'PLATFORM_TENANT_NOT_FOUND';end if;
 select coalesce(jsonb_agg(jsonb_build_object(
  'tenantId',t.id,'business',t.slug,'businessName',t.name,
  'lineUserId',g.login_line_user_id,'displayName',g.display_name,'role',g.role,
  'status',g.state,'version',g.version,'featureGrants',g.feature_grants,
  'actionGrants',g.action_grants,'tenantFeatures',t.features,
  'requestedAt',g.requested_at,'approvedAt',g.approved_at
 ) order by g.requested_at desc,g.login_line_user_id),'[]'::jsonb)
 into operators from platform_private.merchant_admin_grants g where g.tenant_id=t.id;
 if p_include_owner is true and t.status='active' and (t.expires_at is null or t.expires_at>now()) then
  owner_permissions:=public.platform_root_merchant_owner_permissions(p_actor,t.id);
 end if;
 return jsonb_build_object('tenantId',t.id,'operators',operators,'ownerPermissions',owner_permissions,
  'administrators',public.platform_root_merchant_settings_with_name(p_actor,t.id));
end $fn$;
revoke all on function public.platform_root_merchant_operator_live_snapshot(text,uuid,boolean)
 from public,anon,authenticated,service_role;
grant execute on function public.platform_root_merchant_operator_live_snapshot(text,uuid,boolean) to service_role;
notify pgrst,'reload schema';

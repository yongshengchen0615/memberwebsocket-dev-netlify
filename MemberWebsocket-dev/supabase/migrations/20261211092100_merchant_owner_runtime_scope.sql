-- A private routing snapshot; public merchant features and runtime tables
-- remain unchanged. Only provider-verified admin requests consume this data.
create or replace function public.platform_business_context_v2(p_actor text default null,p_slug text default null)
returns jsonb language plpgsql security invoker set search_path='' as $fn$
declare choices jsonb;
begin
 select jsonb_agg(to_jsonb(t)||jsonb_build_object('owner_qualification_status',q.status,
  'admin_access_revoked_before',q.access_revoked_before,
  'owner_admin_permissions',case when g.version is not null then jsonb_build_object(
    'version',g.version,'featureGrants',g.feature_grants,'actionGrants',g.action_grants) end)) into choices
 from platform_private.tenants t
 left join platform_private.admin_qualifications q on q.applicant_line_user_id=t.owner_line_user_id
 left join platform_private.merchant_owner_permissions g on g.tenant_id=t.id and g.owner_line_user_id=t.owner_line_user_id
 where (p_slug is not null and t.slug=p_slug) or (p_slug is null and t.owner_line_user_id=p_actor);
 if jsonb_array_length(choices)>1 then raise exception 'PLATFORM_BUSINESS_SELECTION_REQUIRED';end if;
 return choices->0;
end $fn$;
revoke all on function public.platform_business_context_v2(text,text) from public,anon,authenticated;
grant execute on function public.platform_business_context_v2(text,text) to service_role;

-- Use the same authenticated owner guard and tenant lock as settings
-- operations; an old in-flight request cannot reuse a changed revision.
create function public.platform_recheck_owner_admin_revision(
 p_actor text,p_tenant_id uuid,p_issued_at timestamptz,p_grant_version integer
) returns boolean language plpgsql security invoker set search_path='' as $fn$
begin
 perform platform_private.require_merchant_access(p_actor,p_tenant_id,p_issued_at);
 return p_grant_version is not distinct from (
  select g.version from platform_private.merchant_owner_permissions g
   where g.tenant_id=p_tenant_id and g.owner_line_user_id=p_actor
 );
end $fn$;
revoke all on function public.platform_recheck_owner_admin_revision(text,uuid,timestamptz,integer) from public,anon,authenticated;
grant execute on function public.platform_recheck_owner_admin_revision(text,uuid,timestamptz,integer) to service_role;

do $patch$
declare
 d text;
 owner_anchor constant text := ' if actor=t.owner_line_user_id then';
begin
 select pg_get_functiondef('platform_private.require_runtime_admin_request(jsonb)'::regprocedure) into strict d;
 if length(d)-length(replace(d,owner_anchor,''))<>length(owner_anchor)
 then raise exception 'OWNER_REQUEST_SCOPE_CONTRACT_CHANGED';end if;
 -- The original pre-request guard already locks the tenant for writes.
 -- Same lock is taken by the grant setter before changing the revision.
 execute replace(d,owner_anchor,owner_anchor||$gate$
  if headers->>'x-platform-admin-grant-version' is distinct from (
   select owner_grant.version::text from platform_private.merchant_owner_permissions owner_grant
   where owner_grant.tenant_id=t.id and owner_grant.owner_line_user_id=actor
  ) then raise sqlstate 'PT403' using message='BUSINESS_ADMIN_REQUIRED';end if;
$gate$);
end $patch$;
notify pgrst,'reload schema';

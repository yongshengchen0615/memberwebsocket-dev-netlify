-- The LINE migration pause permits a new application and is not an individual
-- suspension. A manually maintained, unlinked roster entry is unaffected.
create function platform_private.member_booking_technician_suspended(p_tenant_id uuid,p_technician_id uuid)
returns boolean language sql stable set search_path='' as $fn$
 select exists (
   select 1 from platform_private.technician_applications a
   where a.tenant_id=p_tenant_id and a.technician_id=p_technician_id
     and a.status='suspended' and a.reapply_allowed is false
 );
$fn$;
revoke all on function platform_private.member_booking_technician_suspended(uuid,uuid)
 from public,anon,authenticated,service_role;

-- The Edge adapter supplies the already verified tenant. Return only the
-- existing roster fields that the member experience uses, not applications.
create function public.platform_member_booking_active_technicians(p_tenant_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $fn$
declare s text; items jsonb;
begin
 select t.runtime_schema into s
 from platform_private.tenants t
 where t.id=p_tenant_id and t.status='active' and t.features->'booking'='true'::jsonb
  and (t.expires_at is null or t.expires_at>statement_timestamp());
 if s is null or s is distinct from ('business_'||replace(p_tenant_id::text,'-',''))
 then return '[]'::jsonb;end if;
 execute format($sql$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id',k.id,'name',k.name,'is_active',k.is_active,'sort_order',k.sort_order,
    'gender',k.gender,'allowed_service_ids',k.allowed_service_ids,'updated_at',k.updated_at
  ) order by k.sort_order,k.created_at,k.id),'[]'::jsonb)
  from %I.booking_technicians k
  where k.is_active and not platform_private.member_booking_technician_suspended($1,k.id)
 $sql$,s) into items using p_tenant_id;
 return items;
end
$fn$;
revoke all on function public.platform_member_booking_active_technicians(uuid) from public,anon,authenticated;
grant execute on function public.platform_member_booking_active_technicians(uuid) to service_role;

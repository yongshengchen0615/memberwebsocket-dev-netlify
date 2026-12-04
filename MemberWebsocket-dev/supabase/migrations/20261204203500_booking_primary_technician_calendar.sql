-- Project only the configured primary technician of the authorized business.
create function public.platform_admin_booking_primary_technician_leave_calendar(
 p_tenant_id uuid,p_start_date date,p_end_date date
) returns jsonb
language plpgsql stable security invoker set search_path='' as $fn$
declare s text; result jsonb;
begin
 if p_start_date is null or p_end_date is null or not isfinite(p_start_date) or not isfinite(p_end_date)
    or p_end_date < p_start_date or p_end_date-p_start_date>365
 then raise exception 'PLATFORM_INVALID_INPUT';end if;
 select t.runtime_schema into s
 from platform_private.tenants t
 join platform_private.admin_qualifications q on q.applicant_line_user_id=t.owner_line_user_id and q.status='approved'
 where t.id=p_tenant_id and t.status='active' and (t.expires_at is null or t.expires_at>clock_timestamp()) and t.features->>'booking'='true'
  and t.features->'technician' is distinct from 'false'::jsonb;
 if s is null or s is distinct from ('business_'||replace(p_tenant_id::text,'-','')) then return '[]'::jsonb;end if;
 execute format($sql$
  select coalesce(jsonb_agg(jsonb_build_object(
   'technicianId',k.id,'displayName',k.name,
   'startDate',v.start_date,'endDate',v.end_date
  ) order by v.start_date,k.sort_order,k.name,k.id,v.end_date),'[]'::jsonb)
  from platform_private.technician_vacations v
  join %1$I.booking_settings cfg on cfg.id=1 and cfg.primary_technician_id=v.technician_id
  join %1$I.booking_technicians k on k.id=cfg.primary_technician_id and k.removed_at is null
  where v.tenant_id=$1 and v.archived_at is null
    and v.start_date<=$3 and v.end_date>=$2
    and exists (select 1 from platform_private.technician_applications a
      where a.tenant_id=v.tenant_id and a.status='approved' and a.technician_id=k.id)
 $sql$,s) into result using p_tenant_id,p_start_date,p_end_date;
 return result;
end $fn$;
revoke all on function public.platform_admin_booking_primary_technician_leave_calendar(uuid,date,date) from public,anon,authenticated;
grant execute on function public.platform_admin_booking_primary_technician_leave_calendar(uuid,date,date) to service_role;
notify pgrst,'reload schema';

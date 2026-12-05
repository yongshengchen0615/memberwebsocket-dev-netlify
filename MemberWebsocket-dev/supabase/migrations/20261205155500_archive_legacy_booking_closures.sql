-- Retired store holiday management: owners may only archive still effective legacy closures.
create function public.platform_booking_legacy_closures(
 p_tenant_id uuid,p_actor text,p_issued_at timestamptz,p_item text default null,p_version timestamptz default null
) returns jsonb language plpgsql security invoker set search_path='' as $f$
declare s text; result jsonb;
begin
 select t.runtime_schema into s from platform_private.tenants t
 join platform_private.admin_qualifications q on q.applicant_line_user_id=t.owner_line_user_id and q.status='approved'
 where t.id=p_tenant_id and t.owner_line_user_id=p_actor and t.status='active'
   and (t.expires_at is null or t.expires_at>clock_timestamp()) and t.features->'booking'='true'::jsonb
   and p_issued_at is not null and p_issued_at>coalesce(greatest(t.access_revoked_before,q.access_revoked_before),'-infinity'::timestamptz)
 for share of t,q;
 if s is null or s is distinct from ('business_'||replace(p_tenant_id::text,'-','')) then raise exception 'LEGACY_CLOSURE_FORBIDDEN';end if;
 if p_item is null then
  execute format($sql$select coalesce(jsonb_agg(jsonb_build_object('calendarItemId',calendar_item_id,
    'title',title,'startsOn',starts_on,'endsOn',ends_on,'updatedAt',updated_at) order by starts_on,calendar_item_id),'[]')
    from %I.calendar_items where item_type='holiday' and status='active'
    and coalesce(ends_on,starts_on)>=timezone('Asia/Taipei',clock_timestamp())::date$sql$,s) into result;
  return result;
 end if;
 if p_version is null or not isfinite(p_version) or char_length(p_item) not between 1 and 120 then raise exception 'LEGACY_CLOSURE_CONFLICT';end if;
 execute format($sql$update %I.calendar_items set status='archived',updated_by=$1,updated_at=clock_timestamp()
   where calendar_item_id=$2 and updated_at=$3 and item_type='holiday' and status='active'
   and coalesce(ends_on,starts_on)>=timezone('Asia/Taipei',clock_timestamp())::date
   returning jsonb_build_object('calendarItemId',calendar_item_id,'status',status)$sql$,s)
 into result using p_actor,p_item,p_version;
 if result is null then raise exception 'LEGACY_CLOSURE_CONFLICT';end if;
 return result;
end $f$;
revoke all on function public.platform_booking_legacy_closures(uuid,text,timestamptz,text,timestamptz) from public,anon,authenticated;
grant execute on function public.platform_booking_legacy_closures(uuid,text,timestamptz,text,timestamptz) to service_role;
notify pgrst,'reload schema';

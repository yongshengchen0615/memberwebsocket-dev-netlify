-- Legacy phone records keep their established full-shop hold. A phone record
-- persisted under the roster clock has the same named reservations as a member
-- roster booking; do not count it a second time as a whole-shop hold.
do $roster_capacity$
declare src text;
 old_filter constant text:=$old$b.request_id like 'PHONE-%%' and b.status$old$;
 new_filter constant text:=$new$b.request_id like 'PHONE-%%' and not b.roster_civil_date and b.status$new$;
begin
 select pg_get_functiondef('platform_private.booking_roster_candidate_plan(uuid,timestamp,jsonb,uuid,integer,uuid[],boolean,integer)'::regprocedure)
 into strict src;
 if length(src)-length(replace(src,old_filter,''))<>2*length(old_filter) then
  raise exception 'ADMIN_PHONE_ROSTER_HOLD_CONTRACT';
 end if;
 execute replace(src,old_filter,new_filter);
end $roster_capacity$;

create function platform_private.install_admin_roster_phone_hold(p_tenant uuid,p_schema text)
returns void language plpgsql security definer set search_path='' as $install$
declare src text;
 old_guard constant text:=$old$and (v_phone or left(coalesce(old_booking.request_id,''),6)='PHONE-')$old$;
 new_guard constant text:=$new$and (v_phone or (
        left(coalesce(old_booking.request_id,''),6)='PHONE-' and (not v_roster_enabled or not old_booking.roster_civil_date)
      ))$new$;
 start_guard constant text:=$start$if new.roster_civil_date then v_start:=new.booking_date+new.start_time;$start$;
begin
 if p_schema is distinct from ('business_'||replace(p_tenant::text,'-','')) or not exists(
  select 1 from platform_private.tenants t where t.id=p_tenant and t.runtime_schema=p_schema
 ) then raise exception 'PLATFORM_INVALID_BUSINESS_SCHEMA'; end if;
 select pg_get_functiondef(format('%I.booking_guard_phone_time_conflict()',p_schema)::regprocedure) into strict src;
 if position(new_guard in src)>0 then return; end if;
 if position('platform_private.booking_roster_lock_local_dates' in src)=0
  or length(src)-length(replace(src,old_guard,''))<>length(old_guard)
  or length(src)-length(replace(src,start_guard,''))<>length(start_guard)
 then raise exception 'ADMIN_PHONE_ROSTER_CLOCK_CONTRACT: %',p_schema; end if;
 execute replace(replace(src,old_guard,new_guard),start_guard,
  'if v_roster_enabled and new.roster_civil_date then v_phone:=false; end if;'||chr(10)||'  '||start_guard);
end $install$;
revoke all on function platform_private.install_admin_roster_phone_hold(uuid,text)
 from public,anon,authenticated,service_role;
do $existing$
declare t record;
begin
 for t in select id,runtime_schema from platform_private.tenants where runtime_schema is not null order by runtime_schema loop
  perform platform_private.install_admin_roster_phone_hold(t.id,t.runtime_schema);
 end loop;
end $existing$;
alter function public.platform_provision_business(uuid) rename to platform_provision_before_admin_roster_phone_hold;
revoke all on function public.platform_provision_before_admin_roster_phone_hold(uuid) from public,anon,authenticated,service_role;
create function public.platform_provision_business(p_tenant_id uuid)
returns void language plpgsql security definer set search_path='' as $provision$
declare s text;
begin
 perform public.platform_provision_before_admin_roster_phone_hold(p_tenant_id);
 select runtime_schema into strict s from platform_private.tenants where id=p_tenant_id;
 perform platform_private.install_admin_roster_phone_hold(p_tenant_id,s);
end $provision$;
revoke all on function public.platform_provision_business(uuid) from public,anon,authenticated;
grant execute on function public.platform_provision_business(uuid) to service_role;
notify pgrst,'reload schema';

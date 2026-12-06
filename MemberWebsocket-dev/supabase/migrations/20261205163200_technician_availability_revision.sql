-- Public booking reads use the tenant revision. Availability is written in the
-- control plane, so roster-only triggers cannot see saved shifts or leave.
-- Signal the already authorized tenant runtime in the same transaction.
create function platform_private.notify_technician_availability_revision()
returns trigger language plpgsql security invoker set search_path='' as $fn$
declare
 v_old_tenant uuid; v_new_tenant uuid; v_tenant uuid; v_schema name;
 v_seen text[]:=string_to_array(coalesce(current_setting('platform.technician_availability_sync_ids',true),''),',');
begin
 if tg_op<>'INSERT' and old.archived_at is null then v_old_tenant:=old.tenant_id;end if;
 if tg_op<>'DELETE' and new.archived_at is null then v_new_tenant:=new.tenant_id;end if;
 if v_old_tenant is null and v_new_tenant is null then return null;end if;
 if v_old_tenant is not null and v_old_tenant=v_new_tenant
    and old.technician_id=new.technician_id then
  if tg_table_name='technician_schedules' then
   if row(old.work_start_time,old.work_end_time,old.early_booking_minutes,
          old.booking_buffer_minutes,old.max_end_overrun_minutes)
      is not distinct from
      row(new.work_start_time,new.work_end_time,new.early_booking_minutes,
          new.booking_buffer_minutes,new.max_end_overrun_minutes)
   then return null;end if;
  elsif row(old.start_date,old.end_date) is not distinct from row(new.start_date,new.end_date)
   then return null; -- reason and source affect management, not booking availability
  end if;
 end if;

 -- One coarse event per audience and tenant for a whole save, including
 -- multi-date edits. Transaction-local settings roll back with the write.
 foreach v_tenant in array array[v_old_tenant,v_new_tenant] loop
  if v_tenant is null or v_tenant::text=any(v_seen) then continue;end if;
  select runtime_schema into v_schema from platform_private.tenants
   where id=v_tenant and runtime_schema=('business_'||replace(v_tenant::text,'-',''));
  if v_schema is null then continue; end if; -- removed/unprovisioned tenant; never fall back to public
  execute format('select %I.emit_realtime_invalidation($1,$2)',v_schema)
   using array['member','admin']::text[],'booking.technician.availability.changed'::text;
  v_seen:=array_append(v_seen,v_tenant::text);
  perform set_config('platform.technician_availability_sync_ids',array_to_string(v_seen,','),true);
 end loop;
 return null;
end $fn$;
revoke all on function platform_private.notify_technician_availability_revision() from public,anon,authenticated;
grant execute on function platform_private.notify_technician_availability_revision() to service_role;

create trigger technician_schedules_availability_revision
after insert or update or delete on platform_private.technician_schedules
for each row execute function platform_private.notify_technician_availability_revision();

create trigger technician_vacations_availability_revision
after insert or update or delete on platform_private.technician_vacations
for each row execute function platform_private.notify_technician_availability_revision();

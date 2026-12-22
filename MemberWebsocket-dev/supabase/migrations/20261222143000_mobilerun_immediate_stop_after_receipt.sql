-- TEST only: Jasper selected immediate shutdown after a confirmed last send.
-- Only the guarded worker may bypass the normal idle grace, and only for
-- the durable terminal receipt of this tenant under the current lease.
create function public.mobilerun_relay_stop_after_receipt(p_tenant uuid,p_lease uuid,p_finished uuid)
returns boolean language plpgsql security definer set search_path='' as $$
declare until_at timestamptz;
begin
 if p_tenant is null or p_lease is null or p_finished is null then return false;end if;
 -- Match existing stop/enqueue/acquire lock order. New work that arrives after
 -- this transaction commits stays queued until the managed phone is stopped.
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 select l.lease_until into until_at from platform_private.mobilerun_booking_relay_lanes l
 where l.tenant_id=p_tenant and l.phase='owned' and l.lease_id=p_lease
   and l.lease_until>clock_timestamp() for update;
 if not found then return false;end if;
 -- Keep the same lease-window proof as our verified warm continuation.
 if not exists(select 1 from platform_private.mobilerun_booking_relay_jobs j
   where j.id=p_finished and j.tenant_id=p_tenant and j.status='sent'
     and j.provider_task_id is not null and j.updated_at>=until_at-interval '45 seconds')
 then return false;end if;
 -- This is the existing global ordinary-stop eligibility predicate, not just
 -- the caller's shop or the pre-receipt snapshot. Deferred cancellations
 -- inserted by record_outcome and all active jobs must block shutdown.
 if exists(select 1 from platform_private.mobilerun_booking_relay_jobs j
   join platform_private.mobilerun_booking_relay_lanes l using(tenant_id)
   where j.status in ('submitting','running') or
     (l.enabled and j.status='queued' and platform_private.mobilerun_queue_disposition(j) is null))
 then return false;end if;
 update platform_private.mobilerun_booking_relay_lanes
 set phase='stopping' where tenant_id=p_tenant;
 return true;
end $$;
revoke all on function public.mobilerun_relay_stop_after_receipt(uuid,uuid,uuid)
 from public,anon,authenticated,service_role;
grant execute on function public.mobilerun_relay_stop_after_receipt(uuid,uuid,uuid) to service_role;
notify pgrst,'reload schema';

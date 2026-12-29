-- Candidate-only planning: no external work is dispatched by this function.
-- A queued scan is not authority to wake the shared phone. Recheck current
-- booking, selected destination, route epoch and settings before returning it.
create function platform_private.mobilerun_reply_next_due_tenant()
returns uuid language plpgsql set search_path='' as $$
declare scan platform_private.mobilerun_reply_scans;
begin
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 -- Existing sends and any active scan retain exclusive device priority.
 if exists(select 1 from platform_private.mobilerun_booking_relay_lanes where lease_until>clock_timestamp())
 or exists(select 1 from platform_private.mobilerun_reply_scans where status in('submitting','running'))
 or exists(select 1 from platform_private.mobilerun_booking_relay_jobs j
  join platform_private.mobilerun_booking_relay_lanes l using(tenant_id)
  where j.status in('submitting','running') or
  (l.enabled and j.status='queued' and platform_private.mobilerun_queue_disposition(j) is null))
 then return null;end if;
 perform platform_private.mobilerun_reply_plan_due();
 for scan in select * from platform_private.mobilerun_reply_scans
 where status='queued' order by created_at,id limit 20 for update loop
  if platform_private.mobilerun_reply_scan_scope(scan.id) is null then
   update platform_private.mobilerun_reply_scans set status='cancelled',updated_at=clock_timestamp()
    where id=scan.id;
   continue;
  end if;
  -- Existing ownership and transition gates are not overridden by
  -- reply checks. A different tenant's ready phone drains normally.
  if exists(select 1 from platform_private.mobilerun_booking_relay_lanes l
   where l.phase<>'off' and (l.tenant_id<>scan.tenant_id or l.phase<>'owned')) then return null;end if;
  return scan.tenant_id;
 end loop;
 return null;
end $$;
revoke all on function platform_private.mobilerun_reply_next_due_tenant() from public,anon,authenticated,service_role;

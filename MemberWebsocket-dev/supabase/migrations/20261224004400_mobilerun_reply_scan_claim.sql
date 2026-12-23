-- TEST only. Internal scan claim and provider-task binding. No scheduler or
-- external call is enabled by this change; normal dispatch retains priority.
alter table platform_private.mobilerun_reply_scans add column claim_lease uuid;

create function platform_private.mobilerun_reply_claim(p_tenant uuid,p_lease uuid)
returns jsonb language plpgsql set search_path='' as $fn$
declare scan platform_private.mobilerun_reply_scans; scope jsonb;
begin
 if p_tenant is null or p_lease is null then return null;end if;
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 perform 1 from platform_private.mobilerun_booking_relay_lanes
 where tenant_id=p_tenant and enabled and phase='owned' and lease_id=p_lease
 and lease_until>clock_timestamp() for update;
 if not found then return null;end if;
 if exists(select 1 from platform_private.mobilerun_reply_scans where status in('submitting','running'))
 or exists(select 1 from platform_private.mobilerun_booking_relay_jobs j
 join platform_private.mobilerun_booking_relay_lanes l using(tenant_id)
 where j.status in('submitting','running') or
 (l.enabled and j.status='queued' and platform_private.mobilerun_queue_disposition(j) is null))
 then return null;end if;
 for scan in select * from platform_private.mobilerun_reply_scans
 where tenant_id=p_tenant and status='queued' order by created_at,id limit 20 for update
 loop
  scope:=platform_private.mobilerun_reply_scan_scope(scan.id);
  if scope is null then
   update platform_private.mobilerun_reply_scans set status='cancelled',updated_at=clock_timestamp() where id=scan.id;
   continue;
  end if;
  if not exists(select 1 from platform_private.mobilerun_booking_relay_lanes
   where tenant_id=p_tenant and lease_id=p_lease and lease_until>clock_timestamp()) then return null;end if;
  update platform_private.mobilerun_reply_scans set status='submitting',claim_lease=p_lease,updated_at=clock_timestamp() where id=scan.id;
  return scope||jsonb_build_object('id',scan.id,'dispatchLease',p_lease);
 end loop;
 return null;
end $fn$;
revoke all on function platform_private.mobilerun_reply_claim(uuid,uuid) from public,anon,authenticated,service_role;

-- Only the live owner can attach a provider task to a previously claimed scan.
-- Even if the original is revoked while the external request is in flight, we
-- must retain the task binding for safe reconciliation; result handling checks
-- the current scope again, and never revives a canceled booking.
create function platform_private.mobilerun_reply_bind_task(p_tenant uuid,p_lease uuid,p_scan uuid,p_task text)
returns boolean language plpgsql set search_path='' as $fn$
begin
 if p_tenant is null or p_lease is null or p_scan is null or coalesce(p_task,'') !~ '^[A-Za-z0-9-]{1,100}$' then return false;end if;
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 perform 1 from platform_private.mobilerun_booking_relay_lanes
 where tenant_id=p_tenant and phase='owned' and lease_id=p_lease and lease_until>clock_timestamp() for update;
 if not found then return false;end if;
 update platform_private.mobilerun_reply_scans set status='running',provider_task_id=p_task,updated_at=clock_timestamp()
 where id=p_scan and tenant_id=p_tenant and status='submitting' and claim_lease=p_lease
 and not exists(select 1 from platform_private.mobilerun_reply_scans where provider_task_id=p_task)
 and not exists(select 1 from platform_private.mobilerun_booking_relay_jobs where provider_task_id=p_task);
 return found;
end $fn$;
revoke all on function platform_private.mobilerun_reply_bind_task(uuid,uuid,uuid,text) from public,anon,authenticated,service_role;

-- Recheck a live, leased exact scan scope immediately before a provider read.
-- A claim or stale scheduler hint is not authorization.  This private fence
-- does not submit a task and grants no access to booking mutation.
create function platform_private.mobilerun_reply_authorize_scope(
 p_tenant uuid,p_lease uuid,p_scan uuid,p_task text,p_chat text,p_refs uuid[]
) returns boolean language plpgsql set search_path='' as $$
declare scan platform_private.mobilerun_reply_scans; scope jsonb; refs uuid[];
begin
 if p_tenant is null or p_lease is null or p_scan is null or p_chat is null
 or p_refs is null or cardinality(p_refs) not between 1 and 20
 or array_position(p_refs,null) is not null
 or cardinality(p_refs)<>(select count(distinct r) from unnest(p_refs) r)
 or (p_task is not null and p_task !~ '^[A-Za-z0-9-]{1,100}$') then return false;end if;
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 perform 1 from platform_private.mobilerun_booking_relay_lanes
 where tenant_id=p_tenant and enabled and phase='owned' and lease_id=p_lease
 and lease_until>clock_timestamp() for update;
 if not found then return false;end if;
 select * into scan from platform_private.mobilerun_reply_scans
 where id=p_scan and tenant_id=p_tenant for update;
 if not found then return false;end if;
 if p_task is null then
  if scan.status<>'submitting' or scan.claim_lease is distinct from p_lease
  or scan.provider_task_id is not null
  or exists(select 1 from platform_private.mobilerun_booking_relay_jobs j
   join platform_private.mobilerun_booking_relay_lanes l using(tenant_id)
   where j.status in('submitting','running') or
   (l.enabled and j.status='queued' and platform_private.mobilerun_queue_disposition(j) is null))
  then return false;end if;
 elsif scan.status<>'running' or scan.provider_task_id is distinct from p_task then return false;
 end if;
 scope:=platform_private.mobilerun_reply_scan_scope(p_scan);
 if scope is null or scope->>'chat' is distinct from p_chat then return false;end if;
 select array_agg(value::uuid) into refs from jsonb_array_elements_text(scope->'references');
 if refs is null or not (p_refs<@refs and refs<@p_refs) then return false;end if;
 return exists(select 1 from platform_private.mobilerun_booking_relay_lanes
  where tenant_id=p_tenant and lease_id=p_lease and lease_until>clock_timestamp());
end $$;
revoke all on function platform_private.mobilerun_reply_authorize_scope(uuid,uuid,uuid,text,text,uuid[]) from public,anon,authenticated,service_role;

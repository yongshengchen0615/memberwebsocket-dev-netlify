-- TEST-only. Reuse the existing authorized claim path after a confirmed
-- receipt under the same device lease, without bypassing global tenant FIFO.
-- Global queue fence before lane lock matches enqueue/acquire/stop ordering.
create function public.mobilerun_relay_claim_warm(p_tenant uuid,p_lease uuid,p_finished uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare next_tenant uuid; until_at timestamptz;
begin
 if p_tenant is null or p_lease is null or p_finished is null then return null;end if;
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 select l.lease_until into until_at from platform_private.mobilerun_booking_relay_lanes l
 where l.tenant_id=p_tenant and l.enabled and l.phase='owned' and l.lease_id=p_lease
  and l.lease_until>clock_timestamp() for update;
 if not found then return null;end if;
 -- A durable successful provider outcome from this lease, never an unknown
 -- submission or a historical receipt from another shop or prior lease.
 if not exists(select 1 from platform_private.mobilerun_booking_relay_jobs j
  where j.id=p_finished and j.tenant_id=p_tenant and j.status='sent'
    and j.provider_task_id is not null and j.updated_at>=until_at-interval '45 seconds')
 then return null;end if;
 if exists(select 1 from platform_private.mobilerun_booking_relay_jobs j
   where j.status in ('submitting','running')) then return null;end if;
 -- Exactly the scheduler's current global ordering. If another shop is
 -- older, release this lease and let the normal scheduler hand it over.
 select j.tenant_id into next_tenant from platform_private.mobilerun_booking_relay_jobs j
  join platform_private.mobilerun_booking_relay_lanes l using(tenant_id)
  where l.enabled and j.status='queued' and platform_private.mobilerun_queue_disposition(j) is null
  order by j.created_at,j.id limit 1;
 if next_tenant is distinct from p_tenant then return null;end if;
 return public.mobilerun_relay_worker(p_tenant,'claim',p_lease,null,null);
end $$;
revoke all on function public.mobilerun_relay_claim_warm(uuid,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.mobilerun_relay_claim_warm(uuid,uuid,uuid) to service_role;
notify pgrst,'reload schema';

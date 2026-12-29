-- Scheduler hints never grant a lease; resolve receipt callbacks by task ID only.
create index mobilerun_relay_shared_queue_order
 on platform_private.mobilerun_booking_relay_jobs(created_at,id) include (tenant_id) where status='queued';

create function public.mobilerun_relay_next_tenant()
returns uuid language plpgsql security definer set search_path='' as $$
declare owners uuid[]; active uuid[]; owner_phase text; candidate uuid;
begin
 if exists(select 1 from platform_private.mobilerun_booking_relay_lanes where lease_until>clock_timestamp()) then return null;end if;
 select array(select tenant_id from platform_private.mobilerun_booking_relay_lanes where phase<>'off' limit 2) into owners;
 select array(select tenant_id from platform_private.mobilerun_booking_relay_jobs where status in ('submitting','running') limit 2) into active;
 if cardinality(owners)>1 or cardinality(active)>1 then return null;end if;
 if owners[1] is not null then
  select phase into owner_phase from platform_private.mobilerun_booking_relay_lanes where tenant_id=owners[1];
  if owner_phase='review' or (active[1] is not null and active[1]<>owners[1]) then return null;end if;
  if owner_phase in ('starting','stopping') then return owners[1];end if;
 end if;
 if active[1] is not null then return active[1];end if;
 select j.tenant_id into candidate from platform_private.mobilerun_booking_relay_jobs j
 join platform_private.mobilerun_booking_relay_lanes l using(tenant_id)
 where l.enabled and j.status='queued' order by j.created_at,j.id limit 1;
 return coalesce(candidate,owners[1]);
end $$;

create function public.mobilerun_relay_webhook_wake_task(p_task text)
returns boolean language plpgsql security definer set search_path='' as $$
begin
 if p_task is null or p_task !~ '^[a-zA-Z0-9-]{1,100}$' then return false;end if;
 update platform_private.mobilerun_booking_relay_jobs
 set webhook_seen=true where provider_task_id=p_task and status='running' and not webhook_seen;
 return found;
end $$;
revoke all on function public.mobilerun_relay_next_tenant(),public.mobilerun_relay_webhook_wake_task(text) from public,anon,authenticated;
grant execute on function public.mobilerun_relay_next_tenant(),public.mobilerun_relay_webhook_wake_task(text) to service_role;

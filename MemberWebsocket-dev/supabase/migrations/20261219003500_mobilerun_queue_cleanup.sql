-- The scheduler and device transitions share the same decision. A revoked route
-- does not boot or keep a phone on; a missing contact grant is retained for review.
create function platform_private.mobilerun_queue_disposition(
 job platform_private.mobilerun_booking_relay_jobs
) returns text language plpgsql set search_path='' as $$
begin
 if job.tenant_id is not distinct from public.mobilerun_relay_test_tenant() then return null;end if;
 if job.destination_id is null or job.route_mode is distinct from 'dedicated'
  or not exists(select 1 from platform_private.tenants t where t.id=job.tenant_id
   and t.runtime_schema='business_'||replace(job.tenant_id::text,'-','')
   and platform_private.mobilerun_relay_event_tenant(t.runtime_schema::name)=job.tenant_id)
  or not platform_private.mobilerun_destination_is_current(job.tenant_id,job.route_epoch,job.destination_id)
 then return 'route_revoked';end if;
 if not platform_private.mobilerun_current_contact_grant(
  job.tenant_id,job.destination_id,job.route_epoch,job.booking_id,job.created_at
 ) then return 'uncertain';end if;
 return null;
end $$;
revoke all on function platform_private.mobilerun_queue_disposition(platform_private.mobilerun_booking_relay_jobs)
 from public,anon,authenticated,service_role;

create function platform_private.mobilerun_cleanup_queued()
returns void language plpgsql set search_path='' as $$
begin
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 with classified as materialized (
  select j.id,platform_private.mobilerun_queue_disposition(j) as reason
  from platform_private.mobilerun_booking_relay_jobs j where j.status='queued'
   and j.tenant_id is distinct from public.mobilerun_relay_test_tenant()
 ), blocked as (
  select id,reason from classified where reason is not null limit 100
 )
 update platform_private.mobilerun_booking_relay_jobs j
 set status=case when blocked.reason='route_revoked' then 'cancelled' else 'review' end,
  failure_reason=blocked.reason,updated_at=clock_timestamp()
 from blocked where j.id=blocked.id and j.status='queued';
end $$;
revoke all on function platform_private.mobilerun_cleanup_queued() from public,anon,authenticated,service_role;

create or replace function platform_private.mobilerun_relay_reserve_start(p_tenant uuid,p_lease uuid)
returns boolean language plpgsql set search_path='' as $$
begin
 perform 1 from platform_private.mobilerun_booking_relay_lanes
 where tenant_id=p_tenant and enabled and phase='off' and lease_id=p_lease
  and lease_until>clock_timestamp() for update;
 if not found then return false;end if;
 if not exists(select 1 from platform_private.mobilerun_booking_relay_jobs j
  where j.tenant_id=p_tenant and j.status='queued' and platform_private.mobilerun_queue_disposition(j) is null) then return false;end if;
 update platform_private.mobilerun_booking_relay_lanes
 set phase='starting',idle_since=null where tenant_id=p_tenant;
 return true;
end $$;

create or replace function platform_private.mobilerun_relay_mark_idle(p_tenant uuid,p_lease uuid)
returns boolean language plpgsql set search_path='' as $$
begin
 perform 1 from platform_private.mobilerun_booking_relay_lanes
 where tenant_id=p_tenant and phase='owned' and lease_id=p_lease
  and lease_until>clock_timestamp() for update;
 if not found then return false;end if;
 if exists(select 1 from platform_private.mobilerun_booking_relay_jobs j
  where j.tenant_id=p_tenant and (j.status in ('submitting','running') or (j.status='queued' and platform_private.mobilerun_queue_disposition(j) is null))) then return false;end if;
 update platform_private.mobilerun_booking_relay_lanes
 set idle_since=coalesce(idle_since,clock_timestamp()) where tenant_id=p_tenant;
 return true;
end $$;

create or replace function platform_private.mobilerun_relay_claim(p_tenant uuid,p_lease uuid)
returns uuid language plpgsql set search_path='' as $$
declare claimed uuid;
begin
 perform 1 from platform_private.mobilerun_booking_relay_lanes
 where tenant_id=p_tenant and enabled and phase='owned'
   and lease_id=p_lease and lease_until>clock_timestamp() for update;
 if not found then return null;end if;
 if exists(select 1 from platform_private.mobilerun_booking_relay_jobs j
   where j.tenant_id=p_tenant and j.status in ('submitting','running'))then return null;end if;
 update platform_private.mobilerun_booking_relay_jobs j
 set status='submitting',updated_at=clock_timestamp()
 where j.id=(select q.id from platform_private.mobilerun_booking_relay_jobs q
  where q.tenant_id=p_tenant and q.status='queued' and platform_private.mobilerun_queue_disposition(q) is null order by q.created_at,q.id limit 1 for update)
 returning j.id into claimed;
 return claimed;
end $$;

create or replace function platform_private.mobilerun_relay_reserve_stop(p_tenant uuid,p_lease uuid)
returns boolean language plpgsql set search_path='' as $$
begin
 perform pg_catalog.pg_advisory_xact_lock(1936588913, 1);
 perform 1 from platform_private.mobilerun_booking_relay_lanes
 where tenant_id=p_tenant and phase='owned' and lease_id=p_lease
   and lease_until>clock_timestamp() and idle_since<=clock_timestamp()-interval '12 seconds' for update;
 if not found then return false;end if;
 if exists(select 1 from platform_private.mobilerun_booking_relay_jobs j
  join platform_private.mobilerun_booking_relay_lanes l using(tenant_id)
  where j.status in ('submitting','running') or (l.enabled and j.status='queued' and platform_private.mobilerun_queue_disposition(j) is null))then return false;end if;
 update platform_private.mobilerun_booking_relay_lanes set phase='stopping' where tenant_id=p_tenant;
 return true;
end $$;

create or replace function platform_private.mobilerun_relay_acquire(p_tenant uuid)
returns uuid language plpgsql set search_path='' as $$
declare
 owners uuid[];
 owner_phase text;
 result uuid;
 target platform_private.mobilerun_booking_relay_lanes%rowtype;
begin
 perform pg_catalog.pg_advisory_xact_lock(1936588913, 1);
 if exists(select 1 from platform_private.mobilerun_booking_relay_lanes where lease_until>clock_timestamp())
  or exists(select 1 from platform_private.mobilerun_booking_relay_jobs
   where tenant_id<>p_tenant and status in ('submitting','running')) then return null;end if;
 select * into target from platform_private.mobilerun_booking_relay_lanes where tenant_id=p_tenant and (
  enabled or phase<>'off' or exists(select 1 from platform_private.mobilerun_booking_relay_jobs
   where tenant_id=p_tenant and status in ('submitting','running'))) for update;
 if not found then return null;end if;
 select array(select tenant_id from platform_private.mobilerun_booking_relay_lanes where phase<>'off' limit 2) into owners;
 if cardinality(owners)>1 then return null;end if;
 if owners[1] is not null and owners[1]<>p_tenant then
  select phase into owner_phase from platform_private.mobilerun_booking_relay_lanes where tenant_id=owners[1];
  if owner_phase<>'owned' or not target.enabled or not exists(
   select 1 from platform_private.mobilerun_booking_relay_jobs j where j.tenant_id=p_tenant and j.status='queued' and platform_private.mobilerun_queue_disposition(j) is null
  ) then return null;end if;
  update platform_private.mobilerun_booking_relay_lanes set phase='off',lease_id=null,lease_until=null,idle_since=null
   where tenant_id=owners[1];
  target.phase:='owned';
 end if;
 update platform_private.mobilerun_booking_relay_lanes set phase=target.phase,
  lease_id=gen_random_uuid(),lease_until=clock_timestamp()+interval '45 seconds'
 where tenant_id=p_tenant returning lease_id into result;
 return result;
end $$;

create or replace function public.mobilerun_relay_worker(p_tenant uuid,p_action text,p_lease uuid default null,
 p_job uuid default null,p_value text default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
 lane platform_private.mobilerun_booking_relay_lanes%rowtype;
 active platform_private.mobilerun_booking_relay_jobs%rowtype;
 matched boolean;
 queued integer;
 new_id uuid;
begin
 if p_tenant is null then return null;end if;
 if p_action='acquire' then return to_jsonb(platform_private.mobilerun_relay_acquire(p_tenant));end if;
 if p_lease is null then return null;end if;
 if p_action='reserve_stop' then
   return to_jsonb(platform_private.mobilerun_relay_reserve_stop(p_tenant,p_lease));
 end if;
 select * into lane from platform_private.mobilerun_booking_relay_lanes
 where tenant_id=p_tenant and lease_id=p_lease and lease_until>clock_timestamp() for update;
 if not found then return null;end if;
 case p_action
 when 'snapshot' then
   select count(*)::int into queued from platform_private.mobilerun_booking_relay_jobs j
   where j.tenant_id=p_tenant and j.status='queued' and platform_private.mobilerun_queue_disposition(j) is null;
   select * into active from platform_private.mobilerun_booking_relay_jobs
   where tenant_id=p_tenant and status in ('submitting','running');
   return jsonb_build_object('phase',lane.phase,'enabled',lane.enabled,'queued',queued,
    'idleGraceElapsed',coalesce(lane.idle_since<=clock_timestamp()-interval '12 seconds',false),
    'active',case when active.id is not null then jsonb_build_object('id',active.id,'state',active.status,
     'destination',coalesce(active.chat_name,'櫃檯通知(測試)'),
     'taskId',active.provider_task_id,'expired',active.updated_at<clock_timestamp()-interval '3 minutes',
     'checkDue',active.webhook_seen or active.updated_at<clock_timestamp()-interval '3 minutes') end);
 when 'resume' then
   return to_jsonb(platform_private.mobilerun_relay_reserve_start(p_tenant,p_lease));
 when 'claim' then
   new_id:=platform_private.mobilerun_relay_claim(p_tenant,p_lease);
   select * into active from platform_private.mobilerun_booking_relay_jobs where id=new_id and tenant_id=p_tenant;
   if not found then return null;end if;
   return jsonb_build_object('id',active.id,'bookingId',active.booking_id,'bookingVersion',active.booking_version,'eventKind',active.event_kind,
    'destination',coalesce(active.chat_name,'櫃檯通知(測試)'));
 when 'record_task' then
   update platform_private.mobilerun_booking_relay_jobs set status='running',provider_task_id=p_value,updated_at=clock_timestamp()
   where tenant_id=p_tenant and id=p_job and status='submitting' and p_value ~ '^[a-zA-Z0-9-]{1,100}$';
   matched:=found;
 when 'finish' then
   update platform_private.mobilerun_booking_relay_jobs set status=p_value,updated_at=clock_timestamp()
   where tenant_id=p_tenant and id=p_job and ((status='running' and p_value in ('sent','review')) or
      (status='submitting' and p_value in ('review','cancelled')));
   matched:=found;
 when 'mark_idle' then
   return to_jsonb(platform_private.mobilerun_relay_mark_idle(p_tenant,p_lease));
 when 'reconcile' then
   return to_jsonb(platform_private.mobilerun_relay_reconcile_device(p_tenant,p_lease,p_value));
 when 'release' then
   update platform_private.mobilerun_booking_relay_lanes set lease_id=null,lease_until=null where tenant_id=p_tenant;
   matched:=found;
 else
   return null;
 end case;
 return to_jsonb(matched);
end $$;

create or replace function public.mobilerun_relay_next_tenant()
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
 where l.enabled and j.status='queued' and platform_private.mobilerun_queue_disposition(j) is null order by j.created_at,j.id limit 1;
 return coalesce(candidate,owners[1]);
end $$;

create or replace function platform_private.mobilerun_relay_tick_when_needed()
returns void language plpgsql security definer set search_path='' as $$
declare worker_secret text;
begin
 perform platform_private.mobilerun_cleanup_queued();
 if public.mobilerun_relay_next_tenant() is null then return;end if;
 select decrypted_secret into worker_secret from vault.decrypted_secrets where name='mobilerun_relay_worker_secret';
 if worker_secret is null then return;end if;
 perform net.http_post(
  url:='https://bmwhojszsnxliekkhrka.supabase.co/functions/v1/mobilerun-booking-relay',
  body:='{}'::jsonb,
  headers:=jsonb_build_object('content-type','application/json','x-relay-worker',worker_secret),
  timeout_milliseconds:=35000
 );
end $$;

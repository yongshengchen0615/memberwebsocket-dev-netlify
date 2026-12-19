-- Observe enqueue-to-atomic-claim time using the same database clock.
-- No added query, permission, state transition or persisted data.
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
    'destination',coalesce(active.chat_name,'櫃檯通知(測試)'),
    'queueElapsedMs',case when active.updated_at>=active.created_at then
     floor(extract(epoch from active.updated_at-active.created_at)*1000)::bigint end);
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

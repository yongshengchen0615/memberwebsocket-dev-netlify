-- TEST only. A finished provider operation is not proof of delivery.
-- Keep the original job, task, charge reservation and any per-room credit.
alter table platform_private.mobilerun_booking_relay_jobs
 add column review_terminal_status text,
 add column review_lease uuid,
 add column review_device_cycle uuid,
 add column review_cancel_version timestamptz,
 add constraint mobilerun_review_proof_complete check (
  (review_terminal_status is null and review_lease is null and review_device_cycle is null)
  or (review_terminal_status is not null and review_terminal_status in ('completed','failed','cancelled')
   and review_lease is not null and review_device_cycle is not null and provider_task_id is not null)
 );
create index mobilerun_review_origin_lease on platform_private.mobilerun_booking_relay_jobs(review_lease)
 where review_lease is not null and status='review';

-- Only the worker which inspected the exact task on the configured device
-- may attest its terminal status. Keep the usual review trigger and outcome
-- effects. Never expose a gap between durable quarantine and the stop fence.
create function public.mobilerun_relay_quarantine_terminal(
 p_tenant uuid,p_lease uuid,p_job uuid,p_task text,p_terminal_status text
) returns boolean language plpgsql security definer set search_path='' as $$
declare
 cycle_id uuid;
 job platform_private.mobilerun_booking_relay_jobs;
 cancel_version timestamptz;
begin
 if p_terminal_status is null or p_terminal_status not in ('completed','failed','cancelled')
  or nullif(btrim(p_task),'') is null then return false;end if;
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 perform 1 from platform_private.mobilerun_booking_relay_lanes
  where tenant_id=p_tenant and phase in ('owned','off') and lease_id=p_lease and lease_until>clock_timestamp() for update;
 if not found then return false;end if;
 select * into job from platform_private.mobilerun_booking_relay_jobs
  where tenant_id=p_tenant and id=p_job and status='running' and provider_task_id=p_task for update;
 if not found then return false;end if;

 select phone_cycle into cycle_id from platform_private.mobilerun_reply_runtime where singleton for update;
 if job.event_kind='created' then
  select (deferred_cancel->>'version')::timestamptz into cancel_version
   from platform_private.mobilerun_dispatch_events
   where tenant_id=p_tenant and booking_id=job.booking_id and event_kind='cancelled';
 end if;
 if public.mobilerun_relay_record_outcome(p_tenant,p_lease,p_job,'review','uncertain') is not true
 then return false;end if;
 -- Missing cycle identity leaves a manual review with the original stop block.
 if cycle_id is null then return true;end if;
 update platform_private.mobilerun_booking_relay_jobs
  set review_terminal_status=p_terminal_status,review_lease=p_lease,review_device_cycle=cycle_id,
   review_cancel_version=coalesce((job.pending_room_cancel->>'version')::timestamptz,cancel_version),
   stop_review_pending=false
  where tenant_id=p_tenant and id=p_job and status='review' and failure_reason='uncertain'
   and provider_task_id=p_task and stop_review_pending;
 if not found then raise exception 'MOBILERUN_TERMINAL_REVIEW_NOT_RECORDED';end if;
 return true;
end $$;
revoke all on function public.mobilerun_relay_quarantine_terminal(uuid,uuid,uuid,text,text) from public,anon,authenticated;
grant execute on function public.mobilerun_relay_quarantine_terminal(uuid,uuid,uuid,text,text) to service_role;

-- The cancellation tombstone already holds the booking identity. Keep its
-- version for review if it arrived AFTER quarantine, without copying message
-- bodies, enqueueing a second task or taking another unit of quota.
do $patch$
declare d text;
 anchor constant text:=$old$values(p_tenant,p_booking,'cancelled') on conflict do nothing;
  if not found then return false;end if;$old$;
 extra constant text:=$new$
  update platform_private.mobilerun_booking_relay_jobs
   set review_cancel_version=p_version
   where tenant_id=p_tenant and booking_id=p_booking and event_kind='created'
    and acceptance_only=p_acceptance and status='review' and review_terminal_status is not null
    and review_cancel_version is null;$new$;
begin
 d:=pg_get_functiondef('platform_private.mobilerun_relay_enqueue_snapshot(uuid,uuid,timestamptz,text,jsonb,boolean)'::regprocedure);
 if length(d)-length(replace(d,anchor,''))<>length(anchor) then raise exception 'MOBILERUN_REVIEW_EVENT_DRIFT';end if;
 execute replace(d,anchor,anchor||extra);
end $patch$;

-- All callers have already checked their own live lease under the global
-- fence. An originating lease must end before a subsequent tick can stop.
-- An external ready cycle is released without a stop by the existing caller.
create or replace function platform_private.mobilerun_relay_stop_blocked()
returns boolean language sql volatile set search_path='' as $$
 select exists(select 1 from platform_private.mobilerun_booking_relay_jobs where stop_review_pending)
 or exists(select 1 from platform_private.mobilerun_booking_relay_lanes
   where lease_until>clock_timestamp() offset 1)
 or exists(select 1 from platform_private.mobilerun_booking_relay_jobs j
   join platform_private.mobilerun_booking_relay_lanes l on j.review_lease=l.lease_id
   where j.status='review' and j.review_lease is not null and l.lease_until>clock_timestamp())
 or (exists(select 1 from platform_private.mobilerun_booking_relay_jobs where status='review' and review_lease is not null)
   and not exists(select 1 from platform_private.mobilerun_reply_runtime where singleton and phone_cycle is not null))
 or exists(select 1 from platform_private.mobilerun_booking_relay_jobs j
  join platform_private.mobilerun_booking_relay_lanes l using(tenant_id)
  where j.status in ('submitting','running') or
   (l.enabled and j.status='queued' and platform_private.mobilerun_queue_disposition(j) is null))
 or exists(select 1 from platform_private.mobilerun_reply_scans where status in ('submitting','running'))
 or platform_private.mobilerun_reply_plan_warm()
$$;

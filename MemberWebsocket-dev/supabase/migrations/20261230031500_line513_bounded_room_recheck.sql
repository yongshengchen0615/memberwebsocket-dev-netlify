-- #513. Only a failed, bound read may be requested once by a DB operator.
-- It grants no new delivery, booking or recipient authority. Normal dispatch,
-- device ownership, routing, cancellation checks and outbox remain mandatory.
create table platform_private.mobilerun_llm_room_requests(
 batch_id uuid primary key references platform_private.mobilerun_llm_backend_scans(id) on delete cascade,
 revision uuid not null, requested_at timestamptz not null default clock_timestamp(),
 phone_cycle uuid unique
);
alter table platform_private.mobilerun_llm_room_requests enable row level security;
revoke all on platform_private.mobilerun_llm_room_requests from public,anon,authenticated,service_role;
create index mobilerun_llm_room_request_pending on platform_private.mobilerun_llm_room_requests(requested_at)
 where phone_cycle is null;

-- Retry markers are server-only, expire at the end of this boot and apply
-- only to jobs from the failed group. An ambiguous submit is never retried.
alter table platform_private.mobilerun_llm_backend_scans add column split_size smallint
 check(split_size is null or (split_size in (1,2) and status='discarded' and room_scan_id is not null));

create function platform_private.mobilerun_llm_requested_room(p_device uuid,p_tenant uuid)
returns uuid language sql volatile set search_path='' as $$
 select x.batch_id
 from platform_private.mobilerun_llm_room_requests x
 join platform_private.mobilerun_llm_backend_scans lead on lead.id=x.batch_id and lead.room_scan_id=x.batch_id
 join platform_private.mobilerun_llm_hourly_policy p on p.singleton and p.enabled and p.revision=x.revision
 where x.phone_cycle is null and x.requested_at>clock_timestamp()-interval '2 minutes'
 and (p_device is null or lead.device_id=p_device) and (p_tenant is null or lead.tenant_id=p_tenant)
 and lead.navigation_task_id is not null and lead.status='discarded'
 and platform_private.mobilerun_llm_boot_candidate(lead.device_id,lead.tenant_id)=lead.tenant_id
 and platform_private.mobilerun_llm_recovery_candidate(lead.device_id,lead.tenant_id) is null
 and exists(
  select 1 from platform_private.mobilerun_llm_backend_scans s
  join platform_private.mobilerun_booking_relay_jobs j on j.id=s.job_id and j.tenant_id=s.tenant_id
  join platform_private.mobilerun_llm_backend_original_receipts r on r.job_id=j.id and r.reference=s.reference
  where s.room_scan_id=x.batch_id and s.tenant_id=lead.tenant_id and s.device_id=lead.device_id
  and s.route_identity_id=lead.route_identity_id and s.status='discarded'
  and s.created_at<=clock_timestamp()-interval '5 minutes'
  and not exists(select 1 from platform_private.mobilerun_llm_backend_scans newer
   where newer.job_id=s.job_id and newer.created_at>s.created_at)
  and j.event_kind='created' and j.status='sent' and r.sealed_at is not null
  and r.provider_task_id=j.provider_task_id and r.terminal_task_id=j.provider_task_id
  and r.route_identity_id=s.route_identity_id and r.expires_at>clock_timestamp()+interval '2 minutes'
  and platform_private.mobilerun_llm_source_current_route(j,s.device_id,null)=s.route_identity_id
  and platform_private.mobilerun_llm_configured_source_matches(r.reference,j.tenant_id,j.booking_id,j.destination_id,j.route_epoch,j.chat_name,j.booking_version)
 )
 order by x.requested_at limit 1
$$;
revoke all on function platform_private.mobilerun_llm_requested_room(uuid,uuid)
 from public,anon,authenticated,service_role;

create function platform_private.mobilerun_llm_request_room(p_tenant uuid,p_batch uuid)
returns boolean language plpgsql security invoker set search_path='' as $$
begin
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 if p_batch is null or p_tenant is null
 or exists(select 1 from platform_private.mobilerun_booking_relay_lanes where phase<>'off' or lease_until>clock_timestamp())
 or exists(select 1 from platform_private.mobilerun_booking_relay_jobs where status in ('queued','submitting','running'))
 or exists(select 1 from platform_private.mobilerun_llm_room_requests
  where phone_cycle is null and requested_at>clock_timestamp()-interval '2 minutes') then return false;end if;
 insert into platform_private.mobilerun_llm_room_requests(batch_id,revision)
 select s.id,p.revision from platform_private.mobilerun_llm_backend_scans s
 join platform_private.mobilerun_llm_hourly_policy p on p.singleton and p.enabled
 where s.id=p_batch and s.tenant_id=p_tenant and s.room_scan_id=s.id and s.status='discarded'
 and s.navigation_task_id is not null on conflict do nothing;
 if not found then return false;end if;
 if platform_private.mobilerun_llm_requested_room(null,p_tenant) is distinct from p_batch then raise no_data_found;end if;
 return true;
exception when no_data_found then return false;
end $$;
revoke all on function platform_private.mobilerun_llm_request_room(uuid,uuid)
 from public,anon,authenticated,service_role;

create function platform_private.mobilerun_llm_retry_parent(p_job uuid)
returns uuid language sql volatile set search_path='' as $$
 select s.room_scan_id from platform_private.mobilerun_llm_backend_scans s
 join platform_private.mobilerun_reply_runtime u on u.singleton and u.cycle_managed and u.phone_cycle is not null
  and u.cycle_tenant=s.tenant_id and s.created_at>=u.cycle_started_at
 where s.job_id=p_job and s.split_size is not null order by s.created_at desc limit 1
$$;
revoke all on function platform_private.mobilerun_llm_retry_parent(uuid)
 from public,anon,authenticated,service_role;

create or replace function platform_private.mobilerun_llm_scan_blocked(p_tenant uuid,p_job uuid)
returns boolean language sql volatile set search_path='' as $$
 select exists(
  select 1 from platform_private.mobilerun_llm_room_requests x
  join platform_private.mobilerun_reply_runtime u on u.singleton and u.cycle_managed and u.phone_cycle=x.phone_cycle
  where not exists(
   select 1 from platform_private.mobilerun_llm_backend_scans member
   where member.room_scan_id=x.batch_id and member.job_id=p_job and member.tenant_id=p_tenant
    and member.status='discarded' and not exists(
     select 1 from platform_private.mobilerun_llm_backend_scans newer where newer.job_id=p_job
      and newer.created_at>member.created_at and newer.created_at<u.cycle_started_at))
 ) or exists(
  select 1 from platform_private.mobilerun_llm_backend_scans prior
  left join platform_private.mobilerun_reply_runtime u
   on u.singleton and u.cycle_managed and u.phone_cycle is not null
  where prior.job_id=p_job
  and not coalesce(prior.split_size is not null and prior.created_at>=u.cycle_started_at and u.cycle_tenant=p_tenant,false)
  and (
   prior.created_at>=u.cycle_started_at
   or (prior.created_at>clock_timestamp()-interval '5 minutes' and (
     prior.status not in ('discarded','completed') or not exists(
      select 1 from platform_private.mobilerun_booking_relay_jobs sent
      where sent.tenant_id=p_tenant and sent.tenant_id=u.cycle_tenant
       and sent.updated_at>=u.cycle_started_at and sent.status='sent'
       and sent.event_kind in ('created','cancelled') and sent.provider_task_id is not null
     )
   ))
  )
 )
$$;
revoke all on function platform_private.mobilerun_llm_scan_blocked(uuid,uuid)
 from public,anon,authenticated,service_role;

create or replace function platform_private.mobilerun_llm_claim_room(p_tenant uuid,p_lease uuid,p_device uuid)
returns uuid language plpgsql set search_path='' as $$
declare first_id uuid; leader uuid; parent uuid; siblings integer:=2;
begin
 -- Reuse the existing shared-device lock, priority, route and #516 rules.
 first_id:=(platform_private.mobilerun_llm_scan_claim(p_tenant,p_lease,p_device)->>'scanId')::uuid;
 if first_id is null then return null;end if;
 update platform_private.mobilerun_llm_backend_scans set room_scan_id=id where id=first_id
  returning platform_private.mobilerun_llm_retry_parent(job_id) into parent;
 if parent is not null then
  select split_size-1 into strict siblings from platform_private.mobilerun_llm_backend_scans where id=parent;
 end if;
 insert into platform_private.mobilerun_llm_backend_scans
  (tenant_id,job_id,route_identity_id,reference,device_id,claim_lease,expires_at,room_scan_id)
 select p_tenant,j.id,r.route_identity_id,r.reference,p_device,p_lease,
  least(r.expires_at,clock_timestamp()+interval '3 minutes'),first_id
 from platform_private.mobilerun_llm_backend_scans s
 join platform_private.mobilerun_booking_relay_jobs anchor on anchor.id=s.job_id
 join platform_private.mobilerun_booking_relay_jobs j on j.tenant_id=anchor.tenant_id
  and j.destination_id=anchor.destination_id and j.route_epoch=anchor.route_epoch
  and j.chat_name=anchor.chat_name and j.id<>anchor.id
 join platform_private.mobilerun_llm_backend_original_receipts r on r.job_id=j.id and r.route_identity_id=s.route_identity_id
 where s.id=first_id and j.tenant_id=p_tenant and j.event_kind='created' and j.status='sent'
  and r.provider_task_id=j.provider_task_id and r.sealed_at is not null
  and r.terminal_task_id=j.provider_task_id and r.expires_at>clock_timestamp()+interval '15 seconds'
  and platform_private.mobilerun_llm_source_current_route(j,p_device,null)=s.route_identity_id
  and platform_private.mobilerun_llm_configured_source_matches(r.reference,j.tenant_id,j.booking_id,j.destination_id,j.route_epoch,j.chat_name,j.booking_version)
  and not platform_private.mobilerun_llm_scan_blocked(p_tenant,j.id)
  and platform_private.mobilerun_llm_retry_parent(j.id) is not distinct from parent
 order by r.expires_at,j.id limit siblings for share of j,r skip locked;
 -- A short-lived original must not shorten other members' validity.
 select id into strict leader from platform_private.mobilerun_llm_backend_scans
  where room_scan_id=first_id order by expires_at desc,id limit 1;
 if leader<>first_id then
  update platform_private.mobilerun_llm_backend_scans set room_scan_id=leader where room_scan_id=first_id;
 end if;
 return leader;
end $$;
revoke all on function platform_private.mobilerun_llm_claim_room(uuid,uuid,uuid)
 from public,anon,authenticated,service_role;

create or replace function public.mobilerun_llm_room_worker(
 p_tenant uuid,p_lease uuid,p_device uuid,p_action text,p_batch uuid default null,
 p_task text default null,p_results jsonb default null
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
 lead platform_private.mobilerun_llm_backend_scans; target uuid:=p_batch; chat text;
 ms integer; until_at timestamptz; started timestamptz; items jsonb; smaller smallint;
begin
 if p_action is null or p_action not in ('take','scope','bind','discard','timeout','finish')
  or (p_action='take')<>(p_batch is null) or (p_action='finish')<>(p_results is not null)
  or (p_action in ('take','scope') and p_task is not null)
  or (p_action in ('bind','timeout','finish') and coalesce(p_task,'')!~'^[A-Za-z0-9-]{1,100}$')
 then return null;end if;
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 if platform_private.mobilerun_llm_scan_lane_live(p_tenant,p_lease) is not true then return null;end if;
 select lease_until into strict until_at from platform_private.mobilerun_booking_relay_lanes
 where tenant_id=p_tenant and lease_id=p_lease;
 select cycle_started_at into strict started from platform_private.mobilerun_reply_runtime
 where singleton and cycle_managed and phone_cycle is not null and cycle_started_at is not null for share nowait;
 if p_action='take' then
  select * into lead from platform_private.mobilerun_llm_backend_scans
   where tenant_id=p_tenant and device_id=p_device and expires_at>clock_timestamp()
   and status in ('running','navigating') for update nowait;
  if found then
   if lead.room_scan_id is null then return jsonb_build_object('legacy',true);end if;
   target:=lead.id;
  else
   if until_at<clock_timestamp()+interval '39 seconds' then return null;end if;
   target:=platform_private.mobilerun_llm_claim_room(p_tenant,p_lease,p_device);
   if target is null then return null;end if;
  end if;
 end if;
 select * into strict lead from platform_private.mobilerun_llm_backend_scans
 where id=target and room_scan_id=target and tenant_id=p_tenant and device_id=p_device
 and created_at>=started and expires_at>clock_timestamp() and model_task_id is null
 and ((status='claimed' and navigation_task_id is null and claim_lease=p_lease)
   or (status='navigating' and navigation_task_id is not null))
 for update nowait;
 if p_action in ('discard','timeout','finish') then
  if lead.navigation_task_id is distinct from p_task then return null;end if;
  if p_action in ('discard','timeout') then
   if p_action='timeout' then
    -- Only the authenticated provider terminal timeout uses this action.
    -- A second timeout, or a singleton, closes exactly like a discard.
    select count(*)-1 into smaller from platform_private.mobilerun_llm_backend_scans s
     where s.room_scan_id=target and s.tenant_id=p_tenant and s.device_id=p_device
     having count(*) in (2,3) and bool_and(platform_private.mobilerun_llm_retry_parent(s.job_id) is null);
   end if;
   update platform_private.mobilerun_llm_backend_scans set status='discarded',split_size=smaller
   where room_scan_id=target and tenant_id=p_tenant and device_id=p_device and status in ('claimed','navigating');
   return to_jsonb(found);
  end if;
  return to_jsonb(platform_private.mobilerun_llm_finish_room(lead,p_lease,p_results));
 end if;
 if p_action='bind' then
  if lead.status<>'claimed' or exists(select 1 from platform_private.mobilerun_llm_backend_scans
    where model_task_id=p_task or navigation_task_id=p_task)
   or not exists(select 1 from platform_private.mobilerun_llm_backend_scans s
    where s.room_scan_id=target and s.tenant_id=p_tenant and s.device_id=p_device
     and public.mobilerun_llm_vision_source(p_tenant,p_lease,p_device,s.id) is not null)
  then return 'false'::jsonb;end if;
  update platform_private.mobilerun_llm_backend_scans set status='navigating',navigation_task_id=p_task,webhook_seen=false where id=target;
  return to_jsonb(found);
 end if;
 if p_action='take' and lead.status='navigating' then
  -- Only a bound provider task can carry its siblings across leases.
  update platform_private.mobilerun_llm_backend_scans set claim_lease=p_lease
   where room_scan_id=target and tenant_id=p_tenant and device_id=p_device and status='claimed' and claim_lease<>p_lease;
 end if;
 select chat_name into strict chat from platform_private.mobilerun_booking_relay_jobs
 where id=lead.job_id and tenant_id=p_tenant;
 -- Preserve the locator set for exact prompt matching, even if one booking
 -- has since been cancelled. Only a fresh source may contribute a result.
 select jsonb_agg(jsonb_build_object('scanId',s.id,'reference',s.reference,'conversationSha256',r.conversation_sha256,
   'source',public.mobilerun_llm_vision_source(p_tenant,p_lease,p_device,s.id)) order by s.id)
 into items from platform_private.mobilerun_llm_backend_scans s
 join platform_private.mobilerun_booking_relay_jobs j on j.id=s.job_id and j.tenant_id=s.tenant_id and j.chat_name=chat
 join platform_private.mobilerun_llm_backend_original_receipts r on r.job_id=s.job_id and r.route_identity_id=s.route_identity_id
 where s.room_scan_id=target and s.tenant_id=p_tenant and s.device_id=p_device and s.route_identity_id=lead.route_identity_id;
 ms:=least(45000,greatest(0,floor(extract(epoch from (least(until_at,lead.expires_at)-clock_timestamp()))*1000)))::integer;
 if ms<=0 or items is null then return null;end if;
 return jsonb_build_object('batchId',target,'chat',chat,'navTaskId',lead.navigation_task_id,
  'remainingMs',ms,'items',items);
exception when no_data_found or too_many_rows or lock_not_available or unique_violation then return null;
end $$;
revoke all on function public.mobilerun_llm_room_worker(uuid,uuid,uuid,text,uuid,text,jsonb)
 from public,anon,authenticated,service_role;
grant execute on function public.mobilerun_llm_room_worker(uuid,uuid,uuid,text,uuid,text,jsonb) to service_role;

create or replace function platform_private.mobilerun_llm_hourly_due(p_device uuid,p_external boolean)
returns uuid language plpgsql set search_path='' as $$
begin
 if p_external is null or exists(select 1 from platform_private.mobilerun_booking_relay_lanes
  where phase<>'off' or lease_until>clock_timestamp())
 or exists(select 1 from platform_private.mobilerun_booking_relay_jobs where status in ('queued','submitting','running')) then return null;end if;
 -- Filter future ticks in the query before loading a potential TOASTed schedule.
 if not p_external and not exists(select 1 from platform_private.mobilerun_llm_hourly_policy
  where singleton and enabled and next_due_at<=clock_timestamp()
  and platform_private.mobilerun_llm_window_due(schedule_windows,next_due_at,last_slot_at,clock_timestamp())) then
  return (select tenant_id from platform_private.mobilerun_llm_backend_scans
    where id=platform_private.mobilerun_llm_requested_room(p_device,null));
 end if;
 return platform_private.mobilerun_llm_boot_candidate(p_device,null);
end $$;
revoke all on function platform_private.mobilerun_llm_hourly_due(uuid,boolean)
 from public,anon,authenticated,service_role;

-- Keep the existing handoff and ready transitions independent of the minute
-- in which the device was started. Recheck only new reservations here.
create or replace function public.mobilerun_llm_hourly_worker(p_tenant uuid,p_lease uuid,p_device uuid,p_action text)
returns boolean language plpgsql security definer set search_path='' as $$
declare lane platform_private.mobilerun_booking_relay_lanes; policy platform_private.mobilerun_llm_hourly_policy; next_tenant uuid;
 at_time timestamptz; next_tick timestamptz; due_now boolean; requested uuid;
begin
 if p_action is null or p_action not in ('reserve','adopt','ready','handoff') or p_device is null then return false;end if;
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 select * into strict lane from platform_private.mobilerun_booking_relay_lanes where tenant_id=p_tenant and enabled
  and lease_id=p_lease and lease_until>clock_timestamp() for update nowait;
 if exists(select 1 from platform_private.mobilerun_booking_relay_lanes where tenant_id<>p_tenant
  and (phase<>'off' or lease_until>clock_timestamp()))
 or exists(select 1 from platform_private.mobilerun_booking_relay_jobs where status in ('queued','submitting','running'))
 then return false;end if;
 select * into strict policy from platform_private.mobilerun_llm_hourly_policy where singleton for update;
 if p_action='handoff' then
  if exists(select 1 from platform_private.mobilerun_llm_room_requests x
   join platform_private.mobilerun_reply_runtime u on u.singleton and u.phone_cycle=x.phone_cycle) then return false;end if;
  -- Only the already-managed scheduled cycle, current live owner lease and
  -- globally idle device can hand off. No caller-selected tenant/room.
  -- The old lease stays held until its normal worker finally releases it.
  if lane.phase<>'owned' or not policy.enabled or policy.cycle_tenant is distinct from p_tenant
    or policy.cycle_device is distinct from p_device or policy.cycle_until<=clock_timestamp()
    or platform_private.mobilerun_llm_scan_pending(p_tenant,p_lease,p_device)
    or exists(select 1 from platform_private.mobilerun_llm_backend_scans s where s.device_id=p_device
       and s.status in ('claimed','navigating','running') and s.expires_at>clock_timestamp())
    or not exists(select 1 from platform_private.mobilerun_reply_runtime where singleton and phone_cycle is not null
       and cycle_managed and cycle_tenant=p_tenant for update nowait) then return false;end if;
  next_tenant:=platform_private.mobilerun_llm_boot_candidate(p_device,null);
  if next_tenant is null or next_tenant=p_tenant then return false;end if;
  perform 1 from platform_private.mobilerun_booking_relay_lanes where tenant_id=next_tenant and enabled
    and phase='off' and (lease_until is null or lease_until<=clock_timestamp()) for update nowait;
  if not found then return false;end if;
  update platform_private.mobilerun_booking_relay_lanes set phase='off',idle_since=null where tenant_id=p_tenant;
  update platform_private.mobilerun_booking_relay_lanes set phase='owned',idle_since=null where tenant_id=next_tenant;
  update platform_private.mobilerun_reply_runtime set cycle_tenant=next_tenant where singleton;
  update platform_private.mobilerun_llm_hourly_policy set cycle_tenant=next_tenant where singleton;
  insert into platform_private.mobilerun_llm_hourly_visits(tenant_id,device_id,last_visit_at)
   values(next_tenant,p_device,clock_timestamp()) on conflict(tenant_id,device_id) do update set last_visit_at=excluded.last_visit_at;
  return true;
 end if;
 if platform_private.mobilerun_llm_boot_candidate(p_device,p_tenant) is distinct from p_tenant then return false;end if;
 if p_action='ready' then
  if lane.phase<>'starting' or not policy.enabled or policy.cycle_tenant is distinct from p_tenant
  or policy.cycle_device is distinct from p_device or policy.cycle_until<=clock_timestamp() then return false;end if;
  update platform_private.mobilerun_booking_relay_lanes set phase='owned',idle_since=null where tenant_id=p_tenant;
  return true;
 end if;
 if lane.phase<>'off' then return false;end if;
 at_time:=clock_timestamp();
 due_now:=policy.enabled and platform_private.mobilerun_llm_window_due(
  policy.schedule_windows,policy.next_due_at,policy.last_slot_at,at_time);
 if due_now then
  next_tick:=case when policy.schedule_windows is null then at_time+interval '1 hour'
   else platform_private.mobilerun_llm_window_next(policy.schedule_windows,at_time+interval '1 minute') end;
 end if;
 if p_action='reserve' then
  if not due_now then
   requested:=platform_private.mobilerun_llm_requested_room(p_device,p_tenant);
   if requested is null then return false;end if;
  end if;
  update platform_private.mobilerun_llm_hourly_policy
  set next_due_at=case when due_now then next_tick else next_due_at end,
   last_slot_at=case when due_now then date_trunc('minute',at_time,'UTC') else last_slot_at end,
   cycle_tenant=p_tenant,cycle_device=p_device,cycle_until=clock_timestamp()+interval '3 minutes' where singleton;
  -- Existing starting transition trigger owns and tracks this managed cycle.
  insert into platform_private.mobilerun_llm_hourly_visits(tenant_id,device_id,last_visit_at)
   values(p_tenant,p_device,clock_timestamp()) on conflict(tenant_id,device_id) do update set last_visit_at=excluded.last_visit_at;
  update platform_private.mobilerun_booking_relay_lanes set phase='starting',idle_since=null where tenant_id=p_tenant;
  if requested is not null then
   update platform_private.mobilerun_llm_room_requests x set phone_cycle=u.phone_cycle
    from platform_private.mobilerun_reply_runtime u where u.singleton and u.cycle_managed
     and u.phone_cycle is not null and u.cycle_tenant=p_tenant and u.cycle_started_at>=at_time
     and x.batch_id=requested and x.phone_cycle is null;
   if not found then raise no_data_found;end if;
  end if;
  return true;
 end if;
 -- A physically ready, idle phone was opened outside this worker. We may
 -- inspect the approved room, but normal external-idle release will not
 -- stop that phone. No retired reply capability is re-enabled.
 update platform_private.mobilerun_reply_runtime set phone_cycle=gen_random_uuid(),cycle_started_at=clock_timestamp(),
  cycle_managed=false,cycle_tenant=p_tenant where singleton;
 if not found then return false;end if;
 update platform_private.mobilerun_booking_relay_lanes set phase='owned',idle_since=null where tenant_id=p_tenant;
 if due_now then
  update platform_private.mobilerun_llm_hourly_policy
  set next_due_at=next_tick,last_slot_at=date_trunc('minute',at_time,'UTC') where singleton;
 end if;
 return true;
exception when no_data_found or lock_not_available then return false;
end $$;
revoke all on function public.mobilerun_llm_hourly_worker(uuid,uuid,uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.mobilerun_llm_hourly_worker(uuid,uuid,uuid,text) to service_role;

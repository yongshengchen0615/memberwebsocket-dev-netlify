-- TEST only. A next-work hint may predate the ready transition. In that
-- case the worker can legitimately claim a scheduled scan without first
-- re-running the warm planner. Bind under the existing device/lease lock.
do $patch$
declare
 d text;
 old_claim constant text := $old$  update platform_private.mobilerun_reply_scans set status='submitting',claim_lease=p_lease,priority_room_at_claim=normal_work,phone_cycle=case when trial_proof_id is not null then (select phone_cycle from platform_private.mobilerun_reply_runtime where singleton) else phone_cycle end,updated_at=clock_timestamp() where id=scan.id;$old$;
 new_claim constant text := $new$  if scan.trial_proof_id is null then
   select r.phone_cycle into live_cycle from platform_private.mobilerun_reply_runtime r where r.singleton for update;
   if live_cycle is null or (scan.phone_cycle is not null and scan.phone_cycle<>live_cycle) then return null;end if;
   -- A delayed hint never buys another attempt or an extra slot. The
   -- existing cycle index bounds this check to the current room/route.
   if exists (
    select 1 from platform_private.mobilerun_reply_scans prior
    cross join lateral unnest(prior.refs) as refs(reference)
    where prior.phone_cycle=live_cycle and prior.tenant_id=p_tenant and prior.destination_id=scan.destination_id
     and prior.route_epoch=scan.route_epoch and prior.id<>scan.id and prior.status<>'queued'
    having bool_or(refs.reference=any(scan.refs)) or count(distinct refs.reference)+cardinality(scan.refs)>20
   ) then
    update platform_private.mobilerun_reply_scans set status='cancelled',updated_at=clock_timestamp() where id=scan.id;
    continue;
   end if;
   scan.phone_cycle:=live_cycle;
  end if;
  if not exists(select 1 from platform_private.mobilerun_booking_relay_lanes
   where tenant_id=p_tenant and lease_id=p_lease and lease_until>clock_timestamp()) then return null;end if;
  update platform_private.mobilerun_reply_scans set status='submitting',claim_lease=p_lease,priority_room_at_claim=normal_work,
   phone_cycle=case when trial_proof_id is not null then (select phone_cycle from platform_private.mobilerun_reply_runtime where singleton) else scan.phone_cycle end,
   updated_at=clock_timestamp() where id=scan.id;$new$;
 old_abandon constant text := $old$  if scan.id is distinct from p_scan or scan.id is null then return 'false'::jsonb;end if;
  update platform_private.mobilerun_reply_scans set status='review',results=null,updated_at=clock_timestamp() where id=scan.id;$old$;
 new_abandon constant text := $new$  if scan.id is distinct from p_scan or scan.id is null then return 'false'::jsonb;end if;
  -- Only a bound, still-authorized attempt advances the scheduling cursor.
  -- No receipt, classification, booking or notice is manufactured.
  if scan.status='running' and scan.provider_task_id is not null and scan.trial_proof_id is null
   and scope is not null and lane.phase='owned' and lane.enabled and lane.lease_until>clock_timestamp() then
   update platform_private.mobilerun_booking_relay_jobs j set reply_last_checked_at=clock_timestamp()
   from platform_private.mobilerun_dispatch_events e
   where j.tenant_id=p_tenant and j.destination_id=scan.destination_id and j.route_epoch=scan.route_epoch
    and j.event_kind='created' and j.status='sent' and e.tenant_id=j.tenant_id
    and e.booking_id=j.booking_id and e.event_kind='created'
    and e.reply_reference=any(scan.refs) and (scope->'references') ? e.reply_reference::text;
  end if;
  update platform_private.mobilerun_reply_scans set status='review',results=null,updated_at=clock_timestamp() where id=scan.id;$new$;
begin
 select pg_get_functiondef('platform_private.mobilerun_reply_claim(uuid,uuid)'::regprocedure) into strict d;
 if length(d)-length(replace(d,old_claim,''))<>length(old_claim) or
    length(d)-length(replace(d,'normal_work boolean;',''))<>length('normal_work boolean;') then
  raise exception 'RELAY_REPLY_CYCLE_CLAIM_DRIFT';
 end if;
 execute replace(replace(d,'normal_work boolean;','normal_work boolean; live_cycle uuid;'),old_claim,new_claim);
 select pg_get_functiondef('public.mobilerun_reply_worker(uuid,uuid,text,uuid,text,text,text,uuid[])'::regprocedure) into strict d;
 if length(d)-length(replace(d,old_abandon,''))<>length(old_abandon) then
  raise exception 'RELAY_REPLY_CYCLE_ABANDON_DRIFT';
 end if;
 execute replace(d,old_abandon,new_abandon);
end $patch$;

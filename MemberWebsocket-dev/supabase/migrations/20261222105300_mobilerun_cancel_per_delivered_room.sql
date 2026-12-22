-- TEST only. Use an existing event receipt to retain the cancellation
-- snapshot only while an original delivery is genuinely in flight. Historical
-- receipts have NULL, so this migration never replays a prior cancellation.
alter table platform_private.mobilerun_dispatch_events
 add column deferred_cancel jsonb check(deferred_cancel is null or
  (event_kind='cancelled' and jsonb_typeof(deferred_cancel)='object'));
comment on column platform_private.mobilerun_dispatch_events.deferred_cancel is
 'Transient cancellation facts while a same-reservation original task remains in flight; cleared after the terminal outcome. No contact attributes.';

-- Caller holds the existing global enqueue/stop lock and same-shop lane lock.
-- The original binding and epoch must still be current. Never redirect a
-- cancellation to another room, even if an administrator reuses a name.
create function platform_private.mobilerun_enqueue_delivered_cancellations(
 p_tenant uuid,p_booking uuid,p_version timestamptz,p_payload jsonb,p_acceptance boolean
) returns integer language plpgsql set search_path='' as $$
declare v_count integer;
begin
 if p_payload is null or jsonb_typeof(p_payload)<>'object' or p_version is null or p_acceptance is null
  or not exists(select 1 from platform_private.mobilerun_booking_relay_lanes where tenant_id=p_tenant and enabled)
 then return 0;end if;
 insert into platform_private.mobilerun_booking_relay_jobs(
  tenant_id,booking_id,booking_version,event_kind,event_payload,acceptance_only,
  destination_id,chat_name,route_epoch,route_mode)
 select j.tenant_id,j.booking_id,p_version,'cancelled',p_payload,j.acceptance_only,
  j.destination_id,j.chat_name,j.route_epoch,j.route_mode
 from platform_private.mobilerun_booking_relay_jobs j
 where j.tenant_id=p_tenant and j.booking_id=p_booking and j.event_kind='created'
  and j.status='sent' and j.acceptance_only=p_acceptance
  and (
   (j.destination_id is not null and j.route_mode='dedicated'
    and platform_private.mobilerun_destination_is_current(p_tenant,j.route_epoch,j.destination_id))
   or (j.destination_id is null and p_tenant=public.mobilerun_relay_test_tenant()
    and not exists(select 1 from platform_private.mobilerun_route_modes where tenant_id=p_tenant))
  )
 on conflict on constraint mobilerun_event_destination_once do nothing;
 get diagnostics v_count=row_count;
 if v_count>0 then update platform_private.mobilerun_booking_relay_lanes
  set idle_since=null where tenant_id=p_tenant;end if;
 return v_count;
end $$;
revoke all on function platform_private.mobilerun_enqueue_delivered_cancellations(uuid,uuid,timestamptz,jsonb,boolean)
 from public,anon,authenticated,service_role;

create or replace function platform_private.mobilerun_relay_enqueue_snapshot(
 p_tenant uuid,p_booking uuid,p_version timestamptz,p_kind text,p_payload jsonb,p_acceptance boolean
) returns boolean language plpgsql set search_path='' as $$
declare configured boolean; v_count integer;
begin
 perform pg_catalog.pg_advisory_xact_lock(1936588913, 1);
 if p_kind is null or p_kind not in ('created','cancelled') or p_payload is null
  or jsonb_typeof(p_payload)<>'object' or p_acceptance is null then return false;end if;

 -- One lane lock fences enqueue/stop and prevents racing event duplicates.
 perform 1 from platform_private.mobilerun_booking_relay_lanes
 where tenant_id=p_tenant and enabled for update;
 if not found then return false;end if;
 -- New cancellations are decided per original recipient, never per booking.
 if p_kind='cancelled' then
  insert into platform_private.mobilerun_dispatch_events(tenant_id,booking_id,event_kind)
   values(p_tenant,p_booking,'cancelled') on conflict do nothing;
  if not found then return false;end if;
  update platform_private.mobilerun_booking_relay_jobs
   set status='cancelled',failure_reason='booking_cancelled',event_payload=null,updated_at=clock_timestamp()
   where tenant_id=p_tenant and booking_id=p_booking and event_kind='created' and status='queued';
  v_count:=platform_private.mobilerun_enqueue_delivered_cancellations(p_tenant,p_booking,p_version,p_payload,p_acceptance);
  -- A still-running original may have been dispatched just before the cancellation.
  -- Hold only the cancellation facts until that provider outcome is proven.
  if exists(select 1 from platform_private.mobilerun_booking_relay_jobs
    where tenant_id=p_tenant and booking_id=p_booking and event_kind='created'
      and acceptance_only=p_acceptance and status in ('submitting','running')) then
    update platform_private.mobilerun_dispatch_events
    set deferred_cancel=jsonb_build_object('version',p_version,'payload',p_payload,'acceptance',p_acceptance)
    where tenant_id=p_tenant and booking_id=p_booking and event_kind='cancelled';
  end if;
  return v_count>0;
 end if;
 if exists(select 1 from platform_private.mobilerun_dispatch_events where tenant_id=p_tenant and booking_id=p_booking and event_kind='cancelled') then return false;end if;
 select exists(select 1 from platform_private.mobilerun_route_modes where tenant_id=p_tenant) into configured;
 if configured and p_acceptance then return false;end if;
 if exists(select 1 from platform_private.mobilerun_booking_relay_jobs
  where tenant_id=p_tenant and booking_id=p_booking and event_kind=p_kind) then return false;end if;
 insert into platform_private.mobilerun_dispatch_events(tenant_id,booking_id,event_kind)
 values(p_tenant,p_booking,p_kind) on conflict do nothing;
 if not found then return false;end if;

 if configured then
  insert into platform_private.mobilerun_booking_relay_jobs(tenant_id,booking_id,booking_version,event_kind,
   event_payload,destination_id,chat_name,route_epoch,route_mode)
  select p_tenant,p_booking,p_version,p_kind,p_payload,d.destination_id,d.chat_name,d.route_epoch,d.route_mode
  from platform_private.mobilerun_destination_targets(p_tenant) d;
 else
  insert into platform_private.mobilerun_booking_relay_jobs(tenant_id,booking_id,booking_version,event_kind,event_payload,acceptance_only)
  values(p_tenant,p_booking,p_version,p_kind,p_payload,p_acceptance);
 end if;
 get diagnostics v_count=row_count;
 if v_count>0 then
  update platform_private.mobilerun_booking_relay_lanes set idle_since=null where tenant_id=p_tenant;
 end if;
 return v_count>0;
end $$;
create or replace function platform_private.mobilerun_booking_live_disposition(
 job platform_private.mobilerun_booking_relay_jobs
) returns text language plpgsql set search_path='' as $fn$
declare s text; booking_status text; legacy boolean;
begin
 if job.event_kind='created' and exists (
   select 1 from platform_private.mobilerun_dispatch_events e
   where e.tenant_id=job.tenant_id and e.booking_id=job.booking_id and e.event_kind='cancelled'
 ) then return 'booking_cancelled';end if;
 legacy:=job.tenant_id is not distinct from public.mobilerun_relay_test_tenant();
 select t.runtime_schema into s from platform_private.tenants t
 where t.id=job.tenant_id and (
   (legacy
     and t.runtime_schema='business_0870f970075f444dba5388374ffc2706')
   or (not legacy
     and t.runtime_schema='business_'||replace(t.id::text,'-',''))
 );
 if s is null then return 'route_revoked';end if;
 execute format('select status from %I.bookings where id=$1',s) into booking_status using job.booking_id;
 if job.event_kind='cancelled' then
  if booking_status is distinct from 'cancelled' or not exists(
   select 1 from platform_private.mobilerun_booking_relay_jobs original
   where original.tenant_id=job.tenant_id and original.booking_id=job.booking_id
    and original.event_kind='created' and original.status='sent'
    and original.destination_id is not distinct from job.destination_id
    and original.chat_name is not distinct from job.chat_name
    and original.route_epoch is not distinct from job.route_epoch
    and original.acceptance_only=job.acceptance_only
  ) then return 'route_revoked';end if;
  return null;
 end if;
 if booking_status='cancelled' then return 'booking_cancelled';end if;
 if booking_status in ('pending','confirmed') then return null;end if;
 return 'route_revoked';
exception when undefined_table or undefined_column or invalid_schema_name then
 return 'route_revoked';
end
$fn$;
revoke all on function platform_private.mobilerun_booking_live_disposition(platform_private.mobilerun_booking_relay_jobs)
 from public,anon,authenticated,service_role;

create or replace function public.mobilerun_relay_record_outcome(
 p_tenant uuid,p_lease uuid,p_job uuid,p_status text,p_reason text
) returns boolean language plpgsql security definer set search_path='' as $$
declare updated platform_private.mobilerun_booking_relay_jobs; pending jsonb;
begin
 if p_tenant is null then return false;end if;
 if p_status is null or not (
   (p_status='sent' and p_reason is null) or
   (p_status='cancelled' and coalesce(p_reason='route_revoked',false)) or
   (p_status='review' and coalesce(p_reason in ('chat_not_found','chat_ambiguous','login_required','uncertain'),false))
 ) then return false;end if;

 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 perform 1 from platform_private.mobilerun_booking_relay_lanes
 where tenant_id=p_tenant and lease_id=p_lease and lease_until>clock_timestamp()
 and phase in ('owned','off') for update;
 if not found then return false;end if;
 update platform_private.mobilerun_booking_relay_jobs j set status=p_status,
  failure_reason=case when p_status='cancelled' and platform_private.mobilerun_booking_live_disposition(j)='booking_cancelled' then 'booking_cancelled' else p_reason end,
  updated_at=clock_timestamp()
 where tenant_id=p_tenant and id=p_job and
 ((status='running' and p_status in ('sent','review')) or
  (status='submitting' and (p_status='cancelled' or (p_status='review' and p_reason='uncertain'))))
 returning j.* into updated;
 if not found then return false;end if;
 if updated.event_kind='created' then
  select deferred_cancel into pending from platform_private.mobilerun_dispatch_events
   where tenant_id=p_tenant and booking_id=updated.booking_id and event_kind='cancelled' for update;
  if pending is not null then
   if p_status='sent' then
    perform platform_private.mobilerun_enqueue_delivered_cancellations(p_tenant,updated.booking_id,
      (pending->>'version')::timestamptz,pending->'payload',(pending->>'acceptance')::boolean);
   end if;
   if not exists(select 1 from platform_private.mobilerun_booking_relay_jobs
    where tenant_id=p_tenant and booking_id=updated.booking_id and event_kind='created'
      and status in ('submitting','running')) then
    update platform_private.mobilerun_dispatch_events set deferred_cancel=null
    where tenant_id=p_tenant and booking_id=updated.booking_id and event_kind='cancelled';
   end if;
  end if;
 end if;
 return true;
end $$;

-- Maintain the older worker finish endpoint, but route its terminal result
-- through the same serialized outcome function. Other worker actions are unchanged.
do $compat$
declare d text;
 anchor constant text := $a$ if p_lease is null then return null;end if;$a$;
 replacement constant text := $b$ if p_lease is null then return null;end if;
 if p_action='finish' then
  if p_value not in ('sent','review','cancelled') then return to_jsonb(false);end if;
  return to_jsonb(public.mobilerun_relay_record_outcome(p_tenant,p_lease,p_job,p_value,
   case p_value when 'review' then 'uncertain' when 'cancelled' then 'route_revoked' else null end));
 end if;$b$;
begin
 select pg_get_functiondef('public.mobilerun_relay_worker(uuid,text,uuid,uuid,text)'::regprocedure) into strict d;
 if length(d)-length(replace(d,anchor,''))<>length(anchor) then
  raise exception 'MOBILERUN_CANCEL_OUTCOME_WORKER_DRIFT';end if;
 execute replace(d,anchor,replacement);
end
$compat$;

-- The new member flow only relays an actual cancellation, never the retired
-- legacy request-to-cancel event while the reservation is still pending.
do $audit$
declare d text;
 old_marker constant text := $old$  when new.actor_role='member' and new.action='BOOKING_CANCELLATION_REQUESTED' then
   kind:='cancelled'; allowed_status:=array['pending','confirmed','cancelled'];$old$;
begin
 select pg_get_functiondef('platform_private.mobilerun_relay_member_create()'::regprocedure) into strict d;
 if length(d)-length(replace(d,old_marker,''))<>length(old_marker) then
  raise exception 'MOBILERUN_CANCEL_AUDIT_DRIFT';end if;
 execute replace(d,old_marker,'');
end
$audit$;

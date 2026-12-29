-- TEST-only: the relay audit hook is deliberately best-effort. A missing
-- cancellation tombstone must never authorize an old, unsent reservation.
-- Resolve only the booking status in the exact tenant runtime; no contact or
-- other tenant data is accessed. Unknown/missing state fails closed.
create function platform_private.mobilerun_booking_live_disposition(
 job platform_private.mobilerun_booking_relay_jobs
) returns text language plpgsql set search_path='' as $fn$
declare s text; booking_status text; legacy boolean;
begin
 if job.event_kind='cancelled' or exists (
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
 if booking_status='cancelled' then return 'booking_cancelled';end if;
 if booking_status in ('pending','confirmed') then return null;end if;
 return 'route_revoked';
exception when undefined_table or undefined_column or invalid_schema_name then
 return 'route_revoked';
end
$fn$;
revoke all on function platform_private.mobilerun_booking_live_disposition(platform_private.mobilerun_booking_relay_jobs)
 from public,anon,authenticated,service_role;

-- All existing scheduler, startup, idle and claim consumers use this gate.
-- Apply it even to the historical test tenant, whose real booking schema is
-- pinned above; keep the original route/contact rules for active bookings.
create or replace function platform_private.mobilerun_queue_disposition(
 job platform_private.mobilerun_booking_relay_jobs
) returns text language plpgsql set search_path='' as $fn$
declare reason text;
begin
 reason:=platform_private.mobilerun_booking_live_disposition(job);
 if reason is not null then return reason;end if;
 if job.tenant_id is not distinct from public.mobilerun_relay_test_tenant() then return null;end if;
 if job.destination_id is null or job.route_mode is distinct from 'dedicated'
  or not exists(select 1 from platform_private.tenants t where t.id=job.tenant_id
   and t.runtime_schema='business_'||replace(job.tenant_id::text,'-','')
   and platform_private.mobilerun_relay_event_tenant(t.runtime_schema::name)=job.tenant_id)
  or not platform_private.mobilerun_destination_is_current(job.tenant_id,job.route_epoch,job.destination_id)
 then return 'route_revoked';end if;
 if not platform_private.mobilerun_current_contact_grant(
  job.tenant_id,job.destination_id,job.route_epoch,job.booking_id,job.created_at
 ) then return 'contact_authorization_missing';end if;
 return null;
end
$fn$;
revoke all on function platform_private.mobilerun_queue_disposition(platform_private.mobilerun_booking_relay_jobs)
 from public,anon,authenticated,service_role;

-- Only unclaimed jobs are settled here; provider attempts and unknown
-- outcomes remain intact. A cancelled creation releases reserved quota via
-- the existing quota transition trigger; clear its obsolete payload.
create or replace function platform_private.mobilerun_cleanup_queued()
returns void language plpgsql set search_path='' as $fn$
begin
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 with classified as materialized (
  select j.id,platform_private.mobilerun_queue_disposition(j) as reason
  from platform_private.mobilerun_booking_relay_jobs j where j.status='queued'
 ), blocked as (
  select id,reason from classified where reason is not null limit 100
 )
 update platform_private.mobilerun_booking_relay_jobs j
 set status=case when blocked.reason in ('route_revoked','booking_cancelled') then 'cancelled' else 'review' end,
  event_payload=case when blocked.reason='booking_cancelled' then null else j.event_payload end,
  failure_reason=blocked.reason,updated_at=clock_timestamp()
 from blocked where j.id=blocked.id and j.status='queued';
end
$fn$;
revoke all on function platform_private.mobilerun_cleanup_queued()
 from public,anon,authenticated,service_role;

-- Preserve the final authorization and provider outcome contracts, including
-- lease checks, exact chat and contact/route validation. Recheck live status
-- at the final checkpoint, not merely the earlier queue claim.
do $patch$
declare d text;
 marker constant text := $old$if job.event_kind='cancelled' or exists(select 1 from platform_private.mobilerun_dispatch_events
  where tenant_id=job.tenant_id and booking_id=job.booking_id and event_kind='cancelled') then return false;end if;$old$;
 replacement constant text := $new$if platform_private.mobilerun_booking_live_disposition(job) is not null then return false;end if;$new$;
 outcome_marker constant text := $old$failure_reason=case when p_status='cancelled' and exists(select 1 from platform_private.mobilerun_dispatch_events
    where tenant_id=j.tenant_id and booking_id=j.booking_id and event_kind='cancelled') then 'booking_cancelled' else p_reason end,$old$;
 outcome_replacement constant text := $new$failure_reason=case when p_status='cancelled' and platform_private.mobilerun_booking_live_disposition(j)='booking_cancelled' then 'booking_cancelled' else p_reason end,$new$;
begin
 select pg_get_functiondef('public.mobilerun_relay_authorize_destination(uuid,uuid,uuid,text)'::regprocedure) into strict d;
 if length(d)-length(replace(d,marker,''))<>length(marker) then
  raise exception 'MOBILERUN_LIVE_AUTHORIZATION_DRIFT';end if;
 execute replace(d,marker,replacement);
 select pg_get_functiondef('public.mobilerun_relay_record_outcome(uuid,uuid,uuid,text,text)'::regprocedure) into strict d;
 if length(d)-length(replace(d,outcome_marker,''))<>length(outcome_marker) then
  raise exception 'MOBILERUN_LIVE_OUTCOME_DRIFT';end if;
 execute replace(d,outcome_marker,outcome_replacement);
end
$patch$;

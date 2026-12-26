-- TEST only. An ambiguous provider result is never a retry or a stop permit.
-- Mark entry into uncertainty, including attempts in flight during migration.
-- Pre-existing historical reviews stay unmarked, even on a no-op write.
alter table platform_private.mobilerun_booking_relay_jobs
 add column stop_review_pending boolean not null default false;
create index mobilerun_relay_stop_reviews on platform_private.mobilerun_booking_relay_jobs(id)
 where stop_review_pending;
create function platform_private.mobilerun_relay_track_stop_review()
returns trigger language plpgsql set search_path='' as $$
begin
 if tg_op='INSERT' or new.status is distinct from old.status or new.failure_reason is distinct from old.failure_reason then
  new.stop_review_pending:=new.status='review' and new.failure_reason is not distinct from 'uncertain';
 end if;
 return new;
end $$;
revoke all on function platform_private.mobilerun_relay_track_stop_review() from public,anon,authenticated,service_role;
create trigger mobilerun_relay_track_stop_review before insert or update of status,failure_reason
 on platform_private.mobilerun_booking_relay_jobs for each row
 execute function platform_private.mobilerun_relay_track_stop_review();

-- Caller owns the global queue fence and the lease row, in that order.
-- Never filter active or unresolved attempts by a shop's current opt-in.
create function platform_private.mobilerun_relay_stop_blocked()
returns boolean language sql volatile set search_path='' as $$
 select exists(select 1 from platform_private.mobilerun_booking_relay_jobs where stop_review_pending)
 or exists(select 1 from platform_private.mobilerun_booking_relay_jobs j
  join platform_private.mobilerun_booking_relay_lanes l using(tenant_id)
  where j.status in ('submitting','running') or
   (l.enabled and j.status='queued' and platform_private.mobilerun_queue_disposition(j) is null))
 or exists(select 1 from platform_private.mobilerun_reply_scans where status in ('submitting','running'))
 or platform_private.mobilerun_reply_plan_warm()
$$;
revoke all on function platform_private.mobilerun_relay_stop_blocked() from public,anon,authenticated,service_role;

-- Give a managed owner an immediate stop opportunity when an original is
-- retracted during its current owned phase. The cancellation can belong to
-- another shop. The snapshot is only a hint; reserve_stop repeats all checks.
create index mobilerun_relay_retracted_originals on platform_private.mobilerun_booking_relay_jobs(updated_at)
 where event_kind='created' and status='cancelled' and failure_reason='booking_cancelled';
create function platform_private.mobilerun_relay_stop_due(lane platform_private.mobilerun_booking_relay_lanes)
returns boolean language sql volatile set search_path='' as $$
 select coalesce(lane.idle_since<=clock_timestamp()-interval '12 seconds',false)
 or (lane.phase='owned' and exists(select 1 from platform_private.mobilerun_booking_relay_jobs j
   where j.event_kind='created' and j.status='cancelled' and j.failure_reason='booking_cancelled'
    and j.updated_at>=lane.phase_changed_at))
$$;
revoke all on function platform_private.mobilerun_relay_stop_due(platform_private.mobilerun_booking_relay_lanes)
 from public,anon,authenticated,service_role;

do $worker$
declare d text;
 marker constant text:=$m$'idleGraceElapsed',coalesce(lane.idle_since<=clock_timestamp()-interval '12 seconds',false)$m$;
begin
 d:=pg_get_functiondef('public.mobilerun_relay_worker(uuid,text,uuid,uuid,text)'::regprocedure);
 if length(d)-length(replace(d,marker,''))<>length(marker) then raise exception 'MOBILERUN_STOP_SNAPSHOT_DRIFT';end if;
 execute replace(d,marker,$m$'idleGraceElapsed',platform_private.mobilerun_relay_stop_due(lane)$m$);
end $worker$;

create or replace function platform_private.mobilerun_relay_reserve_stop(p_tenant uuid,p_lease uuid)
returns boolean language plpgsql set search_path='' as $$
declare lane platform_private.mobilerun_booking_relay_lanes;
begin
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 select * into lane from platform_private.mobilerun_booking_relay_lanes
 where tenant_id=p_tenant and phase='owned' and lease_id=p_lease and lease_until>clock_timestamp() for update;
 if not found or not platform_private.mobilerun_relay_stop_due(lane) then return false;end if;
 if platform_private.mobilerun_relay_stop_blocked() then return false;end if;
 if exists(select 1 from platform_private.mobilerun_reply_runtime where singleton and phone_cycle is not null and not cycle_managed) then
  update platform_private.mobilerun_booking_relay_lanes set phase='off',idle_since=null where tenant_id=p_tenant;
  return false;
 end if;
 update platform_private.mobilerun_booking_relay_lanes set phase='stopping' where tenant_id=p_tenant;
 return true;
end $$;

create or replace function public.mobilerun_relay_stop_after_receipt(p_tenant uuid,p_lease uuid,p_finished uuid)
returns boolean language plpgsql security definer set search_path='' as $$
declare until_at timestamptz;
begin
 if p_tenant is null or p_lease is null or p_finished is null then return false;end if;
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 select l.lease_until into until_at from platform_private.mobilerun_booking_relay_lanes l
 where l.tenant_id=p_tenant and l.phase='owned' and l.lease_id=p_lease and l.lease_until>clock_timestamp() for update;
 if not found then return false;end if;
 if not exists(select 1 from platform_private.mobilerun_booking_relay_jobs j
   where j.id=p_finished and j.tenant_id=p_tenant and j.status='sent'
    and j.provider_task_id is not null and j.updated_at>=until_at-interval '45 seconds')
 then return false;end if;
 if platform_private.mobilerun_relay_stop_blocked() then return false;end if;
 if exists(select 1 from platform_private.mobilerun_reply_runtime where singleton and phone_cycle is not null and not cycle_managed) then
  update platform_private.mobilerun_booking_relay_lanes set phase='off',idle_since=null where tenant_id=p_tenant;
  return false;
 end if;
 update platform_private.mobilerun_booking_relay_lanes set phase='stopping' where tenant_id=p_tenant;
 return true;
end $$;

create or replace function platform_private.mobilerun_relay_reconcile_start(p_tenant uuid,p_lease uuid)
returns text language plpgsql set search_path='' as $$
declare next_phase text;
begin
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 perform 1 from platform_private.mobilerun_booking_relay_lanes
 where tenant_id=p_tenant and phase='starting' and lease_id=p_lease and lease_until>clock_timestamp() for update;
 if not found then return null;end if;
 next_phase:=case when platform_private.mobilerun_relay_stop_blocked()
  or exists(select 1 from platform_private.mobilerun_reply_runtime where singleton and phone_cycle is not null and not cycle_managed)
  then 'owned' else 'stopping' end;
 update platform_private.mobilerun_booking_relay_lanes set phase=next_phase,idle_since=null where tenant_id=p_tenant;
 return next_phase;
end $$;

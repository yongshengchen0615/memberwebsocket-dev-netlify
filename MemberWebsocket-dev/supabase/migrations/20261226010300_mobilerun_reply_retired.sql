-- Retire the optional TEST-only LINE reply recognition feature. Keep the
-- existing forwarding lane, quotas, receipts and historical recognition
-- evidence. Never abandon an in-flight provider operation to unblock a send.
do $retire$
begin
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 if exists(select 1 from platform_private.mobilerun_reply_scans where status in('submitting','running'))
 or exists(select 1 from platform_private.mobilerun_native_diagnostic_permits where dispatched_at is not null
   and finished_at is null and expires_at>clock_timestamp())
 then raise exception 'RELAY_REPLY_ACTIVE_RECONCILIATION_REQUIRED';end if;
 update platform_private.mobilerun_reply_runtime set native_quote_verified=false where singleton;
 update platform_private.mobilerun_reply_settings set enabled=false where enabled;
 update platform_private.mobilerun_reply_scans set status='cancelled',updated_at=clock_timestamp() where status='queued';
 update platform_private.mobilerun_native_diagnostic_permits set consumed_at=coalesce(consumed_at,clock_timestamp()),
  finished_at=clock_timestamp() where finished_at is null;
end $retire$;
-- Guard against old workers or settings requests that were waiting during deployment.
alter table platform_private.mobilerun_reply_settings add constraint mobilerun_reply_retired_disabled check(not enabled);
alter table platform_private.mobilerun_reply_scans add constraint mobilerun_reply_retired_terminal check(status in('done','review','cancelled'));

create or replace function platform_private.mobilerun_reply_verified()
returns boolean language sql stable set search_path='' as $$select false$$;
create or replace function platform_private.mobilerun_reply_trial_live(p_scan uuid,p_lock boolean default false)
returns boolean language sql set search_path='' as $$select false$$;
create or replace function platform_private.mobilerun_reply_worker_scan_allowed(p_scan uuid)
returns boolean language sql set search_path='' as $$select false$$;
create or replace function platform_private.mobilerun_reply_trial_tenant(p_tenant uuid)
returns boolean language sql set search_path='' as $$select false$$;
create or replace function platform_private.mobilerun_reply_plan_due()
returns integer language sql set search_path='' as $$select 0$$;
create or replace function platform_private.mobilerun_reply_plan_warm()
returns boolean language sql set search_path='' as $$select false$$;
create or replace function platform_private.mobilerun_reply_next_due_tenant()
returns uuid language sql set search_path='' as $$select null::uuid$$;
create or replace function platform_private.mobilerun_reply_scan_scope(p_scan uuid)
returns jsonb language sql set search_path='' as $$select null::jsonb$$;
create or replace function platform_private.mobilerun_native_diagnostic_scope(p_tenant uuid,p_destination uuid,p_epoch uuid,p_reference uuid,p_actor text)
returns boolean language sql set search_path='' as $$select false$$;
create or replace function platform_private.mobilerun_reply_settings_write(p_tenant uuid,p_enabled boolean,p_interval integer,p_destinations uuid[],p_revision uuid)
returns jsonb language sql set search_path='' as $$select null::jsonb$$;

-- Do not remove this shared RPC: ordinary forwarding uses its three
-- ready-device adoption/release/reconciliation actions. Fence only recognition.
do $patch$
declare d text; marker constant text := 'perform pg_catalog.pg_advisory_xact_lock(1936588913,1);';
begin
 select pg_get_functiondef('public.mobilerun_reply_worker(uuid,uuid,text,uuid,text,text,text,uuid[])'::regprocedure) into strict d;
 if length(d)-length(replace(d,marker,''))<>length(marker) then raise exception 'RELAY_REPLY_WORKER_DRIFT';end if;
 execute replace(d,marker,marker||E'\n if p_action is null or p_action not in (''adopt_ready'',''release_external_idle'',''observe_external_stop'') then return null;end if;');
end $patch$;

-- Previously exposed recognition-specific RPCs remain inert for stale clients.
-- CREATE OR REPLACE preserves all existing ACLs and callers cannot enable or
-- arm even a single trial, claim a native diagnostic or confirm a booking.
create or replace function public.platform_mobilerun_reply_settings(
 p_actor text,p_tenant uuid,p_issued_at timestamptz,p_root boolean,p_action text,
 p_enabled boolean default null,p_interval integer default null,p_destinations uuid[] default null,p_revision uuid default null
) returns jsonb language sql security definer set search_path='' as $$select null::jsonb$$;
create or replace function public.platform_mobilerun_reply_review_label(p_actor text,p_tenant uuid,p_record uuid,p_revision uuid,p_confirmed boolean)
returns jsonb language sql security definer set search_path='' as $$select null::jsonb$$;
create or replace function public.platform_mobilerun_reply_trial_arm(p_actor text,p_proof uuid)
returns uuid language sql security definer set search_path='' as $$select null::uuid$$;
create or replace function public.platform_mobilerun_native_diagnostic_arm(p_actor text,p_tenant uuid,p_destination uuid,p_epoch uuid,p_reference uuid)
returns uuid language sql security definer set search_path='' as $$select null::uuid$$;
create or replace function public.platform_mobilerun_native_diagnostic_dispatch(p_actor text,p_tenant uuid,p_permit uuid)
returns boolean language sql security definer set search_path='' as $$select false$$;
create or replace function public.mobilerun_native_diagnostic_claim(p_permit uuid)
returns jsonb language sql security definer set search_path='' as $$select null::jsonb$$;
create or replace function public.mobilerun_native_diagnostic_authorize(p_permit uuid,p_lease uuid)
returns boolean language sql security definer set search_path='' as $$select false$$;
create or replace function public.mobilerun_native_diagnostic_finish(p_permit uuid,p_lease uuid,p_result jsonb)
returns jsonb language sql security definer set search_path='' as $$select null::jsonb$$;
create or replace function public.mobilerun_reply_finish_verified(
 p_tenant uuid,p_lease uuid,p_scan uuid,p_task text,p_success_refs uuid[],p_review_refs uuid[]
) returns boolean language sql security definer set search_path='' as $$select false$$;
create or replace function public.mobilerun_reply_finish_observed(
 p_tenant uuid,p_lease uuid,p_scan uuid,p_task text,p_success_refs uuid[],p_review_refs uuid[],p_observation jsonb
) returns boolean language sql security definer set search_path='' as $$select false$$;

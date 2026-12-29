-- #513 TEST rollout evidence: 1056's database migration enabled the diagnostic
-- wake while Mobilerun relay Edge v41 was still live (204 at 00:01:43Z).
-- Edge v42 was published 00:02:12.301Z. The old wake could not create the
-- diagnostic claim. Preserve the original marker and allow one narrowly
-- bounded activation handoff only for an unclaimed, still-eligible task.
-- This never clears the claim, repeats a provider read, or affects recovery,
-- phone lifecycle, original source proof, booking, or notification state.
alter table platform_private.mobilerun_llm_backend_original_receipts
 add column diagnostic_activation_handoff_at timestamptz;

create function platform_private.mobilerun_llm_diagnostic_activation_handoff_once(
 p_device uuid,p_rollout_start timestamptz,p_edge_ready timestamptz)
returns boolean language plpgsql set search_path='' as $$
declare target uuid;
begin
 if p_rollout_start is null or p_edge_ready is null or not isfinite(p_rollout_start)
 or not isfinite(p_edge_ready) or p_edge_ready<=p_rollout_start
 or p_edge_ready>clock_timestamp() or p_edge_ready-p_rollout_start>interval '1 minute' then return false;end if;
 target:=platform_private.mobilerun_llm_diagnostic_candidate(p_device);
 if target is null then return false;end if;
 update platform_private.mobilerun_llm_backend_original_receipts
 set diagnostic_activation_handoff_at=clock_timestamp()
 where job_id=target and diagnostic_claim_id is null and diagnostic_claimed_at is null
 and diagnostic_activation_handoff_at is null and diagnostic_dispatched_at>=p_rollout_start
 and diagnostic_dispatched_at<p_edge_ready and diagnostic_dispatched_at>=recovery_attempted_at;
 return found;
end $$;
revoke all on function platform_private.mobilerun_llm_diagnostic_activation_handoff_once(uuid,timestamptz,timestamptz)
 from public,anon,authenticated,service_role;

-- Only the verified missed deployment window is eligible. Keep ordinary
-- and hourly work precedence, and the existing unique diagnostic claim.
-- Site/device/user identifiers are not supplied by the caller.
do $patch$
declare d text; marker text:='if not platform_private.mobilerun_llm_diagnostic_dispatch_once(null) then return;end if;';
begin
 d:=pg_get_functiondef('platform_private.mobilerun_relay_tick_when_needed()'::regprocedure);
 if length(d)-length(replace(d,marker,''))<>length(marker) then raise exception 'LINE513_DIAGNOSTIC_HANDOFF_CRON_DRIFT';end if;
 execute replace(d,marker,'if not platform_private.mobilerun_llm_diagnostic_dispatch_once(null) then if not platform_private.mobilerun_llm_diagnostic_activation_handoff_once(null,''2026-12-29T00:01:40Z''::timestamptz,''2026-12-29T00:02:12.301Z''::timestamptz) then return;end if;end if;');
end $patch$;

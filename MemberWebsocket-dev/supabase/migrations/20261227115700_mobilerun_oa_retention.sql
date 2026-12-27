-- TEST only. A job/event is a forwarding receipt, not a retention timer.
-- Trim only the optional comparison value. A witness can start up to 30
-- minutes after the job update and its permit can last another two minutes.
create index mobilerun_oa_binding_expiry
 on platform_private.mobilerun_booking_relay_jobs(updated_at,id)
 where submission_binding is not null;

-- Also callable by the database owner when the existing relay tick is paused.
-- No application role, new schedule, worker call or message content involved.
create function platform_private.mobilerun_oa_prune()
returns void language plpgsql set search_path='' as $fn$
declare cutoff timestamptz;
begin
 perform pg_advisory_xact_lock(1936588913,1);
 cutoff:=clock_timestamp();
 with expired as (
  select device from platform_private.mobilerun_oa_trials
  where expires_at<=cutoff order by expires_at,device limit 100 for update skip locked
 )
 delete from platform_private.mobilerun_oa_trials t using expired e where t.device=e.device;

 with stale as (
  select j.id from platform_private.mobilerun_booking_relay_jobs j
  where j.submission_binding is not null and j.updated_at<=cutoff-interval '32 minutes'
   and not exists(select 1 from platform_private.mobilerun_oa_trials t
    where t.expires_at>cutoff and j.id=any(t.jobs))
  order by j.updated_at,j.id limit 100 for update of j skip locked
 )
 update platform_private.mobilerun_booking_relay_jobs j set submission_binding=null
 from stale s where j.id=s.id;
end $fn$;
revoke all on function platform_private.mobilerun_oa_prune()
 from public,anon,authenticated,service_role;

-- Revoke exactly the current permit issued to this operator and device.
-- Do not release a phone with an in-flight action or touch a successor lease.
create function platform_private.mobilerun_oa_revoke(p_actor text,p_permit uuid,p_device uuid)
returns boolean language plpgsql set search_path='' as $fn$
begin
 perform pg_advisory_xact_lock(1936588913,1);
 perform platform_private.mobilerun_require_platform_root(p_actor);
 delete from platform_private.mobilerun_oa_trials t
 where t.permit=p_permit and t.device=p_device
  and t.principal=sha256(convert_to(t.salt::text||p_actor,'UTF8'));
 return found;
end $fn$;
revoke all on function platform_private.mobilerun_oa_revoke(text,uuid,uuid)
 from public,anon,authenticated,service_role;

-- Run even on idle ticks, before next-tenant selection. Preserve the
-- original queue cleanup and worker selection byte-for-byte. A failed
-- maintenance statement rolls back independently of normal forwarding.
do $patch$
declare
 d text:=pg_get_functiondef('platform_private.mobilerun_relay_tick_when_needed()'::regprocedure);
 marker constant text:='perform platform_private.mobilerun_cleanup_queued();';
 addition constant text:=$body$
 begin
  perform platform_private.mobilerun_oa_prune();
 exception when others then
  raise warning 'MOBILERUN_OA_PRUNE_DEFERRED';
 end;$body$;
begin
 if array_length(string_to_array(d,marker),1) is distinct from 2
  or position('mobilerun_oa_prune' in d)>0 then raise exception 'OA_TICK_DRIFT';end if;
 execute replace(d,marker,marker||addition);
end $patch$;

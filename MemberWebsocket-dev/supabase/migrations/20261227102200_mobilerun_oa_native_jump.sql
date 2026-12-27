-- TEST, dormant. A witnessed read does NOT authorize navigation. An
-- independent owner decision is required for each single-use permit, even
-- after rotating an observation into a separate confirmation trial.
alter table platform_private.mobilerun_oa_trials
 add column jump_permit uuid, add column jump_attempt uuid;

create function platform_private.mobilerun_oa_allow_jump(p_actor text,p_permit uuid,p_oa text)
returns boolean language plpgsql set search_path='' as $$
declare tr platform_private.mobilerun_oa_trials;
begin
 perform pg_advisory_xact_lock(1936588913,1);
 perform platform_private.mobilerun_require_platform_root(p_actor);
 select * into tr from platform_private.mobilerun_oa_trials
 where permit=p_permit and cardinality(jobs)=1 and lease is null
  and jump_permit is distinct from permit and finished_at is null
  and principal=sha256(convert_to(salt::text||p_actor,'UTF8'))
  and account=sha256(convert_to(salt::text||p_oa,'UTF8'))
 for update;
 if not found or platform_private.mobilerun_oa_available(tr) is not true then return false;end if;
 update platform_private.mobilerun_oa_trials set jump_permit=p_permit where permit=p_permit;
 return true;
end $$;
revoke all on function platform_private.mobilerun_oa_allow_jump(text,uuid,text)
 from public,anon,authenticated,service_role;

-- Check the exact full quoted body BEFORE any native jump. No client tap
-- coordinates enter SQL. Consume once, including a failed comparison. A
-- successful return grants neither a receipt nor a booking state change.
create function public.mobilerun_oa_trial_jump(p_permit uuid,p_device uuid,p_lease uuid,p_source jsonb)
returns integer language plpgsql security definer set search_path='' as $$
declare tr platform_private.mobilerun_oa_trials; ref uuid; deadline timestamptz;
begin
 perform pg_advisory_xact_lock(1936588913,1);
 select * into tr from platform_private.mobilerun_oa_trials
 where permit=p_permit and jump_permit=p_permit and jump_attempt is distinct from p_permit
  and device=p_device and lease=p_lease and cardinality(jobs)=1 and finished_at is null
 for update;
 if not found then return null;end if;
 update platform_private.mobilerun_oa_trials set jump_attempt=p_permit where permit=p_permit;
 ref:=(tr.scope#>>'{entries,0,ref}')::uuid;
 if p_source is distinct from jsonb_build_object('reference',ref,'messageSha256',p_source->>'messageSha256')
   or platform_private.mobilerun_oa_available(tr) is not true
   or platform_private.mobilerun_quote_submission_matches(
    tr.tenant_id,(tr.scope#>>'{entries,0,job}')::uuid,tr.destination_id,tr.epoch,ref,p_source->>'messageSha256'
   ) is not true then return null;end if;
 select least(tr.expires_at,lease_until) into deadline from platform_private.mobilerun_booking_relay_lanes
 where tenant_id=tr.tenant_id and lease_id=p_lease and lease_until>clock_timestamp() and enabled for update;
 if not found then return null;end if;
 return greatest(0,floor(extract(epoch from deadline-clock_timestamp())*1000)::integer);
end $$;
revoke all on function public.mobilerun_oa_trial_jump(uuid,uuid,uuid,jsonb)
 from public,anon,authenticated,service_role;
grant execute on function public.mobilerun_oa_trial_jump(uuid,uuid,uuid,jsonb) to service_role;
notify pgrst,'reload schema';

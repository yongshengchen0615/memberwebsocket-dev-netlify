-- TEST #513. "discarded" also means a launch failed, no incoming
-- quote yet, or a transport timeout. Only a concluded review is final.
alter table platform_private.mobilerun_llm_backend_scans
 add column reply_skipped boolean not null default false
 check (not reply_skipped or (status='discarded' and room_scan_id is not null));
create index mobilerun_llm_scan_reference on platform_private.mobilerun_llm_backend_scans(tenant_id,reference,job_id);

-- Existing partial reads are identifiable by a bound room task and at
-- least one independently validated decision in that very room read.
-- No IDs, dates or chat names are used to infer the skipped booking.
update platform_private.mobilerun_llm_backend_scans s set reply_skipped=true
where s.status='discarded' and s.room_scan_id is not null and s.split_size is null
 and exists(select 1 from platform_private.mobilerun_llm_backend_scans lead
   join platform_private.mobilerun_llm_backend_scans verified on verified.room_scan_id=lead.id
    and verified.tenant_id=lead.tenant_id and verified.device_id=lead.device_id
    and verified.route_identity_id=lead.route_identity_id
   where lead.id=s.room_scan_id and lead.room_scan_id=lead.id and lead.navigation_task_id is not null
    and lead.tenant_id=s.tenant_id and lead.device_id=s.device_id and lead.route_identity_id=s.route_identity_id
    and verified.model_task_id like 'direct-%' and verified.reply_fingerprint is not null);

do $install$
declare definition text; anchor text;
begin
 -- The signed room worker holds the lease and verifies the bound read
 -- before finish. An empty finish denotes an observed, unmatchable
 -- reply. A no-quote/transport discard never calls this function.
 definition:=pg_get_functiondef('platform_private.mobilerun_llm_finish_room(platform_private.mobilerun_llm_backend_scans,uuid,jsonb)'::regprocedure);
 anchor:='return successes;';
 if length(definition)-length(replace(definition,anchor,''))<>length(anchor) then raise exception 'LINE513_FINISH_DRIFT';end if;
 execute replace(definition,anchor,$skip$
  update platform_private.mobilerun_llm_backend_scans s set reply_skipped=true
   where s.room_scan_id=lead.id and s.tenant_id=lead.tenant_id and s.device_id=lead.device_id
    and s.route_identity_id=lead.route_identity_id and lead.navigation_task_id is not null
    and s.status='discarded' and s.split_size is null
    and (s.model_task_id is not null or not exists(
     select 1 from jsonb_array_elements(p_results) proof where proof->>'scanId'=s.id::text));
  return successes;
 $skip$);

 -- All boot selectors, warm claims, sibling collection and the bounded
 -- recheck share the booking predicate. The same original can go to
 -- several destinations. A skip belongs to its tenant, booking, version
 -- and full reference, independent of which room witnessed it.
 definition:=pg_get_functiondef('platform_private.mobilerun_llm_configured_source_matches(uuid,uuid,uuid,uuid,uuid,text,timestamptz)'::regprocedure);
 anchor:='and j.pending_room_cancel is null and not j.stop_review_pending';
 if length(definition)-length(replace(definition,anchor,''))<>length(anchor) then raise exception 'LINE513_SOURCE_DRIFT';end if;
 execute replace(definition,anchor,anchor||$guard$
  and not exists(
   select 1 from platform_private.mobilerun_llm_backend_scans skipped
   join platform_private.mobilerun_booking_relay_jobs prior_job on prior_job.id=skipped.job_id
    and prior_job.tenant_id=skipped.tenant_id and prior_job.booking_id=j.booking_id
    and prior_job.booking_version=j.booking_version and prior_job.event_kind=j.event_kind
   where skipped.tenant_id=j.tenant_id and skipped.reference=p_reference
    and (skipped.reply_skipped or exists(
      select 1 from platform_private.mobilerun_desk_items desk where desk.scan_id=skipped.id
       and desk.job_id=skipped.job_id and desk.status='skipped')))
 $guard$);
end $install$;

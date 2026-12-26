-- TEST only. The submitted message is not proof of native delivery. Preserve
-- only the displayed facts and UTF-8 digest alongside the existing task,
-- tenant, booking, event, destination and route binding. Never infer history.
alter table platform_private.mobilerun_booking_relay_jobs
 add column submission_reference uuid,
 add column submission_code text,
 add column submission_date text,
 add column submission_time text,
 add column submission_sha256 text,
 add constraint mobilerun_submission_complete check(
  num_nonnulls(submission_reference,submission_code,submission_date,submission_time,submission_sha256)=0 or (
   num_nonnulls(submission_reference,submission_code,submission_date,submission_time,submission_sha256)=5
   and provider_task_id is not null and destination_id is not null and route_epoch is not null
   and submission_code in (submission_reference::text,left(replace(submission_reference::text,'-',''),10))
   and submission_date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
   and submission_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
   and submission_sha256 ~ '^[0-9a-f]{64}$'));

-- Return the original record_task acknowledgement ONLY. If the authorization
-- changed during the network call or the facts disagree, keep tracking the
-- task without any evidence. No retry, later attachment or outcome change.
create function public.mobilerun_relay_record_submission(
 p_tenant uuid,p_lease uuid,p_job uuid,p_task text,p_submission jsonb
) returns boolean language plpgsql security definer set search_path='' as $$
declare verified uuid;
begin
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 perform 1 from platform_private.mobilerun_booking_relay_lanes
 where tenant_id=p_tenant and lease_id=p_lease and lease_until>clock_timestamp() for update;
 if not found then return false;end if;

 select e.reply_reference into verified
 from platform_private.mobilerun_booking_relay_jobs j
 join platform_private.mobilerun_dispatch_events e
  on e.tenant_id=j.tenant_id and e.booking_id=j.booking_id and e.event_kind='created'
 where j.tenant_id=p_tenant and j.id=p_job and j.status='submitting'
  and j.submission_reference is null and j.destination_id is not null and j.route_epoch is not null
  and e.reply_reference is not null and j.event_kind in ('created','cancelled')
  and j.event_payload->>'bookingDate' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
  and j.event_payload->>'startTime' ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
  and p_submission->>'displayCode' in (e.reply_reference::text,left(replace(e.reply_reference::text,'-',''),10))
  and p_submission->>'messageSha256' ~ '^[0-9a-f]{64}$'
  and p_submission=jsonb_build_object('bookingId',j.booking_id,'eventKind',j.event_kind,'destination',j.chat_name,
   'replyReference',e.reply_reference,'displayCode',p_submission->>'displayCode','bookingDate',j.event_payload->>'bookingDate',
   'startTime',j.event_payload->>'startTime','messageSha256',p_submission->>'messageSha256')
  and public.mobilerun_relay_authorize_dispatch(p_tenant,p_lease,p_job,j.chat_name,true)
 for update of j;

 if public.mobilerun_relay_worker(p_tenant,'record_task',p_lease,p_job,p_task) is distinct from 'true'::jsonb
 then return false;end if;
 if verified is not null then
  update platform_private.mobilerun_booking_relay_jobs
  set submission_reference=verified,submission_code=p_submission->>'displayCode',
   submission_date=p_submission->>'bookingDate',submission_time=p_submission->>'startTime',
   submission_sha256=p_submission->>'messageSha256'
  where tenant_id=p_tenant and id=p_job and status='running' and provider_task_id=p_task and submission_reference is null;
 end if;
 return true;
end $$;
revoke all on function public.mobilerun_relay_record_submission(uuid,uuid,uuid,text,jsonb)
 from public,anon,authenticated;
grant execute on function public.mobilerun_relay_record_submission(uuid,uuid,uuid,text,jsonb) to service_role;
notify pgrst,'reload schema';

-- TEST #952. One comparison value for a new, dedicated #895 submission.
-- Never backfill a sent job. This does not prove what LINE displayed or
-- who replied, and confers no permission to scan, confirm or notify.
alter table platform_private.mobilerun_booking_relay_jobs
 add column submission_binding bytea,
 add constraint mobilerun_oa_binding_size check(octet_length(submission_binding)=32);

-- Bind the submitted UTF-8 body digest to the exact immutable job facts.
-- Do not retain the body, an unsalted standalone body digest, or a second
-- copy of the booking fields. Epoch avoids session-specific time formatting.
create function platform_private.mobilerun_submission_binding(
 j platform_private.mobilerun_booking_relay_jobs,p_reference uuid,p_task text,p_body_sha256 text
) returns bytea language sql stable strict set search_path='' as $$
 select case when p_body_sha256 ~ '^[0-9a-f]{64}$' then
  sha256(convert_to(jsonb_build_array('oa-v1',j.tenant_id,j.id,j.booking_id,
   extract(epoch from j.booking_version),j.event_kind,j.destination_id,j.route_epoch,
   j.chat_name,p_reference,p_task,p_body_sha256)::text,'UTF8')) end
$$;
revoke all on function platform_private.mobilerun_submission_binding(platform_private.mobilerun_booking_relay_jobs,uuid,text,text)
 from public,anon,authenticated,service_role;

-- Same lease and transition as record_task. Never retry a submitted message
-- or block task tracking merely because optional comparison data is missing.
create function public.mobilerun_relay_record_submission(
 p_tenant uuid,p_lease uuid,p_job uuid,p_task text,p_submission jsonb
) returns boolean language plpgsql security definer set search_path='' as $$
declare binding bytea;
begin
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 perform 1 from platform_private.mobilerun_booking_relay_lanes
  where tenant_id=p_tenant and lease_id=p_lease and lease_until>clock_timestamp() for update;
 if not found then return false;end if;

 select platform_private.mobilerun_submission_binding(j,e.reply_reference,p_task,p_submission->>'messageSha256')
 into binding
 from platform_private.mobilerun_booking_relay_jobs j
 join platform_private.mobilerun_dispatch_events e
  on e.tenant_id=j.tenant_id and e.booking_id=j.booking_id and e.event_kind=j.event_kind
 where j.tenant_id=p_tenant and j.id=p_job and j.status='submitting' and j.event_kind='created'
  and j.submission_binding is null and j.provider_task_id is null
  and e.reply_reference is not null and j.destination_id is not null and j.route_epoch is not null
  and j.event_payload->>'bookingDate' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
  and j.event_payload->>'startTime' ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
  and p_submission=jsonb_build_object('bookingId',j.booking_id,'eventKind','created','destination',j.chat_name,
   'replyReference',e.reply_reference,'displayCode',left(replace(e.reply_reference::text,'-',''),10),
   'bookingDate',j.event_payload->>'bookingDate','startTime',j.event_payload->>'startTime',
   'messageSha256',p_submission->>'messageSha256')
  and platform_private.mobilerun_pair_route_current(j)
  and public.mobilerun_relay_authorize_dispatch(p_tenant,p_lease,p_job,j.chat_name,true)
 for update of j;

 if public.mobilerun_relay_worker(p_tenant,'record_task',p_lease,p_job,p_task) is distinct from 'true'::jsonb
 then return false;end if;
 if binding is not null then
  update platform_private.mobilerun_booking_relay_jobs
   set submission_binding=binding
   where tenant_id=p_tenant and id=p_job and status='running'
    and provider_task_id=p_task and submission_binding is null;
 end if;
 return true;
end $$;
revoke all on function public.mobilerun_relay_record_submission(uuid,uuid,uuid,text,jsonb)
 from public,anon,authenticated;
grant execute on function public.mobilerun_relay_record_submission(uuid,uuid,uuid,text,jsonb) to service_role;

-- Server-owned job and route, full UUID and observed complete quoted body.
-- No lookup by display prefix. Independent native identity and a current
-- authorized execution context are still required before any future use.
create function platform_private.mobilerun_quote_submission_matches(
 p_tenant uuid,p_job uuid,p_destination uuid,p_epoch uuid,p_reference uuid,p_body_sha256 text
) returns boolean language sql volatile security invoker set search_path='' as $$
 select exists (
  select 1 from platform_private.mobilerun_booking_relay_jobs j
  where j.id=p_job and j.tenant_id=p_tenant and j.destination_id=p_destination
   and j.route_epoch=p_epoch and j.status='sent' and j.event_kind='created'
   and j.submission_binding is not null
   and j.submission_binding=platform_private.mobilerun_submission_binding(j,p_reference,j.provider_task_id,p_body_sha256)
   and platform_private.mobilerun_quote_source_matches(
     p_reference,j.tenant_id,j.booking_id,j.destination_id,j.route_epoch,j.chat_name,j.booking_version)
 )
$$;
revoke all on function platform_private.mobilerun_quote_submission_matches(uuid,uuid,uuid,uuid,uuid,text)
 from public,anon,authenticated,service_role;
notify pgrst,'reload schema';

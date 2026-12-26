-- TEST only, dormant. A checkpoint prevents another attempt after an unknown
-- device outcome. Neither a sent job nor these opaque IDs prove a native reply
-- or authorize confirmation, notifications, access to images or another tap.
create table platform_private.mobilerun_reply_progress (
 tenant_id uuid not null,
 booking_id uuid not null,
 job_id uuid not null,
 lease_id uuid not null,
 operation_id uuid primary key,
 route_epoch uuid not null,
 destination_id uuid not null,
 booking_version timestamptz not null,
 provider_task_id text not null,
 reply_reference uuid not null,
 status text not null check(status in ('claimed','captured','pending','review')),
 reply_frame_id uuid,
 original_frame_id uuid,
 native_reply_digest text unique,
 native_original_digest text,
 check((native_reply_digest is null and native_original_digest is null) or
       (native_reply_digest is not null and native_original_digest is not null
        and native_reply_digest ~ '^[0-9a-f]{64}$' and native_original_digest ~ '^[0-9a-f]{64}$'
        and native_reply_digest<>native_original_digest)),
 check((status='captured' and reply_frame_id is not null and original_frame_id is not null
          and reply_frame_id<>original_frame_id)
       or (status<>'captured' and reply_frame_id is null and original_frame_id is null))
);
alter table platform_private.mobilerun_reply_progress enable row level security;
revoke all on platform_private.mobilerun_reply_progress from public,anon,authenticated,service_role;
-- An old unkeyed capture can never authorize another attempt. New captures
-- distinguish native events, without changing the booking writer's one-time
-- transition. Several evidence rows do not permit several confirmations.
create unique index mobilerun_progress_legacy on platform_private.mobilerun_reply_progress(tenant_id,booking_id)
 where native_reply_digest is null;
create index mobilerun_progress_booking on platform_private.mobilerun_reply_progress(tenant_id,booking_id,job_id);
create index mobilerun_progress_original_key on platform_private.mobilerun_reply_progress(native_original_digest)
 where native_original_digest is not null;
create unique index mobilerun_progress_reply_frame on platform_private.mobilerun_reply_progress(reply_frame_id)
 where reply_frame_id is not null;
create unique index mobilerun_progress_original_frame on platform_private.mobilerun_reply_progress(original_frame_id)
 where original_frame_id is not null;

-- Match the exact creation event, version and current dedicated grant. Writes
-- share the relay lock order. Never wait behind a booking change or cancellation.
create function platform_private.mobilerun_reply_progress_valid(
 p platform_private.mobilerun_reply_progress,p_write boolean
) returns boolean language plpgsql set search_path='' as $$
declare shop text; current_booking boolean;
begin
 if p_write then
  perform 1 from platform_private.mobilerun_booking_relay_lanes l
  join platform_private.tenants t on t.id=l.tenant_id
  join platform_private.mobilerun_contact_grants g on g.tenant_id=l.tenant_id
  where l.tenant_id=p.tenant_id and g.destination_id=p.destination_id and g.route_epoch=p.route_epoch
  for share of l,t,g nowait;
  if not found then return false;end if;
 end if;
 select t.runtime_schema into shop
 from platform_private.mobilerun_booking_relay_jobs j
 join platform_private.mobilerun_dispatch_events e
  on e.tenant_id=j.tenant_id and e.booking_id=j.booking_id and e.event_kind='created'
 join platform_private.tenants t on t.id=j.tenant_id
 join platform_private.mobilerun_booking_relay_lanes l on l.tenant_id=t.id and l.enabled
 join platform_private.mobilerun_destination_targets(p.tenant_id) d
  on d.destination_id=j.destination_id and d.route_epoch=j.route_epoch and d.chat_name=j.chat_name
 where j.id=p.job_id and j.tenant_id=p.tenant_id and j.booking_id=p.booking_id
  and j.booking_version=p.booking_version and j.provider_task_id=p.provider_task_id
  and j.event_kind='created' and j.status='sent' and j.failure_reason is null and not j.acceptance_only
  and e.reply_reference=p.reply_reference and j.route_epoch=p.route_epoch and j.destination_id=p.destination_id
  and (p.native_reply_digest is null or
    (j.submission_reference=e.reply_reference and j.submission_sha256 is not null))
  and j.route_mode='dedicated' and d.route_mode='dedicated'
  and t.status='active' and (t.expires_at is null or t.expires_at>clock_timestamp())
  and t.runtime_schema='business_'||replace(t.id::text,'-','')
  and (not (p_write or p.status='claimed') or
   (l.phase='owned' and l.lease_id=p.lease_id and l.lease_until>clock_timestamp()))
  and platform_private.mobilerun_current_contact_grant(t.id,j.destination_id,j.route_epoch,j.booking_id,j.created_at)
  and not exists(select 1 from platform_private.mobilerun_dispatch_events x
   where x.tenant_id=t.id and x.booking_id=j.booking_id and x.event_kind='cancelled');
 if not found then return false;end if;
 execute format($query$
   select true from %I.bookings where id=$1 and updated_at=$2 and status='pending'
    and contact_source='member' and member_id is not null and receipt_submission_id is null
    and left(request_id,5)='BOOK-' and start_at>timezone('Asia/Taipei',clock_timestamp())
    and (cancellation_requested_at is null or cancellation_reviewed_at is not null)
  $query$,shop)
  || case when p_write then ' for share nowait' else '' end
  into current_booking using p.booking_id,p.booking_version;
 return current_booking is true;
exception when lock_not_available or undefined_table or undefined_column or invalid_schema_name then
 return false;
end $$;

-- True only on the first committed claim. A conflict never means permission
-- to repeat the operation, including with a new room, task or lease.
create function platform_private.mobilerun_reply_progress_claim(
 p_tenant uuid,p_booking uuid,p_job uuid,p_lease uuid,p_operation uuid,p_epoch uuid,
 p_destination uuid,p_version timestamptz,p_task text,p_reference uuid,
 p_event text default null,p_source text default null
) returns boolean language plpgsql set search_path='' as $$
declare item platform_private.mobilerun_reply_progress;
begin
 if p_operation is null or p_lease is null or (p_event is null)<>(p_source is null)
    or p_event=p_source or p_event !~ '^[0-9a-f]{64}$' or p_source !~ '^[0-9a-f]{64}$' then return false;end if;
 if not pg_catalog.pg_try_advisory_xact_lock(1936588913,1) then return false;end if;
 item:=row(p_tenant,p_booking,p_job,p_lease,p_operation,p_epoch,p_destination,p_version,
  p_task,p_reference,'claimed',null,null,p_event,p_source)::platform_private.mobilerun_reply_progress;
 if not platform_private.mobilerun_reply_progress_valid(item,true) then return false;end if;
 -- The shared relay mutex serializes cross-row checks. Never downgrade
 -- an event to the unkeyed path, or upgrade an unbound legacy capture.
 if exists(select 1 from platform_private.mobilerun_reply_progress r
   where r.tenant_id=p_tenant and r.booking_id=p_booking and
     (r.native_reply_digest is null or p_event is null or
      (r.job_id=p_job and r.native_original_digest<>p_source))) then return false;end if;
 -- The same original can receive multiple replies, but belongs to one
 -- dispatch only. No message key may swap its incoming/outgoing role.
 if p_event is not null and exists(select 1 from platform_private.mobilerun_reply_progress r
   where r.native_reply_digest=p_source or r.native_original_digest=p_event
    or (r.native_original_digest=p_source and r.job_id<>p_job)) then return false;end if;
 insert into platform_private.mobilerun_reply_progress select item.* on conflict do nothing;
 return found;
end $$;

-- One terminal checkpoint. The existing relay fence also serializes the
-- cross-slot replay check. No outcome updates a booking, a job or its credit.
create function platform_private.mobilerun_reply_progress_finish(
 p_tenant uuid,p_booking uuid,p_job uuid,p_lease uuid,p_operation uuid,
 p_status text,p_reply uuid default null,p_original uuid default null,
 p_event text default null,p_source text default null
) returns text language plpgsql set search_path='' as $$
declare item platform_private.mobilerun_reply_progress; result text:='review';
begin
 if not pg_catalog.pg_try_advisory_xact_lock(1936588913,1) then return null;end if;
 select * into item from platform_private.mobilerun_reply_progress
 where tenant_id=p_tenant and booking_id=p_booking and job_id=p_job
  and lease_id=p_lease and operation_id=p_operation and status='claimed'
  and native_reply_digest is not distinct from p_event
  and native_original_digest is not distinct from p_source for update nowait;
 if not found then return null;end if;
 if platform_private.mobilerun_reply_progress_valid(item,true) then
  if p_status='pending' and p_reply is null and p_original is null then result:='pending';
  elsif p_status='captured' and p_reply<>p_original
    and not exists(select 1 from platform_private.mobilerun_reply_progress
     where reply_frame_id in (p_reply,p_original) or original_frame_id in (p_reply,p_original))
  then result:='captured';end if;
 end if;
 update platform_private.mobilerun_reply_progress set status=result,
  reply_frame_id=case when result='captured' then p_reply end,
  original_frame_id=case when result='captured' then p_original end
 where operation_id=item.operation_id;
 return result;
exception when lock_not_available then return null;
end $$;

-- Read only. Missing or expired ownership makes an unfinished claim review
-- only. Completed pairs remain identifiable across leases while still scoped.
create function platform_private.mobilerun_reply_progress_lookup(
 p_tenant uuid,p_booking uuid,p_job uuid default null,p_event text default null,p_source text default null
)
returns jsonb language plpgsql stable set search_path='' as $$
declare item platform_private.mobilerun_reply_progress;
begin
 select * into item from platform_private.mobilerun_reply_progress
 where tenant_id=p_tenant and booking_id=p_booking
  and native_reply_digest is not distinct from p_event
  and native_original_digest is not distinct from p_source
  and (p_event is null or job_id=p_job);
 if not found then
  if exists(select 1 from platform_private.mobilerun_reply_progress r
    where r.tenant_id=p_tenant and r.booking_id=p_booking and
     (r.native_reply_digest is null or p_event is null or r.native_reply_digest=p_event
      or (r.job_id=p_job and r.native_original_digest<>p_source))) then
    return jsonb_build_object('status','review');
  end if;
  return null;
 end if;
 if not platform_private.mobilerun_reply_progress_valid(item,false) then item.status:='review';end if;
 return jsonb_build_object('status',item.status,'operationId',item.operation_id,'jobId',item.job_id)
  ||case when item.status='captured' then jsonb_build_object(
     'replyFrameId',item.reply_frame_id,'originalFrameId',item.original_frame_id)
    else '{}'::jsonb end;
end $$;

revoke all on function
 platform_private.mobilerun_reply_progress_valid(platform_private.mobilerun_reply_progress,boolean),
 platform_private.mobilerun_reply_progress_claim(uuid,uuid,uuid,uuid,uuid,uuid,uuid,timestamptz,text,uuid,text,text),
 platform_private.mobilerun_reply_progress_finish(uuid,uuid,uuid,uuid,uuid,text,uuid,uuid,text,text),
 platform_private.mobilerun_reply_progress_lookup(uuid,uuid,uuid,text,text)
 from public,anon,authenticated,service_role;

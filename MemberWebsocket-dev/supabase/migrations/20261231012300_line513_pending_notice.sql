-- TEST #513 / #519. A handoff can finish before every booking is resolved.
-- Keep the old attempt and its reason. Only the desk transaction confirms
-- a booking, and the existing per-recipient outbox owns LINE delivery.
alter table platform_private.mobilerun_desk_items
 drop constraint mobilerun_desk_items_status_check,
 add constraint mobilerun_desk_items_status_check
 check (status in ('pending','confirmed','skipped','retry_pending','needs_review'));

-- Undo the provisional cursor advance for exactly the unfinished code.
-- A later cycle must still re-read the message, prove the original and
-- pass the current route, version, cancellation and notice predicates.
create function platform_private.mobilerun_desk_reopen_message()
returns trigger language plpgsql set search_path='' as $$
declare w record;
begin
 select win.tenant_id,win.room_key,win.plan,encode(sha256(convert_to(left(replace(s.reference::text,'-',''),10),'UTF8')),'hex') as h
 into w
 from platform_private.mobilerun_llm_backend_scans s
 join platform_private.mobilerun_line_windows win on win.batch_id=s.room_scan_id and win.tenant_id=s.tenant_id
 join platform_private.mobilerun_desk_batches b on b.id=new.batch_id and b.tenant_id=win.tenant_id and b.cycle=win.cycle
 where s.id=new.scan_id and s.job_id=new.job_id;
 if found then
  update platform_private.mobilerun_line_messages m
   set delivered=array_remove(m.delivered,w.h),completed_at=null
   where m.tenant_id=w.tenant_id and m.room_key=w.room_key and w.h=any(m.delivered)
    and exists(select 1 from jsonb_array_elements(w.plan->'targets') e where e->>'key'=m.fingerprint);
 end if;
 return new;
end $$;
revoke all on function platform_private.mobilerun_desk_reopen_message() from public,anon,authenticated,service_role;
create trigger mobilerun_desk_reopen_message after update of status on platform_private.mobilerun_desk_items
 for each row when (new.status='retry_pending' and old.status is distinct from new.status)
 execute function platform_private.mobilerun_desk_reopen_message();

-- No submission, a known miss, or the unmatched part of a settled batch
-- can be reconsidered. An ambiguous submission stays fenced for review.
create function platform_private.mobilerun_desk_unfinished(p_submitted timestamptz,p_reason text)
returns text language sql immutable set search_path='' as $$
 select case when p_submitted is null or p_reason in ('not_found','partial','login','menu')
   then 'retry_pending' else 'needs_review' end
$$;
revoke all on function platform_private.mobilerun_desk_unfinished(timestamptz,text) from public,anon,authenticated,service_role;

create or replace function platform_private.mobilerun_desk_close(p_batch uuid,p_reason text)
returns void language plpgsql set search_path='' as $$
declare submitted timestamptz;
begin
 update platform_private.mobilerun_desk_batches set status='closed',outcome=p_reason,finished_at=clock_timestamp()
 where id=p_batch and status<>'closed' returning submitted_at into submitted;
 if found then
  update platform_private.mobilerun_desk_items
   set status=platform_private.mobilerun_desk_unfinished(submitted,p_reason),
       reason=case when p_reason='confirmed' then 'unverified' else p_reason end
   where batch_id=p_batch and status='pending';
 end if;
 update platform_private.mobilerun_desk_runtime set active=null where singleton and active=p_batch;
end $$;
revoke all on function platform_private.mobilerun_desk_close(uuid,text) from public,anon,authenticated,service_role;

-- These functions also contain the signed lease, original and role
-- checks. Refuse to install against a different definition.
do $patch$
declare d text; anchor text;
begin
 d:=pg_get_functiondef('platform_private.mobilerun_relay_stop_blocked()'::regprocedure);
 anchor:='select 1 from platform_private.mobilerun_booking_relay_jobs where stop_review_pending';
 if length(d)-length(replace(d,anchor,''))<>length(anchor) then raise exception 'LINE513_STOP_FENCE_DRIFT';end if;
 -- An orphan from a prior boot with no provider task cannot own a new
 -- managed boot of the same tenant. Leave its review record untouched.
 execute replace(d,anchor,$fence$select 1 from platform_private.mobilerun_booking_relay_jobs j
  where j.stop_review_pending and not exists(
   select 1 from platform_private.mobilerun_reply_runtime u
   join platform_private.mobilerun_booking_relay_lanes l on l.tenant_id=u.cycle_tenant
   where u.singleton and u.cycle_managed and u.phone_cycle is not null and u.cycle_tenant=j.tenant_id
    and l.enabled and l.phase='owned' and l.lease_id is not null and l.lease_until>clock_timestamp()
    and j.status='review' and j.failure_reason='uncertain' and j.provider_task_id is null
    and j.review_lease is null and j.updated_at<u.cycle_started_at)$fence$);

 d:=pg_get_functiondef('public.mobilerun_desk_worker(uuid,text,uuid,uuid,text,text)'::regprocedure);
 anchor:='set status=''skipped'',reason=''inactive''';
 if length(d)-length(replace(d,anchor,''))<>length(anchor) then raise exception 'LINE513_DESK_INACTIVE_DRIFT';end if;
 execute replace(d,anchor,'set status=''retry_pending'',reason=''inactive''');

 d:=pg_get_functiondef('platform_private.mobilerun_llm_scan_finish(uuid,uuid,uuid,uuid,text,text,text,text,text)'::regprocedure);
 anchor:='case when enabled then ''pending'' else ''skipped'' end';
 if length(d)-length(replace(d,anchor,''))<>length(anchor) then raise exception 'LINE513_DESK_LIMIT_DRIFT';end if;
 execute replace(d,anchor,'case when enabled then ''pending'' else ''retry_pending'' end');

 -- A discarded or negative observation belongs only to the current scan.
 d:=pg_get_functiondef('platform_private.mobilerun_llm_finish_room(platform_private.mobilerun_llm_backend_scans,uuid,jsonb)'::regprocedure);
 anchor:=$skip$update platform_private.mobilerun_llm_backend_scans s set reply_skipped=true
   where s.room_scan_id=lead.id and s.tenant_id=lead.tenant_id and s.device_id=lead.device_id
    and s.route_identity_id=lead.route_identity_id and lead.navigation_task_id is not null
    and s.status='discarded' and s.split_size is null
    and (s.model_task_id is not null or
     (p_results @> jsonb_build_array(jsonb_build_object('scanId',s.id,'skipped',true))
      and (select count(*)=1 and bool_and(proof=jsonb_build_object('scanId',s.id,'skipped',true))
           from jsonb_array_elements(p_results) proof where proof->>'scanId'=s.id::text)));$skip$;
 if length(d)-length(replace(d,anchor,''))<>length(anchor) then raise exception 'LINE513_REPLY_SKIP_DRIFT';end if;
 execute replace(d,anchor,'');

 d:=pg_get_functiondef('platform_private.mobilerun_llm_configured_source_matches(uuid,uuid,uuid,uuid,uuid,text,timestamptz)'::regprocedure);
 anchor:='desk.status=''skipped''';
 if length(d)-length(replace(d,anchor,''))<>length(anchor) then raise exception 'LINE513_REVIEW_DRIFT';end if;
 d:=replace(d,anchor,'desk.status in (''skipped'',''needs_review'')');

 -- A technician confirmation has its own event key. A missing member
 -- delivery is for the outbox to resolve, even after a partial delivery.
 anchor:=$member$n.channel='member' and n.event_key like b.id::text||':confirmed:%%'$member$;
 if length(d)-length(replace(d,anchor,''))<>length(anchor) then raise exception 'LINE513_NOTICE_DRIFT';end if;
 execute replace(d,anchor,$notice$n.channel in ('member','technician')
      and split_part(n.event_key,':',2)='confirmed'$notice$);
end $patch$;

-- Recover only outstanding versions. Leave settled history, cancelled
-- bookings and any existing confirmation evidence alone. No dispatch,
-- booking writes, replay or device start is performed here.
do $repair$
declare t record;
begin
 for t in select tenant.id,tenant.runtime_schema from platform_private.tenants tenant
  where tenant.runtime_schema='business_'||replace(tenant.id::text,'-','')
   and exists(select 1 from platform_private.mobilerun_llm_backend_scans s
    where s.tenant_id=tenant.id and (s.reply_skipped or exists(
     select 1 from platform_private.mobilerun_desk_items i where i.scan_id=s.id and i.status='skipped')))
 loop
  execute format($sql$
   with outstanding as (
    select s.id,s.job_id from platform_private.mobilerun_llm_backend_scans s
    join platform_private.mobilerun_booking_relay_jobs j on j.id=s.job_id and j.tenant_id=s.tenant_id
    join %1$I.bookings b on b.id=j.booking_id and b.updated_at=j.booking_version
    where s.tenant_id=$1 and j.event_kind='created' and j.status='sent'
     and b.status='pending' and b.confirmed_at is null and b.cancellation_requested_at is null
     and b.start_at>timezone('Asia/Taipei',clock_timestamp())
     and not exists(select 1 from %1$I.booking_audit_events a where a.target_type='booking'
      and a.target_id=b.id::text and a.action='BOOKING_CONFIRMED' and a.result='success')
     and not exists(select 1 from %1$I.notice_outbox n where n.booking_id=b.id
      and n.channel in ('member','technician') and split_part(n.event_key,':',2)='confirmed')
   ), released as (
    update platform_private.mobilerun_llm_backend_scans s set reply_skipped=false
     from outstanding o where s.id=o.id and s.reply_skipped
   )
   update platform_private.mobilerun_desk_items i
    set status=platform_private.mobilerun_desk_unfinished(b.submitted_at,i.reason)
    from outstanding o,platform_private.mobilerun_desk_batches b
    where i.scan_id=o.id and i.job_id=o.job_id and i.batch_id=b.id and b.tenant_id=$1
     and b.status='closed' and i.status='skipped' and i.confirmed_at is null
  $sql$,t.runtime_schema) using t.id;
 end loop;
end $repair$;

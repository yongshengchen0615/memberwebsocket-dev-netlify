-- TEST #952. Read-only necessary conditions for a server-known delivery.
-- No lookup by displayed code, no native identity or permission inferred.
-- This cannot authorize a scan, confirmation or notice. A future authorized
-- caller must still bind the real room, original text, sender, reply, lease
-- and recipient, and revalidate under lock before any state transition.
create function platform_private.mobilerun_quote_source_matches(
 p_reference uuid,p_tenant uuid,p_booking uuid,p_destination uuid,
 p_epoch uuid,p_chat text,p_booking_version timestamptz
) returns boolean language plpgsql security invoker set search_path='' as $fn$
declare
 prefix text;
 shop_schema text;
 eligible boolean;
begin
 if p_reference is null or p_tenant is null or p_booking is null or p_destination is null
  or p_epoch is null or nullif(btrim(p_chat),'') is null or p_booking_version is null
  or not isfinite(p_booking_version) then return false;end if;

 -- Probe the existing reply_reference btree, not a text projection of every
 -- row. A collision in ANY tenant (even on an inactive booking) disqualifies both.
 prefix:=left(replace(p_reference::text,'-',''),10);
 if exists(select 1 from platform_private.mobilerun_dispatch_events e
  where e.reply_reference between (prefix||repeat('0',22))::uuid and (prefix||repeat('f',22))::uuid
   and e.reply_reference<>p_reference) then return false;end if;

 -- mobilerun_event_destination_once admits only one created job per room.
 select t.runtime_schema into shop_schema
 from platform_private.tenants t
 join platform_private.mobilerun_dispatch_events e on e.tenant_id=t.id and e.booking_id=p_booking
 join platform_private.mobilerun_booking_relay_jobs j
   on j.tenant_id=e.tenant_id and j.booking_id=e.booking_id and j.event_kind=e.event_kind
 join platform_private.mobilerun_destination_bindings d on d.id=j.destination_id and d.chat_name=j.chat_name
 where t.id=p_tenant and t.features->'booking'='true'::jsonb
  and (t.runtime_schema='business_'||replace(t.id::text,'-','')
    or (t.id=public.mobilerun_relay_test_tenant() and t.runtime_schema='business_0870f970075f444dba5388374ffc2706'))
  and e.event_kind='created' and e.reply_reference=p_reference
  and j.destination_id=p_destination and j.route_epoch=p_epoch and j.chat_name=p_chat
  and j.status='sent' and j.provider_task_id is not null and j.failure_reason is null
  and j.booking_version=p_booking_version
  and j.pending_room_cancel is null and not j.stop_review_pending
  and not exists(select 1 from platform_private.mobilerun_dispatch_events x
   where x.tenant_id=t.id and x.booking_id=p_booking and x.event_kind='cancelled')
  -- #895 verifies dedicated, non-acceptance, live tenant, route, lane and contact grant.
  and platform_private.mobilerun_pair_route_current(j)
  -- Titles are unique only within one list. Reject ambiguous active names.
  and not exists(select 1 from platform_private.mobilerun_destination_bindings other
   where other.active and other.id<>j.destination_id and other.chat_name=j.chat_name);
 if shop_schema is null then return false;end if;

 execute format($sql$
  select exists(select 1 from %1$I.bookings b
   where b.id=$1 and b.updated_at=$2 and b.status='pending' and b.confirmed_at is null
    and b.contact_source='member' and b.member_id is not null and left(b.request_id,5)='BOOK-'
    and b.receipt_submission_id is null and b.start_at>timezone('Asia/Taipei',clock_timestamp())
    and (b.cancellation_requested_at is null or b.cancellation_reviewed_at is not null)
    -- The normal confirmation trigger can immediately enqueue a second,
    -- late reminder. Never choose such a row for a one-notice operation.
    and (b.reminder_enabled is false or b.reminder_lead_hours is null or
     platform_private.booking_reminder_due(b.start_at,b.reminder_time,b.reminder_lead_hours)>clock_timestamp())
    and not exists(select 1 from %1$I.booking_audit_events a
     where a.target_type='booking' and a.target_id=b.id::text and a.action='BOOKING_CONFIRMED' and a.result='success')
    and not exists(select 1 from %1$I.notice_outbox n
     where n.booking_id=b.id and n.channel='member' and n.event_key like b.id::text||':confirmed:%%'))
 $sql$,shop_schema) into eligible using p_booking,p_booking_version;
 return eligible is true;
exception when undefined_table or undefined_column or invalid_schema_name then return false;
end $fn$;
revoke all on function platform_private.mobilerun_quote_source_matches(uuid,uuid,uuid,uuid,uuid,text,timestamptz)
 from public,anon,authenticated,service_role;

-- TEST-only: direct cancellation by the member who owns a future pending/confirmed booking.
-- Frontdesk settings are not cancellation authority. Legacy pending requests are withdrawn without cancelling bookings.
-- The SQL release runner wraps this migration in its own transaction.
create or replace function public.platform_member_direct_cancel_booking(
  p_tenant_id uuid,
  p_booking_id uuid,
  p_member_id uuid,
  p_actor text,
  p_expected_updated_at timestamptz default null
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $function$
declare
  t platform_private.tenants;
  q platform_private.admin_qualifications;
  b record;
  m record;
  updated record;
  cancelled_at timestamptz := clock_timestamp();
begin
  if p_tenant_id is null or p_booking_id is null or p_member_id is null
     or p_actor is null or p_actor !~ '^U[0-9a-f]{32}$' then
    raise exception 'BOOKING_INVALID_INPUT';
  end if;

  -- Preserve the existing global qualification -> tenant -> booking lock
  -- order, feature grant and expiry checks; frontdesk no longer decides
  -- whether the member may cancel their own booking.
  select * into t from platform_private.tenants where id=p_tenant_id;
  if not found then raise exception 'BOOKING_UNAVAILABLE';end if;
  select * into q from platform_private.admin_qualifications
    where applicant_line_user_id=t.owner_line_user_id for share;
  if not found or q.status<>'approved' then raise exception 'BOOKING_UNAVAILABLE';end if;
  select * into t from platform_private.tenants
    where id=p_tenant_id and owner_line_user_id=q.applicant_line_user_id for share;
  if not found or t.status<>'active' or t.runtime_schema is null
     or t.features->>'booking' is distinct from 'true'
     or t.expires_at<=clock_timestamp() then
    raise exception 'BOOKING_UNAVAILABLE';
  end if;

  execute format(
    'select id from %I.members where id=$1 and line_user_id=$2 and status=''active'' and membership_status=''active'' for share',
    t.runtime_schema
  ) into m using p_member_id,p_actor;
  if m.id is null then raise exception 'MEMBERSHIP_REQUIRED'; end if;

  execute format(
    'select id,member_id,status,start_at,updated_at,cancelled_by,cancellation_requested_by,'||
    'cancellation_requested_at,cancellation_reviewed_at,cancellation_reviewed_by from %I.bookings '||
    'where id=$1 and member_id=$2 for update',
    t.runtime_schema
  ) into b using p_booking_id,p_member_id;
  if b.id is null then raise exception 'BOOKING_NOT_FOUND'; end if;

  -- Retry after a successful response can never duplicate status transitions,
  -- point/ticket releases, audit events or LINE outbox entries.
  if b.status='cancelled' and b.cancelled_by=p_actor
     and (b.cancellation_requested_by=p_actor or b.cancellation_reviewed_by='system:member-direct')
     and b.cancellation_reviewed_at is not null then
    return jsonb_build_object('bookingId',b.id,'status','cancelled',
                              'alreadyCancelled',true,'updatedAt',b.updated_at);
  end if;
  if b.status not in ('pending','confirmed') then raise exception 'BOOKING_NOT_CANCELLABLE'; end if;
  if b.start_at is null or b.start_at <= (clock_timestamp() at time zone 'Asia/Taipei') then
    raise exception 'BOOKING_TIME_PASSED';
  end if;
  if p_expected_updated_at is not null and b.updated_at <> p_expected_updated_at then
    raise exception 'BOOKING_CONFLICT';
  end if;

  execute format(
    'update %I.bookings set status=''cancelled'',cancelled_by=$1,cancelled_at=$2,'||
    'cancellation_requested_at=case when cancellation_reviewed_by=''system:legacy-request-withdrawn'' then $2 else coalesce(cancellation_requested_at,$2) end,'||
    'cancellation_requested_by=case when cancellation_reviewed_by=''system:legacy-request-withdrawn'' then $1 else coalesce(cancellation_requested_by,$1) end,'||
    'cancellation_source_status=$3,cancellation_reviewed_at=$2,'||
    'cancellation_reviewed_by=''system:member-direct'',cancellation_decision=''approved'' '||
    'where id=$4 and member_id=$5 and status=$3 and updated_at=$6 '||
    'returning id,status,updated_at',
    t.runtime_schema
  ) into updated using p_actor,cancelled_at,b.status,p_booking_id,p_member_id,b.updated_at;

  if updated.id is null then raise exception 'BOOKING_CONFLICT'; end if;
  -- The cancellation notification uses the canonical member-direct marker
  -- in the row. Record the audit after the update, still atomically, so the
  -- relay audit trigger sees the cancelled booking and retracts any unsent
  -- creation jobs. The later per-room migration relays cancellation only
  -- to currently authorized destinations with a proven original delivery.
  execute format(
    'insert into %I.booking_audit_events '||
    '(actor_line_user_id,actor_role,action,target_type,target_id,result,metadata) '||
    'values($1,''member'',''BOOKING_CANCELLED_DIRECT'',''booking'',$2,''success'',$3)',
    t.runtime_schema
  ) using p_actor,p_booking_id,jsonb_build_object('mode','member-direct','sourceStatus',b.status);

  return jsonb_build_object('bookingId',updated.id,'status',updated.status,
                            'alreadyCancelled',false,'updatedAt',updated.updated_at);
end;
$function$;

revoke all on function public.platform_member_direct_cancel_booking(uuid,uuid,uuid,text,timestamptz)
  from public,anon,authenticated;
grant execute on function public.platform_member_direct_cancel_booking(uuid,uuid,uuid,text,timestamptz)
  to service_role;
comment on function public.platform_member_direct_cancel_booking(uuid,uuid,uuid,text,timestamptz) is
  'Service-role-only, tenant-locked member cancellation. Requires booking grant and active tenant/owner/member; releases benefits and enqueues eligible administrator notice atomically.';


-- Keep old management and frontdesk-era transitions unchanged. Introduce a
-- branch only for the new member-direct marker, before the member fanout.
-- Patch live tenant definitions in place (do not replace with a generic
-- template, since deployed tenants can have additional guard patches).
do $patch$
declare tpl jsonb; f jsonb; functions jsonb:='[]'; definition text;
  tenant_definition text; tenant_marker text; tenant_addition text; business record;
  affected integer:=0;
  marker constant text := $marker$  elsif event_kind in ('confirmed','modified_by_admin','completed','rejected','cancelled','cancellation_rejected') then$marker$;
  addition constant text := $fanout$  elsif event_kind = 'cancelled'
     and NEW.cancellation_reviewed_by = 'system:member-direct' then
    admin_message := '【取消預約】' || E'\n' || admin_details;
    insert into public.notice_outbox(booking_id,event_key,channel,recipient,message_text)
      select NEW.id,event_id,'admin',a.line_user_id,left(admin_message,8000)
      from public.admins a
      where a.status='active' and a.role='admin'
        and a.line_user_id ~ '^U[0-9a-f]{32}$'
      on conflict (event_key,channel,recipient) do nothing;
  elsif event_kind in ('confirmed','modified_by_admin','completed','rejected','cancelled','cancellation_rejected') then$fanout$;
begin
  select snapshot into strict tpl from platform_private.business_templates
    where version='business-v1-20261019' for update;
  for f in select value from jsonb_array_elements(tpl->'functions') loop
    if f->>'name'='notice_enqueue' then
      definition:=f->>'definition';
      if length(definition)-length(replace(definition,marker,''))<>length(marker) then
        raise exception 'MEMBER_DIRECT_NOTICE_TEMPLATE_DRIFT';
      end if;
      f:=jsonb_set(f,'{definition}',to_jsonb(replace(definition,marker,addition)));
      for business in select runtime_schema from platform_private.tenants
                        where runtime_schema is not null loop
        select pg_get_functiondef(to_regprocedure(format('%I.notice_enqueue()',business.runtime_schema)))
          into strict tenant_definition;
        tenant_marker:=replace(marker,'public.',format('%I.',business.runtime_schema));
        tenant_addition:=replace(addition,'public.',format('%I.',business.runtime_schema));
        if length(tenant_definition)-length(replace(tenant_definition,tenant_marker,''))<>length(tenant_marker) then
          raise exception 'MEMBER_DIRECT_NOTICE_TENANT_DRIFT: %',business.runtime_schema;
        end if;
        execute replace(tenant_definition,tenant_marker,tenant_addition);
      end loop;
      affected:=affected+1;
    end if;
    functions:=functions||jsonb_build_array(f);
  end loop;
  if affected<>1 then raise exception 'MEMBER_DIRECT_NOTICE_TEMPLATE_MISSING';end if;
  update platform_private.business_templates
    set snapshot=jsonb_set(tpl,'{functions}',functions)
    where version='business-v1-20261019';
end $patch$;

-- Technician trigger runs separately from notice_enqueue (deferred at
-- commit). Suppress only the new member-direct event, never other events.
do $patch$
declare src text;
  marker constant text := $mark$elsif TG_TABLE_NAME='bookings' and TG_OP='UPDATE' then$mark$;
begin
  select pg_get_functiondef('platform_private.enqueue_technician_booking_notice()'::regprocedure) into strict src;
  if length(src)-length(replace(src,marker,''))<>length(marker) then
    raise exception 'MEMBER_DIRECT_TECHNICIAN_NOTICE_DRIFT';
  end if;
  execute replace(src,marker,marker||E'\n   if NEW.cancellation_reviewed_by = ''system:member-direct'' then return null;end if;');
end $patch$;

-- Retire the legacy request-writing route at the database boundary, including
-- stale Edge instances still calling the old RPC. Extend the existing update
-- trigger rather than weakening its immutable-pending rule. Hold the same
-- booking table write lock until data cleanup and guard installation commit,
-- so no new legacy request can slip between them.
do $retire$
declare tpl jsonb; f jsonb; functions jsonb:='[]'; src text; tenant_src text; s text; changed int:=0;
  guard_anchor constant text := $anchor$begin
  if old.cancellation_requested_at is not null$anchor$;
  guard_replacement constant text := $replacement$begin
  if new.status in ('pending','confirmed')
     and new.cancellation_requested_at is not null
     and new.cancellation_reviewed_at is null
     and (old.cancellation_requested_at is null or old.cancellation_reviewed_at is not null) then
    raise exception 'CANCELLATION_APPROVAL_RETIRED';
  end if;
  if old.status in ('pending','confirmed')
     and old.cancellation_requested_at is not null
     and old.cancellation_reviewed_at is null
     and new.cancellation_reviewed_at is not null
     and new.cancellation_reviewed_by = 'system:legacy-request-withdrawn'
     and new.cancellation_decision is null
     and new.cancellation_requested_at is null
     and new.cancellation_requested_by is null
     and new.cancellation_source_status is null
     and (to_jsonb(new)-array['cancellation_reviewed_at','cancellation_reviewed_by','cancellation_decision','cancellation_requested_at','cancellation_requested_by','cancellation_source_status','updated_at','start_at','end_at'])
         = (to_jsonb(old)-array['cancellation_reviewed_at','cancellation_reviewed_by','cancellation_decision','cancellation_requested_at','cancellation_requested_by','cancellation_source_status','updated_at','start_at','end_at']) then
    return new;
  end if;
  if old.cancellation_requested_at is not null$replacement$;
  claim_anchor constant text := $anchor$and b.cancellation_decision = 'rejected'$anchor$;
  claim_replacement constant text := $replacement$and (b.cancellation_decision = 'rejected' or b.cancellation_reviewed_by = 'system:legacy-request-withdrawn')$replacement$;
  anchor text; replacement text; signature text; tenant_signature text;
begin
  select snapshot into strict tpl from platform_private.business_templates where version='business-v1-20261019' for update;
  for s in select runtime_schema from platform_private.tenants where runtime_schema is not null order by runtime_schema loop
    execute format('lock table %I.bookings in share row exclusive mode',s);
  end loop;
  for f in select value from jsonb_array_elements(tpl->'functions') loop
    if f->>'name' in ('guard_pending_booking_cancellation','claim_booking_notifications') then
      if f->>'name'='guard_pending_booking_cancellation' then
        anchor:=guard_anchor;replacement:=guard_replacement;signature:='guard_pending_booking_cancellation()';
      else
        anchor:=claim_anchor;replacement:=claim_replacement;signature:='claim_booking_notifications(integer)';
      end if;
      src:=f->>'definition';
      if length(src)-length(replace(src,anchor,''))<>length(anchor) then
        raise exception 'CANCELLATION_RETIRE_TEMPLATE_DRIFT: %',signature;
      end if;
      f:=jsonb_set(f,'{definition}',to_jsonb(replace(src,anchor,replacement)));
      for s in select runtime_schema from platform_private.tenants where runtime_schema is not null loop
        tenant_signature:=signature;
        -- v2/v3 wrappers share the current core. Never replace a wrapper
        -- with the old template implementation or remove its routing guards.
        if f->>'name'='claim_booking_notifications' then
          if to_regprocedure(format('%I.claim_booking_notifications_core_v3(integer,boolean,boolean)',s)) is not null then
            tenant_signature:='claim_booking_notifications_core_v3(integer,boolean,boolean)';
          elsif to_regprocedure(format('%I.claim_booking_notifications_core(integer,boolean)',s)) is not null then
            tenant_signature:='claim_booking_notifications_core(integer,boolean)';
          end if;
        end if;
        select pg_get_functiondef(to_regprocedure(format('%I.%s',s,tenant_signature))) into strict tenant_src;
        if length(tenant_src)-length(replace(tenant_src,anchor,''))<>length(anchor) then
          raise exception 'CANCELLATION_RETIRE_TENANT_DRIFT: % %',s,tenant_signature;
        end if;
        execute replace(tenant_src,anchor,replacement);
      end loop;
      changed:=changed+1;
    end if;
    functions:=functions||jsonb_build_array(f);
  end loop;
  if changed<>2 then raise exception 'CANCELLATION_RETIRE_TEMPLATE_MISSING';end if;
  update platform_private.business_templates set snapshot=jsonb_set(tpl,'{functions}',functions)
    where version='business-v1-20261019';
end $retire$;

-- The user retired legacy approval requests, not the bookings or their
-- historical records. Closing a request is neither approval nor rejection:
-- archive the exact original fields in the system audit and remove the
-- active request pointer. Keep its booking status/reservations/points and
-- admin history intact; confirmed bookings can continue reminders.
-- Pending outbound requests are superseded without creating a cancellation
-- notice. Accepted/failed/in-flight outcomes are never rewritten.
do $withdraw$
declare s text;
begin
  for s in select runtime_schema from platform_private.tenants where runtime_schema is not null loop
    execute format($sql$
      with targets as materialized (
        select id,status,cancellation_requested_at,cancellation_requested_by,cancellation_source_status
        from %1$I.bookings
        where status in ('pending','confirmed')
          and cancellation_requested_at is not null
          and cancellation_reviewed_at is null
        for update
      ), closed as (
        update %1$I.bookings b
        set cancellation_reviewed_at=clock_timestamp(),
            cancellation_reviewed_by='system:legacy-request-withdrawn',
            cancellation_decision=null,
            cancellation_requested_at=null,
            cancellation_requested_by=null,
            cancellation_source_status=null
        from targets t where b.id=t.id
        returning t.id,t.status,t.cancellation_requested_at,t.cancellation_requested_by,t.cancellation_source_status
      ), audit as (
        insert into %1$I.booking_audit_events(actor_line_user_id,actor_role,action,target_type,target_id,result,metadata)
          select 'system:legacy-request-withdrawn','system','BOOKING_CANCELLATION_REQUEST_WITHDRAWN','booking',id::text,'success',
            jsonb_build_object('reason','direct_cancellation_replaces_approval',
              'sourceStatus',cancellation_source_status,'bookingStatus',status,
              'requestedAt',cancellation_requested_at,'requestedBy',cancellation_requested_by)
          from closed
      )
      update %1$I.notice_outbox o
      set status='skipped',last_error='Superseded by withdrawal of legacy cancellation request'
      from closed c
      where o.booking_id=c.id and o.status='pending'
        and o.event_key like c.id::text||':cancellation_requested:%%'
    $sql$,s);
  end loop;
end $withdraw$;

notify pgrst,'reload schema';

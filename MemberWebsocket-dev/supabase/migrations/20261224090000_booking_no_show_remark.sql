create or replace function platform_private.mark_booking_no_show(s text,p_actor text,p_role text,
 p_booking_id uuid,p_expected_updated_at timestamptz,p_note text)
returns jsonb language plpgsql set search_path='' as $core$
declare b record; n bigint; marked timestamptz; retry boolean;
begin
 if p_role is null or p_role not in ('admin','platform-root') or p_actor is null then raise exception 'ADMIN_REQUIRED'; end if;
 execute format('select id,status,updated_at,start_at,member_id,no_show_at,receipt_submission_id,request_id,
   cancellation_requested_at,cancellation_reviewed_at from %I.bookings where id=$1 for update',s)
   into b using p_booking_id;
 get diagnostics n=row_count;
 if n<>1 or (p_role='platform-root' and b.member_id is null) then raise exception 'BOOKING_NOT_FOUND'; end if;
 if b.receipt_submission_id is not null or b.request_id like 'receipt-register:%' then raise exception 'BOOKING_NO_SHOW_NOT_ALLOWED'; end if;
 if b.status='no_show' then
  -- A stale request from an earlier mark/revoke cycle cannot be mistaken
  -- for an idempotent retry of this cycle.
  execute format('select exists(select 1 from %I.booking_audit_events where action=''BOOKING_NO_SHOW''
    and target_id=$1 and result=''success'' and metadata->>''noShowAt'' is not null
    and (metadata->>''noShowAt'')::timestamptz=$2 and (metadata->>''previousUpdatedAt'')::timestamptz=$3)',s)
    into retry using b.id::text,b.no_show_at,p_expected_updated_at;
  if not retry and b.updated_at is distinct from p_expected_updated_at then raise exception 'BOOKING_CONFLICT';end if;
  return jsonb_build_object('alreadyApplied',true);
 end if;
 if b.status not in ('pending','confirmed') then raise exception 'BOOKING_NO_SHOW_NOT_ALLOWED'; end if;
 if b.cancellation_requested_at is not null and b.cancellation_reviewed_at is null then raise exception 'BOOKING_CANCELLATION_PENDING'; end if;
 if p_expected_updated_at is null or not isfinite(p_expected_updated_at) or b.updated_at<>p_expected_updated_at then raise exception 'BOOKING_CONFLICT'; end if;
 if b.start_at is null or b.start_at>=(clock_timestamp() at time zone 'Asia/Taipei') then raise exception 'BOOKING_NO_SHOW_TOO_EARLY'; end if;
 if p_note is null or length(p_note)>500 then raise exception 'INVALID_ADMIN_NOTE'; end if;
 marked:=greatest(clock_timestamp(),b.no_show_at+interval '1 microsecond');
 -- The state transition guard authorizes re-marking only from this
 -- transaction's scoped writer, never by changing status directly.
 execute format('insert into %I.booking_audit_events(actor_line_user_id,actor_role,action,target_type,target_id,result,metadata)
   values($1,$2,''BOOKING_NO_SHOW'',''booking'',$3,''success'',$4)',s)
   using p_actor,case when p_role='platform-root' then 'system' else 'admin' end,b.id::text,
   jsonb_build_object('previousStatus',b.status,'nextStatus','no_show',
     'previousUpdatedAt',b.updated_at,'noShowAt',marked)||
     case when p_role='platform-root' then jsonb_build_object('authority','platform-root') else '{}'::jsonb end;
 execute format('update %I.bookings set status=''no_show'',no_show_at=$4,no_show_by=$2,admin_note=$3 where id=$1',s)
   using b.id,p_actor,p_note,marked;
 return jsonb_build_object('alreadyApplied',false);
end $core$;
revoke all on function platform_private.mark_booking_no_show(text,text,text,uuid,timestamptz,text) from public,anon,authenticated,service_role;

create or replace function platform_private.restore_booking_no_show(s text,p_actor text,p_role text,p_booking uuid,p_expected timestamptz,p_reason text)
returns jsonb language plpgsql security definer set search_path='' as $restore$
declare b record; n integer; changed integer; reason text:=nullif(btrim(p_reason),''); retry boolean;
begin
 if s is null or s!~'^business_[a-f0-9]{32}$' or not exists(select 1 from platform_private.tenants where runtime_schema=s)
  then raise exception 'BUSINESS_FORBIDDEN';end if;
 if p_role is null or p_role not in ('admin','platform-root') or p_actor is null then raise exception 'ADMIN_REQUIRED';end if;
 if p_booking is null or length(reason)>500 then raise exception 'INVALID_APPEAL_REASON';end if;
 if p_expected is null or not isfinite(p_expected) then raise exception 'BOOKING_CONFLICT';end if;
 execute format('select id,status,updated_at,member_id,no_show_at,no_show_by,receipt_submission_id,request_id
   from %I.bookings where id=$1 for update',s) into b using p_booking;
 get diagnostics n=row_count;
 if n<>1 then raise exception 'BOOKING_NOT_FOUND';end if;
 if b.status='confirmed' and b.no_show_at is not null then
   execute format('select exists(select 1 from %I.booking_audit_events where action=''BOOKING_NO_SHOW_REVOKED''
     and target_id=$1 and result=''success'' and (metadata->>''originalNoShowAt'')::timestamptz=$2
     and (metadata->>''previousUpdatedAt'')::timestamptz=$3)',s)
     into retry using b.id::text,b.no_show_at,p_expected;
   if not retry then raise exception 'BOOKING_CONFLICT';end if;
   return jsonb_build_object('alreadyApplied',true);
 end if;
 if b.status<>'no_show' or b.no_show_at is null or b.no_show_by is null
   or b.receipt_submission_id is not null or b.request_id like 'receipt-register:%'
   then raise exception 'BOOKING_NO_SHOW_NOT_ALLOWED';end if;
 if b.updated_at<>p_expected
   then raise exception 'BOOKING_CONFLICT';end if;
 -- Same lock order as mark_booking_no_show and booking_record_no_show.
 if b.member_id is not null then
   execute format('select 1 from %I.members where id=$1 for no key update',s) using b.member_id;
   execute format('update %I.booking_no_show_events set revoked_at=clock_timestamp(),revoked_by=$2,revoke_reason=$3
     where booking_id=$1 and member_id=$4 and revoked_at is null',s) using b.id,p_actor,reason,b.member_id;
   get diagnostics changed=row_count;
   if changed>0 then
     execute format($recalc$
       update %1$I.booking_restrictions r set revoked_at=clock_timestamp(),revoked_by=$2,revoke_reason=$3
       where r.member_id=$1 and r.revoked_at is null and r.ends_at>clock_timestamp()
       and (select count(*) from %1$I.booking_no_show_events e where e.member_id=r.member_id and e.revoked_at is null
       and e.marked_at >= (r.policy_snapshot->>'recording_since')::timestamptz
       and e.occurred_at between r.starts_at-make_interval(days=>(r.policy_snapshot->>'lookback_days')::integer)
       and r.starts_at) < (r.policy_snapshot->>'threshold_count')::integer
     $recalc$,s) using b.member_id,p_actor,reason;
   end if;
 end if;
 -- The trusted audit is in the same transaction. The live clock guard uses
 -- the exact old row revision, never a client-supplied bypass marker.
 execute format('insert into %I.booking_audit_events(actor_line_user_id,actor_role,action,target_type,target_id,result,metadata)
 values($1,$2,''BOOKING_NO_SHOW_REVOKED'',''booking'',$3,''success'',$4)',s)
 using p_actor,case when p_role='platform-root' then 'system' else 'admin' end,b.id::text,
 jsonb_build_object('previousStatus','no_show','nextStatus','confirmed','previousUpdatedAt',b.updated_at,
 'originalNoShowAt',b.no_show_at,'originalNoShowBy',b.no_show_by,'reason',reason);
 execute format('update %I.bookings set status=''confirmed'',confirmed_at=coalesce(confirmed_at,clock_timestamp()),
 confirmed_by=coalesce(confirmed_by,$2) where id=$1 and status=''no_show''',s) using b.id,p_actor;
 get diagnostics n=row_count;
 if n<>1 then raise exception 'BOOKING_CONFLICT';end if;
 return jsonb_build_object('alreadyApplied',false);
end $restore$;
revoke all on function platform_private.restore_booking_no_show(text,text,text,uuid,timestamptz,text) from public,anon,authenticated,service_role;

-- Each mark is a distinct immutable historical event; only one is active.
-- Preserve existing booking and restriction identities, audit records and RLS.
create function platform_private.install_booking_no_show_remark(s text)
returns void language plpgsql security definer set search_path='' as $install$
declare d text; guard_state "char";
begin
 if s is null or s!~'^business_[a-f0-9]{32}$' or not exists(select 1 from platform_private.tenants where runtime_schema=s)
 then raise exception 'BUSINESS_FORBIDDEN';end if;
 if not exists(select 1 from pg_attribute where attrelid=format('%I.booking_no_show_events',s)::regclass and attname='id' and not attisdropped) then
  -- This exclusive schema change is atomic. Existing rows get a stable new
  -- identity; preserve the old restriction-to-event relationship exactly.
  execute format('alter table %I.booking_no_show_events add column id uuid not null default gen_random_uuid()',s);
  execute format('alter table %I.booking_restrictions add column source_event_id uuid',s);
  select tgenabled into guard_state from pg_trigger
   where tgrelid=format('%I.booking_restrictions',s)::regclass and tgname='member_removal_write_guard';
  -- Only this metadata backfill can skip the removal write guard, under the
  -- table's exclusive DDL lock. Restore its prior mode before runtime use.
  if guard_state is not null and guard_state<>'D' then
   execute format('alter table %I.booking_restrictions disable trigger member_removal_write_guard',s);
  end if;
  execute format('update %1$I.booking_restrictions r set source_event_id=e.id from %1$I.booking_no_show_events e where r.source_booking_id=e.booking_id',s);
  if guard_state in ('O','R','A') then
   execute format('alter table %I.booking_restrictions %s trigger member_removal_write_guard',s,
     case guard_state when 'R' then 'enable replica' when 'A' then 'enable always' else 'enable' end);
  end if;
  execute format('alter table %I.booking_restrictions drop constraint booking_restrictions_source_booking_id_fkey, drop constraint booking_restrictions_source_booking_id_key',s);
  execute format('alter table %I.booking_no_show_events drop constraint booking_no_show_events_pkey, add primary key(id), add unique(id,booking_id)',s);
  execute format('alter table %I.booking_no_show_events drop constraint booking_no_show_events_check,
    add constraint booking_no_show_event_revoke_check check(
      (revoked_at is null and revoked_by is null and revoke_reason is null) or
      (revoked_at is not null and revoked_by is not null and (revoke_reason is null or length(btrim(revoke_reason)) between 1 and 500)))',s);
  execute format('create unique index booking_no_show_one_active on %I.booking_no_show_events(booking_id) where revoked_at is null',s);
  execute format('create index booking_no_show_booking_history on %I.booking_no_show_events(booking_id,marked_at desc)',s);
  execute format('alter table %1$I.booking_restrictions alter column source_event_id set not null, add unique(source_event_id),
    add foreign key(source_event_id,source_booking_id) references %1$I.booking_no_show_events(id,booking_id)',s);
 end if;
 -- Reinstall the current booking writer after historical provisioning does
 -- its setup. Its policy, timing, active restriction and lock checks remain.
 execute format($trigger$
 create or replace function %1$I.booking_record_no_show() returns trigger
 language plpgsql set search_path='' as $body$
 declare cfg %1$I.booking_no_show_policy;counted integer;event_id uuid;
 begin
  if new.status<>'no_show' or old.status='no_show' then return null;end if;
  if old.status='confirmed' and old.no_show_at is not null then
   if new.no_show_at is not distinct from old.no_show_at or new.no_show_by is null
   or not exists(select 1 from %1$I.booking_audit_events a where a.action='BOOKING_NO_SHOW'
     and a.result='success' and a.target_id=old.id::text and a.actor_line_user_id=new.no_show_by
     and (a.metadata->>'previousUpdatedAt')::timestamptz=old.updated_at
     and (a.metadata->>'noShowAt')::timestamptz=new.no_show_at)
   then raise exception 'BOOKING_NO_SHOW_NOT_ALLOWED';end if;
  end if;
  perform 1 from %1$I.members where id=new.member_id for no key update;
  select * into strict cfg from %1$I.booking_no_show_policy where id for share;
  if new.start_at is null or (new.start_at at time zone 'Asia/Taipei')+make_interval(mins=>case when cfg.enabled then coalesce(cfg.grace_minutes,0) else 0 end)>=clock_timestamp() then raise exception 'BOOKING_NO_SHOW_TOO_EARLY';end if;
  insert into %1$I.booking_no_show_events(booking_id,member_id,occurred_at,marked_at,marked_by)
   values(new.id,new.member_id,new.start_at at time zone 'Asia/Taipei',coalesce(new.no_show_at,clock_timestamp()),coalesce(new.no_show_by,'system'))
   on conflict(booking_id) where revoked_at is null do nothing returning id into event_id;
  if event_id is null then raise exception 'BOOKING_NO_SHOW_NOT_ALLOWED';end if;
  if not cfg.enabled then return null;end if;
  select count(*) into counted from %1$I.booking_no_show_events where member_id=new.member_id and revoked_at is null
   and marked_at>=cfg.recording_since and occurred_at>=now()-make_interval(days=>cfg.lookback_days) and occurred_at<=now();
  if counted>=cfg.threshold_count and %1$I.booking_active_restriction(new.member_id,now()) is null then
   insert into %1$I.booking_restrictions(member_id,source_booking_id,source_event_id,starts_at,ends_at,policy_snapshot)
    values(new.member_id,new.id,event_id,now(),now()+case cfg.duration_unit when 'months' then make_interval(months=>cfg.duration_count) else make_interval(weeks=>cfg.duration_count) end,to_jsonb(cfg));
  end if;
  return null;
 end $body$
 $trigger$,s);
 -- A transaction that waited on an older lock must never reuse a
 -- version from a previous mark/revoke, including in the same transaction.
 execute format($revision$
 create or replace function %1$I.booking_no_show_transition_revision() returns trigger
 language plpgsql set search_path='' as $body$
 begin
  if old.status is distinct from new.status and (old.status='no_show' or new.status='no_show') then
   new.updated_at:=greatest(clock_timestamp(),old.updated_at+interval '1 microsecond');
  end if;
  return new;
 end $body$;
 drop trigger if exists bookings_zy_no_show_transition_revision on %1$I.bookings;
 create trigger bookings_zy_no_show_transition_revision before update of status on %1$I.bookings
  for each row execute function %1$I.booking_no_show_transition_revision();
 revoke all on function %1$I.booking_no_show_transition_revision() from public,anon,authenticated;
 grant execute on function %1$I.booking_no_show_transition_revision() to service_role;
 $revision$,s);
 d:=pg_get_functiondef(format('%I.admin_booking_no_show(text,text,jsonb)',s)::regprocedure);
 if strpos(d,'p_action<>''revoke'' and reason is null')=0 then
  if strpos(d,'reason:=btrim(p_body->>''reason'');if reason is null or length(reason) not between 1 and 500')=0
  then raise exception 'BOOKING_REMARK_REASON_CONTRACT_CHANGED';end if;
  execute replace(d,'reason:=btrim(p_body->>''reason'');if reason is null or length(reason) not between 1 and 500',
   'reason:=nullif(btrim(p_body->>''reason''),'''');if (p_action<>''revoke'' and reason is null) or length(reason)>500');
 end if;
end $install$;
revoke all on function platform_private.install_booking_no_show_remark(text) from public,anon,authenticated,service_role;

do $upgrade$
declare s text;
begin
 for s in select runtime_schema from platform_private.tenants where runtime_schema is not null order by runtime_schema loop
  perform platform_private.install_booking_no_show_remark(s);
 end loop;
end $upgrade$;

alter function public.platform_provision_business(uuid) rename to platform_provision_before_no_show_remark;
revoke all on function public.platform_provision_before_no_show_remark(uuid) from public,anon,authenticated,service_role;
create function public.platform_provision_business(p_tenant_id uuid)
returns void language plpgsql security definer set search_path='' as $provision$
declare s text;
begin
 perform public.platform_provision_before_no_show_remark(p_tenant_id);
 select runtime_schema into strict s from platform_private.tenants where id=p_tenant_id;
 perform platform_private.install_booking_no_show_remark(s);
end $provision$;
revoke all on function public.platform_provision_business(uuid) from public,anon,authenticated;
grant execute on function public.platform_provision_business(uuid) to service_role;

create or replace function public.platform_root_native_booking_no_show_restore(p_slug text,p_session_hash text,p_booking uuid,p_expected timestamptz,p_note text)
returns jsonb language plpgsql volatile security definer set search_path='' as $root$
declare access jsonb; t platform_private.tenants; result jsonb;
begin
 if p_booking is null or p_expected is null or not isfinite(p_expected) or length(p_note)>500
 then raise exception 'PLATFORM_INVALID_INPUT'; end if;
 access:=public.platform_root_merchant_workbench_session(p_slug,'admin',p_session_hash);
 select * into strict t from platform_private.tenants where id=(access->>'tenantId')::uuid;
 if t.runtime_schema is distinct from ('business_'||replace(t.id::text,'-',''))
 then raise exception 'BUSINESS_FORBIDDEN'; end if;
 access:=platform_private.lock_root_native_workbench_session_target(p_slug,'admin',p_session_hash,t.id,t.runtime_schema);
 select * into strict t from platform_private.tenants where id=t.id;
 if (access->'settingsOnly')='true'::jsonb or t.features->'booking' is distinct from 'true'::jsonb
 then raise exception 'PLATFORM_FEATURE_DISABLED'; end if;
 -- Wait for any concurrent edit first, then recheck workbench expiry.
 execute format('select 1 from %I.bookings where id=$1 for update',t.runtime_schema) using p_booking;
 if (access->>'sessionExpiresAt')::timestamptz<=clock_timestamp() then raise exception 'WORKBENCH_SESSION_INVALID'; end if;
 result:=platform_private.restore_booking_no_show(t.runtime_schema,access->>'actor','platform-root',p_booking,p_expected,p_note);
 if (access->>'sessionExpiresAt')::timestamptz<=clock_timestamp() then raise exception 'WORKBENCH_SESSION_INVALID';end if;
 if result->'alreadyApplied'='false'::jsonb then
   insert into platform_private.audit_events(actor,tenant_id,action,detail)
    values(access->>'actor',t.id,'ROOT_BOOKING_NO_SHOW_REVOKED',jsonb_build_object('bookingId',p_booking));
 end if;
 return jsonb_build_object('booking',jsonb_build_object('bookingId',p_booking,'status','confirmed'),
   'alreadyApplied',result->'alreadyApplied');
end $root$;
revoke all on function public.platform_root_native_booking_no_show_restore(text,text,uuid,timestamptz,text) from public,anon,authenticated;
grant execute on function public.platform_root_native_booking_no_show_restore(text,text,uuid,timestamptz,text) to service_role;
notify pgrst,'reload schema';

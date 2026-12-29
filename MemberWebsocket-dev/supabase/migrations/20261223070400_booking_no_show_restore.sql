-- TEST: revoke a verified missed appointment and return it to confirmed.
-- Do not bypass booking scope, stale revisions, overlap, or settlement guards.
create function platform_private.restore_booking_no_show(s text,p_actor text,p_role text,p_booking uuid,p_expected timestamptz,p_reason text)
returns jsonb language plpgsql security definer set search_path='' as $restore$
declare b record; n integer; changed integer; reason text:=btrim(p_reason);
begin
 if s is null or s!~'^business_[a-f0-9]{32}$' or not exists(select 1 from platform_private.tenants where runtime_schema=s)
  then raise exception 'BUSINESS_FORBIDDEN';end if;
 if p_role not in ('admin','platform-root') or p_actor is null then raise exception 'ADMIN_REQUIRED';end if;
 if p_booking is null or reason is null or length(reason) not between 1 and 500 then raise exception 'INVALID_APPEAL_REASON';end if;
 if p_expected is null or not isfinite(p_expected) then raise exception 'BOOKING_CONFLICT';end if;
 execute format('select id,status,updated_at,member_id,no_show_at,no_show_by,receipt_submission_id,request_id
   from %I.bookings where id=$1 for update',s) into b using p_booking;
 get diagnostics n=row_count;
 if n<>1 then raise exception 'BOOKING_NOT_FOUND';end if;
 if b.status='confirmed' and b.no_show_at is not null then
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

create function platform_private.install_booking_no_show_restore(s text)
returns void language plpgsql security definer set search_path='' as $install$
declare d text; start_at integer; end_at integer;
 anchor constant text:='  if new.status in (''pending'',''confirmed'') and';
 start_marker constant text:='   select * into event from ';
 end_marker constant text:='  elsif p_action=''release'' then';
begin
 if s is null or s!~'^business_[a-f0-9]{32}$' or not exists(select 1 from platform_private.tenants where runtime_schema=s)
  then raise exception 'BUSINESS_FORBIDDEN';end if;
 d:=pg_get_functiondef(format('%I.booking_record_no_show()',s)::regprocedure);
 if strpos(d,'BOOKING_NO_SHOW_NOT_ALLOWED')=0 then
  if length(d)-length(replace(d,'if new.status<>''no_show'' or old.status=''no_show'' then return null;end if;',''))<>length('if new.status<>''no_show'' or old.status=''no_show'' then return null;end if;')
  then raise exception 'BOOKING_RESTORE_EVENT_CONTRACT_CHANGED';end if;
  execute replace(d,'if new.status<>''no_show'' or old.status=''no_show'' then return null;end if;',
   'if new.status<>''no_show'' or old.status=''no_show'' then return null;end if; if old.status=''confirmed'' and old.no_show_at is not null then raise exception ''BOOKING_NO_SHOW_NOT_ALLOWED'';end if;');
 end if;
 d:=pg_get_functiondef(format('%I.enforce_booking_live_clock()',s)::regprocedure);
 if strpos(d,'BOOKING_NO_SHOW_REVOKED')=0 then
 if length(d)-length(replace(d,anchor,''))<>length(anchor) then raise exception 'BOOKING_RESTORE_CLOCK_CONTRACT_CHANGED';end if;
 execute replace(d,anchor,format($guard$
  if tg_op='UPDATE' and old.status='no_show' and new.status='confirmed'
   and (to_jsonb(old)-array['status','updated_at','confirmed_at','confirmed_by','start_at','end_at']) =
       (to_jsonb(new)-array['status','updated_at','confirmed_at','confirmed_by','start_at','end_at'])
   and exists(select 1 from %I.booking_audit_events a where a.target_id=old.id::text
     and a.action='BOOKING_NO_SHOW_REVOKED' and a.result='success'
     and (a.metadata->>'previousUpdatedAt')::timestamptz=old.updated_at)
  then return new;end if;
%s$guard$,s,anchor));
 end if;
 execute format($wrapper$
 create or replace function %1$I.admin_restore_booking_no_show(p_actor text,p_booking uuid,p_expected timestamptz,p_reason text)
 returns jsonb language plpgsql security definer set search_path='' as $body$
 begin
  perform 1 from %1$I.admins where line_user_id=p_actor and role='admin' and status='active' for share;
  if not found then raise exception 'ADMIN_REQUIRED';end if;
  return platform_private.restore_booking_no_show(%1$L,p_actor,'admin',p_booking,p_expected,p_reason);
 end $body$
 $wrapper$,s);
 execute format('revoke all on function %I.admin_restore_booking_no_show(text,uuid,timestamptz,text) from public,anon,authenticated;grant execute on function %I.admin_restore_booking_no_show(text,uuid,timestamptz,text) to service_role',s,s);
 -- Extend the existing administrator risk record action, retaining returned
 -- policy/events/restrictions and old authorization/release behavior.
 d:=pg_get_functiondef(format('%I.admin_booking_no_show(text,text,jsonb)',s)::regprocedure);
 if strpos(d,'admin_restore_booking_no_show')>0 then return;end if;
 start_at:=strpos(d,start_marker);end_at:=strpos(d,end_marker);
 if start_at=0 or end_at<=start_at or strpos(substr(d,start_at,end_at-start_at),'update ')=0
   then raise exception 'BOOKING_RESTORE_RISK_CONTRACT_CHANGED';end if;
 d:=substr(d,1,start_at-1)||format($change$
   changed:=case when (%I.admin_restore_booking_no_show(p_actor,(p_body->>'bookingId')::uuid,
     nullif(p_body->>'expectedUpdatedAt','')::timestamptz,reason)->>'alreadyApplied')::boolean then 0 else 1 end;
 $change$,s)||substr(d,end_at);
 -- The same small event query exposes the exact booking version needed by
 -- the original risk-panel revoke button, with no second member-data read.
 if position('e.*,m.member_code,m.display_name' in d)=0
   or position(format('join %I.members m on m.id=e.member_id',s) in d)=0
 then raise exception 'BOOKING_RESTORE_EVENT_VERSION_CONTRACT_CHANGED';end if;
 d:=replace(replace(d,'e.*,m.member_code,m.display_name','e.*,m.member_code,m.display_name,b.updated_at as booking_updated_at'),
   format('join %I.members m on m.id=e.member_id',s),format('join %1$I.members m on m.id=e.member_id join %1$I.bookings b on b.id=e.booking_id and b.member_id=e.member_id',s));
 execute d;
end $install$;
revoke all on function platform_private.install_booking_no_show_restore(text) from public,anon,authenticated,service_role;

do $upgrade$
declare s text;d text; a constant text:='updated_at,start_at,member_id,receipt_submission_id'; guard constant text:='if b.status not in (''pending'',''confirmed'') then';
begin
 for s in select runtime_schema from platform_private.tenants where runtime_schema is not null loop
  perform platform_private.install_booking_no_show_restore(s);
 end loop;
 d:=pg_get_functiondef('platform_private.mark_booking_no_show(text,text,text,uuid,timestamptz,text)'::regprocedure);
 if length(d)-length(replace(d,a,''))<>length(a) or length(d)-length(replace(d,guard,''))<>length(guard)
 then raise exception 'BOOKING_RESTORE_MARK_CONTRACT_CHANGED';end if;
 execute replace(replace(d,a,a||',no_show_at'),guard,'if b.status=''confirmed'' and b.no_show_at is not null then raise exception ''BOOKING_NO_SHOW_NOT_ALLOWED'';end if;'||E'\n '||guard);
end $upgrade$;

alter function public.platform_provision_business(uuid) rename to platform_provision_before_no_show_restore;
revoke all on function public.platform_provision_before_no_show_restore(uuid) from public,anon,authenticated,service_role;
create function public.platform_provision_business(p_tenant_id uuid)
returns void language plpgsql security definer set search_path='' as $provision$
declare s text;
begin
 perform public.platform_provision_before_no_show_restore(p_tenant_id);
 select runtime_schema into strict s from platform_private.tenants where id=p_tenant_id;
 perform platform_private.install_booking_no_show_restore(s);
end $provision$;
revoke all on function public.platform_provision_business(uuid) from public,anon,authenticated;
grant execute on function public.platform_provision_business(uuid) to service_role;

create function public.platform_root_native_booking_no_show_restore(p_slug text,p_session_hash text,p_booking uuid,p_expected timestamptz,p_note text)
returns jsonb language plpgsql volatile security definer set search_path='' as $root$
declare access jsonb; t platform_private.tenants; result jsonb;
begin
 if p_booking is null or p_expected is null or not isfinite(p_expected) or p_note is null or length(p_note)>500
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

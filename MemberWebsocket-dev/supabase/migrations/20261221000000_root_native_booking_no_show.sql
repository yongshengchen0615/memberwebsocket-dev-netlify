
-- The workbench and ordinary merchant endpoints call one non-public writer.
-- Preserve the existing trigger for grace, event counting and restrictions.
create function platform_private.mark_booking_no_show(s text,p_actor text,p_role text,
 p_booking_id uuid,p_expected_updated_at timestamptz,p_note text)
returns jsonb language plpgsql set search_path='' as $core$
declare b record; n bigint;
begin
 if p_role is null or p_role not in ('admin','platform-root') or p_actor is null then raise exception 'ADMIN_REQUIRED'; end if;
 execute format('select id,status,updated_at,end_at,member_id,receipt_submission_id,request_id,
   cancellation_requested_at,cancellation_reviewed_at from %I.bookings where id=$1 for update',s)
   into b using p_booking_id;
 get diagnostics n=row_count;
 if n<>1 or (p_role='platform-root' and b.member_id is null) then raise exception 'BOOKING_NOT_FOUND'; end if;
 if b.receipt_submission_id is not null or b.request_id like 'receipt-register:%' then raise exception 'BOOKING_NO_SHOW_NOT_ALLOWED'; end if;
 if b.status='no_show' then return jsonb_build_object('alreadyApplied',true); end if;
 if b.status not in ('pending','confirmed') then raise exception 'BOOKING_NO_SHOW_NOT_ALLOWED'; end if;
 if b.cancellation_requested_at is not null and b.cancellation_reviewed_at is null then raise exception 'BOOKING_CANCELLATION_PENDING'; end if;
 if p_expected_updated_at is null or b.updated_at<>p_expected_updated_at then raise exception 'BOOKING_CONFLICT'; end if;
 if b.end_at is null or b.end_at>=(clock_timestamp() at time zone 'Asia/Taipei') then raise exception 'BOOKING_NO_SHOW_TOO_EARLY'; end if;
 if p_note is null or length(p_note)>500 then raise exception 'INVALID_ADMIN_NOTE'; end if;
 execute format('update %I.bookings set status=''no_show'',no_show_at=clock_timestamp(),no_show_by=$2,admin_note=$3 where id=$1',s)
   using b.id,p_actor,p_note;
 execute format('insert into %I.booking_audit_events(actor_line_user_id,actor_role,action,target_type,target_id,result,metadata)
   values($1,$2,''BOOKING_NO_SHOW'',''booking'',$3,''success'',
      jsonb_build_object(''previousStatus'',$4,''nextStatus'',''no_show'')||$5)',s)
   using p_actor,case when p_role='platform-root' then 'system' else 'admin' end,b.id::text,b.status,
      case when p_role='platform-root' then jsonb_build_object('authority','platform-root') else '{}'::jsonb end;
 return jsonb_build_object('alreadyApplied',false);
end $core$;
revoke all on function platform_private.mark_booking_no_show(text,text,text,uuid,timestamptz,text) from public,anon,authenticated,service_role;

create function platform_private.install_shared_booking_no_show(s text)
returns void language plpgsql security definer set search_path='' as $install$
declare original text;
begin
 if s !~ '^business_[0-9a-f]{32}$' then raise exception 'BUSINESS_FORBIDDEN'; end if;
 select pg_get_functiondef(format('%I.admin_mark_booking_no_show(text,uuid,timestamptz,text)',s)::regprocedure)
 into strict original;
 if strpos(original,'return platform_private.mark_booking_no_show(')>0 then return; end if;
 if strpos(original,'BOOKING_NO_SHOW_TOO_EARLY')=0 or strpos(original,'BOOKING_CANCELLATION_PENDING')=0
    or strpos(original,'BOOKING_NO_SHOW_NOT_ALLOWED')=0 or strpos(original,'BOOKING_NO_SHOW'::text)=0
    or strpos(original,'ADMIN_REQUIRED')=0 then raise exception 'BOOKING_NO_SHOW_INSTALL_CONTRACT'; end if;
 execute format($wrapper$
  create or replace function %1$I.admin_mark_booking_no_show(p_actor text,p_booking_id uuid,p_expected_updated_at timestamptz,p_note text default '')
  returns jsonb language plpgsql security definer set search_path='' as $body$
  begin
    perform 1 from %1$I.admins where line_user_id=p_actor and role='admin' and status='active' for share;
    if not found then raise exception 'ADMIN_REQUIRED'; end if;
    return platform_private.mark_booking_no_show(%1$L,p_actor,'admin',p_booking_id,p_expected_updated_at,p_note);
  end $body$
 $wrapper$,s);
end $install$;
revoke all on function platform_private.install_shared_booking_no_show(text) from public,anon,authenticated,service_role;

do $upgrade$
declare s text;
begin
 for s in select runtime_schema from platform_private.tenants where runtime_schema is not null order by runtime_schema loop
  perform platform_private.install_shared_booking_no_show(s);
 end loop;
end $upgrade$;

alter function public.platform_provision_business(uuid) rename to platform_provision_before_shared_no_show;
revoke all on function public.platform_provision_before_shared_no_show(uuid) from public,anon,authenticated,service_role;
create function public.platform_provision_business(p_tenant_id uuid)
returns void language plpgsql security definer set search_path='' as $provision$
declare s text;
begin
 perform public.platform_provision_before_shared_no_show(p_tenant_id);
 select runtime_schema into strict s from platform_private.tenants where id=p_tenant_id;
 perform platform_private.install_shared_booking_no_show(s);
end $provision$;
revoke all on function public.platform_provision_business(uuid) from public,anon,authenticated;
grant execute on function public.platform_provision_business(uuid) to service_role;

create function public.platform_root_native_booking_no_show(p_slug text,p_session_hash text,p_booking uuid,p_expected timestamptz,p_note text)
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
 result:=platform_private.mark_booking_no_show(t.runtime_schema,access->>'actor','platform-root',p_booking,p_expected,p_note);
 if result->'alreadyApplied'='false'::jsonb then
   insert into platform_private.audit_events(actor,tenant_id,action,detail)
    values(access->>'actor',t.id,'ROOT_BOOKING_NO_SHOW',jsonb_build_object('bookingId',p_booking));
 end if;
 return jsonb_build_object('booking',jsonb_build_object('bookingId',p_booking,'status','no_show'),
   'alreadyApplied',result->'alreadyApplied');
end $root$;
revoke all on function public.platform_root_native_booking_no_show(text,text,uuid,timestamptz,text) from public,anon,authenticated;
grant execute on function public.platform_root_native_booking_no_show(text,text,uuid,timestamptz,text) to service_role;


-- Date view uses stored timestamps (including next-day end), not a
-- reconstruction from the appointment's displayed date/time labels.
do $date_view$
declare d text;
 projection constant text:=$col$select b.id,b.booking_date,b.start_time,b.end_time,b.updated_at,b.status,b.party_size,$col$;
 summary constant text:=$col$'updatedAt',b.updated_at,'status',b.status,'partySize',b.party_size,'memberDisplayName',b.display_name,$col$;
begin
 d:=pg_get_functiondef('public.platform_root_native_booking_edit_list(text,text,date)'::regprocedure);
 if length(d)-length(replace(d,projection,''))<>length(projection) or
    length(d)-length(replace(d,summary,''))<>length(summary)
 then raise exception 'ROOT_NO_SHOW_DATE_VIEW_DRIFT'; end if;
 d:=replace(d,projection,projection||'b.start_at,b.end_at,');
 d:=replace(d,summary,summary||'''startAt'',b.start_at,''endAt'',b.end_at,');
 execute d;
end $date_view$;

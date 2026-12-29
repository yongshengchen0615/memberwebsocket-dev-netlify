-- One explicitly selected shared merchant per request. Keep local frontdesk
-- RPCs untouched. Reuse the reviewed transaction bodies with independent
-- authorization, inside the same SQL transaction as the booking mutation.
create function public.platform_shared_frontdesk_bootstrap(
 p_actor text,p_channel_id text,p_issuer text,p_issued_at timestamptz
) returns jsonb language plpgsql security definer set search_path='' as $fn$
declare v_cfg platform_private.shared_frontdesk_portal;v_staff platform_private.shared_frontdesk_staff;v_list jsonb:='[]'::jsonb;
begin
 select * into strict v_cfg from platform_private.shared_frontdesk_portal where singleton=true for share;
 if not v_cfg.enabled then raise exception 'SHARED_FRONTDESK_UNAVAILABLE';end if;
 if p_issuer is distinct from 'https://access.line.me' or p_channel_id is distinct from v_cfg.login_channel_id or coalesce(p_actor,'') !~ '^U[0-9a-f]{32}$'
  or p_issued_at is null or not isfinite(p_issued_at) or p_issued_at>clock_timestamp()+interval '60 seconds'
  or p_issued_at<=coalesce(v_cfg.access_revoked_before,'-infinity'::timestamptz)
 then raise exception 'SHARED_FRONTDESK_AUTH_INVALID';end if;
 select * into v_staff from platform_private.shared_frontdesk_staff where login_channel_id=p_channel_id
   and identity_generation=v_cfg.identity_generation and line_user_id=p_actor for share;
 if v_staff.status='approved' then
  v_list:=public.platform_shared_frontdesk_stores(p_actor,p_channel_id,p_issuer,p_issued_at)->'stores';
 end if;
 return jsonb_build_object('staff',case when v_staff.id is null then null else
   jsonb_build_object('status',v_staff.status,'displayName',v_staff.display_name) end,'stores',v_list);
end $fn$;

-- Resolve the actual reason policy while authorization locks are held.
-- The shared preference never overwrites a merchant's local reason list.
create function platform_private.shared_frontdesk_effective_rejection(t platform_private.tenants)
returns jsonb language sql security invoker set search_path='' as $fn$
 select
  case when exists(select 1 from platform_private.shared_frontdesk_stores s
                   where s.tenant_id=t.id and s.enabled and s.share_rejection_policy)
       then (select coalesce(p.rejection_policy,platform_private.frontdesk_rejection_defaults())
        from platform_private.shared_frontdesk_portal p where singleton=true)
       else coalesce(t.module_line#>'{booking,frontdesk,rejectionSettings}',platform_private.frontdesk_rejection_defaults()) end;
$fn$;

do $shared_booking_core$
declare
 src text;guard_start integer;guard_end integer;header_start integer;
 compile_body text;
 begin_anchor text:=E'\nbegin\n';
 approved_review_anchor text:='if p_action=''sync.status'' then';
 local_tenant_anchor text:='t:=platform_private.frontdesk_tenant(p_tenant_id);';
 original_name text:='public.platform_frontdesk_request(';
 new_name text:='platform_private.execute_shared_frontdesk_booking(';
 audit_anchor text:='jsonb_build_object(''previousStatus'',''pending'',';
 history_anchor text:='where ((actor_role=''frontdesk'' and actor_line_user_id=$2) or (actor_role=''admin'' and $3::uuid is not null)) and action=''BOOKING_REJECTED''';
 history_shared text:='where actor_role=''frontdesk'' and actor_line_user_id=$2 and metadata->>''authority''=''shared'' and action=''BOOKING_REJECTED''';
 duration_anchor text:='platform_private.frontdesk_create_duration_booking(';
 duration_shared text:='platform_private.execute_shared_frontdesk_duration(';
 duration_old_gate text:=' if not exists(';
 duration_new_gate constant text:=$duration_auth$
 if ((platform_private.require_shared_frontdesk_store(p_actor,p_channel_id,'https://access.line.me',p_issued_at,p_tenant_id,'confirm')).runtime_schema) is distinct from p_schema
  or ((platform_private.require_shared_frontdesk_store(p_actor,p_channel_id,'https://access.line.me',p_issued_at,p_tenant_id,'reject')).runtime_schema) is distinct from p_schema
 then raise exception 'SHARED_FRONTDESK_STORE_FORBIDDEN';end if;
$duration_auth$;
 policy_anchor text:='v_policy:=coalesce(t.module_line#>''{booking,frontdesk,rejectionSettings}'',platform_private.frontdesk_rejection_defaults());';
 replay_namespace text:='''frontdesk:booking:''';
 replay_shared text:='''frontdesk:shared-booking:''';
begin
 select pg_get_functiondef('platform_private.frontdesk_create_duration_booking(text,text,text,date,time,integer,text)'::regprocedure)
  into strict src;
 header_start:=position(E'\n RETURNS' in src);
 guard_start:=position(duration_old_gate in src);
 guard_end:=position(' if p_request_id !~' in src);
 if header_start=0 or guard_start<=header_start or guard_end<=guard_start
  or position('platform_private.frontdesk_staff' in substring(src,guard_start,guard_end-guard_start))=0
  or position('FRONTDESK_REVIEW_REQUIRED' in substring(src,guard_start,guard_end-guard_start))=0
 then raise exception 'SHARED_FRONTDESK_LOCAL_DURATION_CONTRACT_DRIFT';end if;
 -- This private writer retains all booking window, pricing, paired-audit
 -- and actual hours checks. Its only change is the exact per-merchant
 -- authorization, rather than looking up a forged legacy staff row.
 execute 'create function '||duration_shared||
  'p_tenant_id uuid,p_channel_id text,p_issued_at timestamptz,p_schema text,p_request_id text,p_actor text,'||
  'p_booking_date date,p_start_time time,p_duration integer,p_note text)'||
  substring(src,header_start,guard_start-header_start)||duration_new_gate||substring(src,guard_end);

 select pg_get_functiondef('public.platform_frontdesk_request(uuid,text,text,timestamptz,text,jsonb)'::regprocedure)
  into strict src;
 header_start:=position(E'\n RETURNS' in src);
 guard_start:=position(begin_anchor in src);
 guard_end:=position(approved_review_anchor in src);
 if header_start=0 or guard_start<=header_start or guard_end<=guard_start
    or position(local_tenant_anchor in left(src,guard_end))=0
    or position('''booking.reject_phone''' in substring(src,guard_end))=0
    or position('''booking.update''' in substring(src,guard_end))=0
  then raise exception 'SHARED_FRONTDESK_LOCAL_BOOKING_CONTRACT_DRIFT';end if;
 compile_body:=substring(src,guard_end);
 -- The paired-rejection branch must recur into the same shared guard.
 if length(compile_body)-length(replace(compile_body,original_name,''))<>length(original_name)
  or length(compile_body)-length(replace(compile_body,audit_anchor,''))<>length(audit_anchor)
  or length(compile_body)-length(replace(compile_body,history_anchor,''))<>length(history_anchor)
  or length(compile_body)-length(replace(compile_body,duration_anchor,''))<>length(duration_anchor)
  or position(replay_namespace in compile_body)=0
  then raise exception 'SHARED_FRONTDESK_LOCAL_REPLAY_CONTRACT_DRIFT';end if;
 compile_body:=replace(compile_body,original_name,new_name);
 compile_body:=replace(compile_body,replay_namespace,replay_shared);
 compile_body:=replace(compile_body,audit_anchor,audit_anchor||'''authority'',''shared'',');
 compile_body:=replace(compile_body,history_anchor,history_shared);
 compile_body:=replace(compile_body,duration_anchor,duration_shared||'p_tenant_id,p_channel_id,p_issued_at,');
 execute 'create function '||new_name||
    'p_tenant_id uuid,p_actor text,p_channel_id text,p_issued_at timestamptz,p_action text,p_body jsonb)'||
    substring(src from header_start for guard_start-header_start)||$guard$
begin
 if p_action='booking.reject_phone' then
  -- The original paired rejection automatically confirms the replacement.
  -- A reject-only clerk cannot indirectly confirm a second appointment.
  perform platform_private.require_shared_frontdesk_store(p_actor,p_channel_id,'https://access.line.me',p_issued_at,p_tenant_id,'confirm');
  t:=platform_private.require_shared_frontdesk_store(p_actor,p_channel_id,'https://access.line.me',p_issued_at,p_tenant_id,'reject');
 elsif p_action='booking.update' and p_body->>'status' in ('confirmed','rejected') then
  t:=platform_private.require_shared_frontdesk_store(p_actor,p_channel_id,'https://access.line.me',p_issued_at,p_tenant_id,
    case when p_body->>'status'='confirmed' then 'confirm' else 'reject' end);
 elsif p_action='history' then
  t:=platform_private.require_shared_frontdesk_store(p_actor,p_channel_id,'https://access.line.me',p_issued_at,p_tenant_id,'reject');
 elsif p_action='sync.status' then
  t:=platform_private.require_shared_frontdesk_store(p_actor,p_channel_id,'https://access.line.me',p_issued_at,p_tenant_id,'read');
 else raise exception 'PLATFORM_INVALID_INPUT';end if;
$guard$||compile_body;

 select pg_get_functiondef('public.platform_frontdesk_rejection_request(uuid,text,text,timestamptz,text,jsonb)'::regprocedure)
  into strict src;
 header_start:=position(E'\n RETURNS' in src);
 if header_start=0 or length(src)-length(replace(src,local_tenant_anchor,''))<>length(local_tenant_anchor)
    or length(src)-length(replace(src,original_name,''))<>2*length(original_name)
    or length(src)-length(replace(src,policy_anchor,''))<>length(policy_anchor)
    or position(replay_namespace in src)=0
 then raise exception 'SHARED_FRONTDESK_LOCAL_REJECTION_CONTRACT_DRIFT';end if;
 compile_body:=substring(src,header_start);
 compile_body:=replace(compile_body,local_tenant_anchor,$guard$
 if v_paired then
  perform platform_private.require_shared_frontdesk_store(p_actor,p_channel_id,'https://access.line.me',p_issued_at,p_tenant_id,'confirm');
 end if;
 t:=platform_private.require_shared_frontdesk_store(p_actor,p_channel_id,'https://access.line.me',p_issued_at,p_tenant_id,'reject');
$guard$);
 compile_body:=replace(compile_body,original_name,new_name);
 compile_body:=replace(compile_body,replay_namespace,replay_shared);
 compile_body:=replace(compile_body,policy_anchor,'v_policy:=platform_private.shared_frontdesk_effective_rejection(t);');
 execute 'create function platform_private.execute_shared_frontdesk_rejection(p_tenant_id uuid,p_actor text,p_channel_id text,'||
  'p_issued_at timestamptz,p_action text,p_body jsonb)'||compile_body;
end $shared_booking_core$;
revoke all on function platform_private.execute_shared_frontdesk_booking(uuid,text,text,timestamptz,text,jsonb),
 platform_private.execute_shared_frontdesk_rejection(uuid,text,text,timestamptz,text,jsonb),
 platform_private.execute_shared_frontdesk_duration(uuid,text,timestamptz,text,text,text,date,time,integer,text),
 platform_private.shared_frontdesk_effective_rejection(platform_private.tenants)
 from public,anon,authenticated,service_role;

-- Private transport: Edge verifies signature/issuer/aud/subject/expiry before
-- setting actor, audience and issued-at; caller never supplies these to Edge.
-- All keys from client inputs are allowlisted; persistent reason snapshots
-- and the trusted dispatch tenant are supplied by SQL, not clients.
create function public.platform_shared_frontdesk_request(
 p_actor text,p_channel_id text,p_issued_at timestamptz,p_slug text,p_action text,p_body jsonb
) returns jsonb language plpgsql security definer set search_path='' as $fn$
declare v_tenant platform_private.tenants;v_id uuid;v_booking_id uuid;v_booking_day date;v_result jsonb;v_cursor_at timestamp;v_cursor_id uuid;
 v_expected timestamptz;v_grant platform_private.shared_frontdesk_grants;v_store platform_private.shared_frontdesk_stores;
 v_staff platform_private.shared_frontdesk_staff;v_allowed text[];
 uuid_pattern constant text:='^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$';
begin
 if jsonb_typeof(p_body) is distinct from 'object' or p_action is null
  or p_action not in ('bookings','history','sync.status','booking.update','booking.reject_phone')
  or coalesce(p_slug,'') !~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*$' or length(p_slug) not between 3 and 40
 then raise exception 'PLATFORM_INVALID_INPUT';end if;
 v_allowed:=case p_action when 'bookings' then array['bookingId','date','cursor'] when 'history' then array['bookingId']
  when 'booking.update' then array['bookingId','expectedUpdatedAt','requestId','status','note','rejectionReason','vacationTechnicianIds']
  when 'booking.reject_phone' then array['bookingId','expectedUpdatedAt','requestId','status','rejectionReason',
   'vacationTechnicianIds','phoneRequestId','startTime','totalDurationMinutes']
  else array[]::text[] end;
 if (p_body-v_allowed)<>'{}'::jsonb or
    (p_body ? 'bookingId' and coalesce(p_body->>'bookingId','') !~ uuid_pattern)
 then raise exception 'PLATFORM_INVALID_INPUT';end if;
 v_booking_id:=(p_body->>'bookingId')::uuid;
 if p_action in ('booking.update','booking.reject_phone') then
  if v_booking_id is null or coalesce(p_body->>'requestId','') !~ uuid_pattern
   or coalesce(p_body->>'status','') not in ('confirmed','rejected')
   or (p_action='booking.reject_phone' and p_body->>'status'<>'rejected')
   or (p_body ? 'note' and (jsonb_typeof(p_body->'note') is distinct from 'string' or length(p_body->>'note')>500))
  then raise exception 'PLATFORM_INVALID_INPUT';end if;
  begin v_expected:=(p_body->>'expectedUpdatedAt')::timestamptz;
  exception when invalid_datetime_format or datetime_field_overflow then raise exception 'PLATFORM_INVALID_INPUT';end;
  if v_expected is null or not isfinite(v_expected) then raise exception 'PLATFORM_INVALID_INPUT';end if;
  if p_action='booking.reject_phone' and (
    coalesce(p_body->>'phoneRequestId','') !~ '^PHONE-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$'
    or coalesce(p_body->>'startTime','') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
    or coalesce(p_body->>'totalDurationMinutes','') !~ '^[1-9][0-9]{0,3}$'
   ) then raise exception 'PLATFORM_INVALID_INPUT';end if;
  if p_body->>'status'='confirmed' and p_body ?| array['rejectionReason','vacationTechnicianIds']
    then raise exception 'PLATFORM_INVALID_INPUT';end if;
 end if;

 -- Do not disclose existence of a foreign slug unless the member has a
 -- current, explicit shared grant. Runtime schema never comes from input.
 select id into v_id from platform_private.tenants where slug=p_slug;
 if p_action='bookings' then
  v_tenant:=platform_private.require_shared_frontdesk_store(p_actor,p_channel_id,'https://access.line.me',p_issued_at,v_id,'read');
  if p_body ? 'date' then
   if coalesce(p_body->>'date','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then raise exception 'PLATFORM_INVALID_INPUT';end if;
   begin v_booking_day:=(p_body->>'date')::date;
   exception when invalid_datetime_format or datetime_field_overflow then raise exception 'PLATFORM_INVALID_INPUT';end;
  end if;
  if p_body ? 'cursor' then
   if v_booking_id is not null or jsonb_typeof(p_body->'cursor') is distinct from 'object'
    or ((p_body->'cursor')-array['id','startAt'])<>'{}'::jsonb
    or coalesce(p_body#>>'{cursor,id}','') !~ uuid_pattern
    or coalesce(p_body#>>'{cursor,startAt}','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,6})?$'
   then raise exception 'PLATFORM_INVALID_INPUT';end if;
   begin v_cursor_at:=(p_body#>>'{cursor,startAt}')::timestamp;
   exception when invalid_datetime_format or datetime_field_overflow then raise exception 'PLATFORM_INVALID_INPUT';end;
   v_cursor_id:=(p_body#>>'{cursor,id}')::uuid;
  end if;
  execute format($queue$
   with candidates as materialized (
    select b.id,b.start_at from %I.bookings b where b.status='pending'
     and ($2::uuid is null or b.id=$2::uuid) and ($3::date is null or b.booking_date=$3::date)
     and ($4::timestamp is null or (b.start_at,b.id)>($4::timestamp,$5::uuid))
    order by b.start_at,b.id limit 51
   ), page as (select id,start_at from candidates order by start_at,id limit 50)
   select jsonb_build_object('bookings',(
     select coalesce(jsonb_agg(platform_private.frontdesk_booking_json($1,id) order by start_at,id),'[]'::jsonb) from page),
     'nextCursor',case when (select count(*) from candidates)>50 then
       (select jsonb_build_object('id',id,'startAt',start_at) from page order by start_at desc,id desc limit 1) end)
  $queue$,v_tenant.runtime_schema) into v_result
    using v_tenant.runtime_schema,v_booking_id,v_booking_day,v_cursor_at,v_cursor_id;
  v_staff:=platform_private.require_shared_frontdesk_staff(p_actor,p_channel_id,'https://access.line.me',p_issued_at);
  select * into strict v_grant from platform_private.shared_frontdesk_grants where tenant_id=v_id and staff_id=v_staff.id;
  select * into strict v_store from platform_private.shared_frontdesk_stores where tenant_id=v_id;
  if v_grant.can_review and v_store.allow_reject then
   v_result:=v_result||jsonb_build_object('rejectionSettings',platform_private.shared_frontdesk_effective_rejection(v_tenant));
  end if;
  return v_result;
 end if;
 if p_action='booking.reject_phone' or (p_action='booking.update' and p_body->>'status'='rejected') then
  v_result:=platform_private.execute_shared_frontdesk_rejection(v_id,p_actor,p_channel_id,p_issued_at,p_action,p_body);
 else
  v_result:=platform_private.execute_shared_frontdesk_booking(v_id,p_actor,p_channel_id,p_issued_at,p_action,p_body);
 end if;
 if p_action in ('booking.update','booking.reject_phone') then
  return v_result||jsonb_build_object('dispatchTenantId',v_id);
 end if;
 return v_result;
end $fn$;
revoke all on function public.platform_shared_frontdesk_bootstrap(text,text,text,timestamptz),
 public.platform_shared_frontdesk_request(text,text,timestamptz,text,text,jsonb)
 from public,anon,authenticated;
grant execute on function public.platform_shared_frontdesk_bootstrap(text,text,text,timestamptz),
 public.platform_shared_frontdesk_request(text,text,timestamptz,text,text,jsonb)
 to service_role;
notify pgrst,'reload schema';

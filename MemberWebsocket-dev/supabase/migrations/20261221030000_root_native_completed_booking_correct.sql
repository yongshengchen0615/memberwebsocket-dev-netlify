-- Separate root entry point using the installed canonical correction and item
-- transactions. Ordinary authorization, ledger semantics and previews stay intact.
create function platform_private.root_correction_replace_once(src text, needle text, replacement text)
returns text language plpgsql immutable set search_path='' as $guard$
begin
 if needle='' or length(src)-length(replace(src,needle,''))<>length(needle)
 then raise exception 'ROOT_CORRECTION_INSTALL_CONTRACT'; end if;
 return replace(src,needle,replacement);
end $guard$;
revoke all on function platform_private.root_correction_replace_once(text,text,text) from public,anon,authenticated,service_role;

create function platform_private.install_root_completed_booking_correction(s text)
returns void language plpgsql set search_path='' as $installer$
declare d text; q text:=format('%I.',s);
begin
 if s !~ '^business_[0-9a-f]{32}$' then raise exception 'BUSINESS_FORBIDDEN'; end if;
 select pg_get_functiondef(format('%I.replace_completed_booking_items(uuid,timestamptz,text,jsonb)',s)::regprocedure) into strict d;
 d:=platform_private.root_correction_replace_once(d,q||'replace_completed_booking_items(',q||'root_replace_completed_booking_items(');
 d:=platform_private.root_correction_replace_once(d,
   format($src$  if not exists (
    select 1 from %I.admins as a
    where a.line_user_id = p_actor and a.role = 'admin' and a.status = 'active'
  ) then raise exception 'ADMIN_REQUIRED'; end if;$src$,s),
   $src$  if nullif(p_actor,'') is null then raise exception 'ADMIN_REQUIRED'; end if;$src$);
 d:=platform_private.root_correction_replace_once(d,
   $src$values(p_actor,'admin','BOOKING_ITEMS_UPDATED'$src$,$src$values(p_actor,'system','BOOKING_ITEMS_UPDATED'$src$);
 execute d;

 select pg_get_functiondef(format('%I.correct_completed_booking_request(uuid,timestamptz,text,text,text,jsonb,boolean,jsonb)',s)::regprocedure) into strict d;
 d:=platform_private.root_correction_replace_once(d,q||'correct_completed_booking_request(',q||'root_correct_completed_booking_request(');
 d:=platform_private.root_correction_replace_once(d,
   format($src$ if not exists(select 1 from %I.admins where line_user_id=p_actor and role='admin' and status='active') then raise exception 'ADMIN_REQUIRED'; end if;$src$,s),
   $src$ if nullif(p_actor,'') is null then raise exception 'ADMIN_REQUIRED'; end if;$src$);
 d:=platform_private.root_correction_replace_once(d,q||'replace_completed_booking_items(',q||'root_replace_completed_booking_items(');
 d:=platform_private.root_correction_replace_once(d,$src$values(p_actor,'admin','COMPLETED_BOOKING_CORRECTED'$src$,
   $src$values(p_actor,'system','COMPLETED_BOOKING_CORRECTED'$src$);
 d:=platform_private.root_correction_replace_once(d,
   $src$result||jsonb_build_object('reason',p_reason,'requestId',p_request_id)$src$,
   $src$result||jsonb_build_object('authority','platform-root','reason',p_reason,'requestId',p_request_id)$src$);
 execute d;
 execute format('revoke all on function %1$I.root_replace_completed_booking_items(uuid,timestamptz,text,jsonb),
   %1$I.root_correct_completed_booking_request(uuid,timestamptz,text,text,text,jsonb,boolean,jsonb)
   from public,anon,authenticated,service_role',s);
end $installer$;
revoke all on function platform_private.install_root_completed_booking_correction(text) from public,anon,authenticated,service_role;

do $upgrade$
declare s text;
begin
 for s in select runtime_schema from platform_private.tenants where runtime_schema is not null order by runtime_schema loop
  perform platform_private.install_root_completed_booking_correction(s);
 end loop;
end $upgrade$;

alter function public.platform_provision_business(uuid) rename to platform_provision_before_root_completed_booking_correction;
revoke all on function public.platform_provision_before_root_completed_booking_correction(uuid) from public,anon,authenticated,service_role;
create function public.platform_provision_business(p_tenant_id uuid)
returns void language plpgsql security definer set search_path='' as $provision$
declare s text;
begin
 perform public.platform_provision_before_root_completed_booking_correction(p_tenant_id);
 select runtime_schema into strict s from platform_private.tenants where id=p_tenant_id;
 perform platform_private.install_root_completed_booking_correction(s);
end $provision$;
revoke all on function public.platform_provision_business(uuid) from public,anon,authenticated;
grant execute on function public.platform_provision_business(uuid) to service_role;

create index root_completed_booking_correction_proof_idx on platform_private.audit_events
  (tenant_id,actor,(detail->>'bookingId'),(detail->>'requestId')) where action='ROOT_COMPLETED_BOOKING_CORRECTED';

create function public.platform_root_native_completed_booking_correct(
 p_slug text,p_session_hash text,p_booking uuid,p_expected timestamptz,p_request_id text,p_reason text,
 p_participants jsonb,p_apply boolean,p_expected_preview jsonb,p_expected_config_version integer)
returns jsonb language plpgsql volatile security definer set search_path='' as $root$
declare a jsonb; t platform_private.tenants; b record; n bigint; solved jsonb; prior_actor text; prior_result jsonb;
 root_actor text; original record;
begin
 if p_booking is null or p_expected is null or not isfinite(p_expected) or
    coalesce(p_expected_config_version,0)<1 or p_apply is null or jsonb_typeof(p_participants) is distinct from 'array'
 then raise exception 'PLATFORM_INVALID_INPUT'; end if;
 if jsonb_array_length(p_participants) not between 1 and 10 or
    (p_apply and jsonb_typeof(p_expected_preview) is distinct from 'object')
 then raise exception 'PLATFORM_INVALID_INPUT'; end if;
 a:=public.platform_root_merchant_workbench_session(p_slug,'admin',p_session_hash);
 select * into strict t from platform_private.tenants where id=(a->>'tenantId')::uuid;
 if t.runtime_schema is distinct from ('business_'||replace(t.id::text,'-',''))
 then raise exception 'BUSINESS_FORBIDDEN'; end if;
 perform platform_private.booking_price_authority_lock();
 a:=platform_private.lock_root_native_workbench_session_target(p_slug,'admin',p_session_hash,t.id,t.runtime_schema);
 select * into strict t from platform_private.tenants where id=t.id;
 root_actor:=a->>'actor';
 if t.version<>p_expected_config_version then raise exception 'BOOKING_CONFLICT'; end if;
 if a->'settingsOnly'='true'::jsonb or t.features->'booking' is distinct from 'true'::jsonb
 then raise exception 'PLATFORM_FEATURE_DISABLED'; end if;
 execute format('select id,member_id,status,updated_at,request_id,receipt_submission_id,cancellation_requested_at,cancellation_reviewed_at
   from %I.bookings where id=$1 for update',t.runtime_schema) into b using p_booking;
 get diagnostics n=row_count;
 if (a->>'sessionExpiresAt')::timestamptz<=clock_timestamp() then raise exception 'WORKBENCH_SESSION_INVALID'; end if;
 if n<>1 then raise exception 'BOOKING_NOT_FOUND'; end if;
 if b.status<>'completed' or b.member_id is null or left(b.request_id,6)='PHONE-'
 then raise exception 'BOOKING_NOT_EDITABLE'; end if;
 if b.cancellation_requested_at is not null and b.cancellation_reviewed_at is null
 then raise exception 'BOOKING_CANCELLATION_PENDING'; end if;
 execute format('select actor,result from %I.booking_completion_adjustments where booking_id=$1 and request_id=$2',t.runtime_schema)
   into prior_actor,prior_result using p_booking,p_request_id;
 if prior_result is not null then
   if prior_actor is distinct from root_actor or not exists(
      select from platform_private.audit_events e where e.tenant_id=t.id and e.actor=root_actor
       and e.action='ROOT_COMPLETED_BOOKING_CORRECTED'
       and e.detail->>'bookingId'=p_booking::text and e.detail->>'requestId'=p_request_id
   ) then raise exception 'REQUEST_ID_CONFLICT'; end if;
 elsif b.updated_at is distinct from p_expected then raise exception 'BOOKING_CONFLICT'; end if;
 execute format('select service_minutes,reward_details from %I.booking_completion_settlements where booking_id=$1 for update',t.runtime_schema)
   into original using p_booking;
 if (t.features->'membership' is distinct from 'true'::jsonb and coalesce(original.service_minutes,0)>0)
   or (t.features->'points' is distinct from 'true'::jsonb and jsonb_array_length(coalesce(original.reward_details,'[]'::jsonb))>0)
 then raise exception 'PLATFORM_FEATURE_DISABLED'; end if;

 execute format('select %I.root_correct_completed_booking_request($1,$2,$3,$4,$5,$6,$7,$8)',t.runtime_schema)
   into solved using p_booking,p_expected,root_actor,p_request_id,p_reason,p_participants,p_apply,p_expected_preview;
 -- Highest privileges do not reopen disabled merchant modules; the canonical
 -- preview always rolls back and an apply denied here rolls back in full.
 if (t.features->'membership' is distinct from 'true'::jsonb and
       (coalesce((solved#>>'{before,serviceMinutes}')::integer,0)<>0 or coalesce((solved#>>'{after,serviceMinutes}')::integer,0)<>0
       or coalesce((solved#>>'{before,friendRewardMinutes}')::integer,0)<>0 or coalesce((solved#>>'{after,friendRewardMinutes}')::integer,0)<>0
       or coalesce((solved->>'friendBookingBonusMinutesDelta')::integer,0)<>0))
   or (t.features->'points' is distinct from 'true'::jsonb and
       (jsonb_array_length(coalesce(solved#>'{before,rewards}','[]'::jsonb))>0
       or jsonb_array_length(coalesce(solved#>'{after,rewards}','[]'::jsonb))>0
       or jsonb_array_length(coalesce(solved#>'{before,friendRewards}','[]'::jsonb))>0
       or jsonb_array_length(coalesce(solved#>'{after,friendRewards}','[]'::jsonb))>0
       or jsonb_array_length(coalesce(solved->'pointDeltas','[]'::jsonb))>0))
 then raise exception 'PLATFORM_FEATURE_DISABLED'; end if;
 if (a->>'sessionExpiresAt')::timestamptz<=clock_timestamp() then raise exception 'WORKBENCH_SESSION_INVALID'; end if;
 if p_apply and prior_result is null then
   insert into platform_private.audit_events(actor,tenant_id,action,detail)
     values(root_actor,t.id,'ROOT_COMPLETED_BOOKING_CORRECTED',jsonb_build_object('bookingId',p_booking,'requestId',p_request_id));
 end if;
 execute format('select id,member_id,status,updated_at from %I.bookings where id=$1',t.runtime_schema) into b using p_booking;
 return jsonb_build_object('adjustment',solved,'booking',
   jsonb_build_object('bookingId',b.id,'memberId',b.member_id,'status',b.status,'updatedAt',b.updated_at));
end $root$;
revoke all on function public.platform_root_native_completed_booking_correct(text,text,uuid,timestamptz,text,text,jsonb,boolean,jsonb,integer) from public,anon,authenticated;
grant execute on function public.platform_root_native_completed_booking_correct(text,text,uuid,timestamptz,text,text,jsonb,boolean,jsonb,integer) to service_role;
notify pgrst,'reload schema';

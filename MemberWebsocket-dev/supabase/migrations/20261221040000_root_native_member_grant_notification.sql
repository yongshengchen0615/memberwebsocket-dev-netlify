-- Private notice intent. The canonical award request owns idempotency;
-- the intent pins only the optional preset, never LINE credentials or prose.
create table platform_private.root_native_member_grant_notice_intents (
  request_id uuid primary key references platform_private.requests(request_id) on delete cascade,
  message_preset_id text
);
revoke all on platform_private.root_native_member_grant_notice_intents from public,anon,authenticated,service_role;

create function platform_private.native_member_grant_with_notice(
 p_slug text,p_session_hash text,p_member text,p_request_id uuid,p_mode text,
 p_points jsonb,p_minutes integer,p_items jsonb,p_preview jsonb,p_message_preset_id text
) returns jsonb language plpgsql volatile set search_path='' as $root$
declare a jsonb; t platform_private.tenants; previous platform_private.requests;
 prior_preset text; v_message text:=''; v_member_id uuid; granted jsonb;
 points jsonb; service_minutes integer;
begin
 if p_member is null or p_member !~ '^U[0-9a-f]{32}$' or p_request_id is null or
    p_mode not in ('manual','service') or (p_message_preset_id is not null and
      (length(p_message_preset_id) not between 1 and 120 or p_message_preset_id<>btrim(p_message_preset_id)))
 then raise exception 'PLATFORM_INVALID_INPUT'; end if;
 a:=public.platform_root_merchant_workbench_session(p_slug,'admin',p_session_hash);
 select * into strict t from platform_private.tenants where id=(a->>'tenantId')::uuid;
 if t.runtime_schema is distinct from ('business_'||replace(t.id::text,'-','')) then raise exception 'BUSINESS_FORBIDDEN'; end if;
 a:=platform_private.lock_root_native_workbench_session_target(p_slug,'admin',p_session_hash,t.id,t.runtime_schema);
 select * into strict t from platform_private.tenants where id=t.id;
 if t.features->'membership' is distinct from 'true'::jsonb or a->'settingsOnly'='true'::jsonb
   or ((p_mode='service' or p_points is not null) and t.features->'points' is distinct from 'true'::jsonb)
   or (p_mode='service' and t.features->'booking' is distinct from 'true'::jsonb)
 then raise exception 'PLATFORM_FEATURE_DISABLED'; end if;

 perform pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));
 select * into previous from platform_private.requests where request_id=p_request_id;
 if (a->>'sessionExpiresAt')::timestamptz<=clock_timestamp() then raise exception 'WORKBENCH_SESSION_INVALID'; end if;
 if previous.request_id is not null then
   select message_preset_id into prior_preset from platform_private.root_native_member_grant_notice_intents
    where request_id=p_request_id;
   -- Legacy awards have no notice intent. A retry cannot retroactively notify.
   if prior_preset is distinct from p_message_preset_id then raise exception 'PLATFORM_REQUEST_CONFLICT'; end if;
 else
   if p_message_preset_id is not null then
     execute format('select message from %I.grant_message_presets where preset_id=$1 and status=''active'' for share',t.runtime_schema)
      into v_message using p_message_preset_id;
     if v_message is null then raise exception 'MESSAGE_PRESET_NOT_AVAILABLE'; end if;
   end if;
 end if;

 if p_mode='manual' then
   granted:=public.platform_root_native_member_manual_grant(p_slug,p_session_hash,p_member,p_request_id,p_points,p_minutes);
   points:=coalesce(p_points,'[]'::jsonb);
   service_minutes:=coalesce(p_minutes,0);
 else
   granted:=public.platform_root_native_service_grant_add(p_slug,p_session_hash,p_member,p_request_id,p_items,p_preview);
   points:=coalesce(granted#>'{preview,points}','[]'::jsonb);
   service_minutes:=coalesce((granted#>>'{preview,serviceMinutes}')::integer,0);
 end if;
 if previous.request_id is not null then
   return granted||jsonb_build_object('applied',false,'alreadyApplied',true);
 end if;
 if granted->'applied' is distinct from 'true'::jsonb then raise exception 'PLATFORM_REQUEST_CONFLICT'; end if;
 -- The canonical transaction has already locked and checked its target.
 execute format('select id from %I.members where line_user_id=$1 and is_test_account is false',t.runtime_schema)
  into strict v_member_id using p_member;
 insert into platform_private.root_native_member_grant_notice_intents(request_id,message_preset_id)
 values(p_request_id,p_message_preset_id);
 -- This result leaves PostgREST only after COMMIT, once and only once. No HTTP
 -- send is made by SQL. If the first response is lost, a retry may report the
 -- completed award but never re-expose send authority.
 return granted||jsonb_build_object('notificationProof',jsonb_build_object(
   'memberId',v_member_id,'lineUserId',p_member,'requestId',p_request_id,
   'points',points,'serviceMinutes',service_minutes,'presetMessage',v_message));
end $root$;
revoke all on function platform_private.native_member_grant_with_notice(text,text,text,uuid,text,jsonb,integer,jsonb,jsonb,text)
 from public,anon,authenticated,service_role;

create function public.platform_root_native_member_manual_grant(
 p_slug text,p_session_hash text,p_line_user_id text,p_request_id uuid,p_points jsonb,p_minutes integer,p_message_preset_id text
) returns jsonb language sql volatile security definer set search_path='' as $fn$
 select platform_private.native_member_grant_with_notice($1,$2,$3,$4,'manual',$5,$6,null,null,$7)
$fn$;
create function public.platform_root_native_service_grant_add(
 p_slug text,p_session_hash text,p_member text,p_request_id uuid,p_items jsonb,p_expected_preview jsonb,p_message_preset_id text
) returns jsonb language sql volatile security definer set search_path='' as $fn$
 select platform_private.native_member_grant_with_notice($1,$2,$3,$4,'service',null,null,$5,$6,$7)
$fn$;
revoke all on function public.platform_root_native_member_manual_grant(text,text,text,uuid,jsonb,integer,text),
 public.platform_root_native_service_grant_add(text,text,text,uuid,jsonb,jsonb,text) from public,anon,authenticated;
grant execute on function public.platform_root_native_member_manual_grant(text,text,text,uuid,jsonb,integer,text),
 public.platform_root_native_service_grant_add(text,text,text,uuid,jsonb,jsonb,text) to service_role;
notify pgrst,'reload schema';

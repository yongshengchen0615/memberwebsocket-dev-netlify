-- Trello 493. A null start means the original, already provisioned access policy.
-- No historical opening, expiration, grant or suspension is rewritten.
alter table platform_private.tenants
 add column starts_at timestamptz,
 add column expiry_mode text,
 add constraint tenant_usage_window check (
  (starts_at is null and expiry_mode is null) or
  (starts_at is not null and isfinite(starts_at) and expiry_mode is not null and
   ((expiry_mode='unlimited' and expires_at is null) or
    (expiry_mode in ('term','exact') and expires_at is not null and starts_at<expires_at))));

create or replace function public.platform_update_tenant_access(
 p_actor text,p_tenant_id uuid,p_expected_version integer,p_request_id uuid,p_change jsonb
) returns jsonb language plpgsql security invoker set search_path='' as $$
declare t platform_private.tenants; previous platform_private.tenants; r platform_private.requests;
 next_start timestamptz; next_mode text;
 h text; next_status text; next_expiry timestamptz; action text;
begin
 if not public.platform_is_super_admin(p_actor) then raise exception 'PLATFORM_ADMIN_REQUIRED'; end if;
 if p_tenant_id is null or p_request_id is null or p_expected_version is null or p_expected_version<1
  or p_change is null or jsonb_typeof(p_change)<>'object'
  or not ((p_change ? 'status' and p_change-'status'='{}'::jsonb)
       or (p_change ? 'expiresAt' and p_change-'expiresAt'='{}'::jsonb)
       or (p_change ?& array['startsAt','expiresAt','expiryMode']
           and p_change-array['startsAt','expiresAt','expiryMode']='{}'::jsonb)) then raise exception 'PLATFORM_INVALID_INPUT'; end if;
 if p_change ? 'status' and not coalesce(p_change->>'status' in ('active','suspended'),false) then raise exception 'PLATFORM_INVALID_INPUT'; end if;
 if p_change ? 'expiresAt' and p_change->'expiresAt'<>'null'::jsonb then
  if jsonb_typeof(p_change->'expiresAt')<>'string' or p_change->>'expiresAt' !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?(Z|[+-]\d{2}:\d{2})$' then raise exception 'PLATFORM_INVALID_INPUT'; end if;
  begin next_expiry:=(p_change->>'expiresAt')::timestamptz;
  exception when others then raise exception 'PLATFORM_INVALID_INPUT'; end;
  if not isfinite(next_expiry) then raise exception 'PLATFORM_INVALID_INPUT'; end if;
 end if;
 if p_change ? 'startsAt' then
  next_mode:=p_change->>'expiryMode';
  if next_mode is null or next_mode not in ('term','exact','unlimited')
     or (next_mode='unlimited')<>(next_expiry is null)
     or jsonb_typeof(p_change->'startsAt')<>'string'
     or p_change->>'startsAt' !~ '^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d:[0-5]\d(\.\d{1,3})?(Z|[+-]\d{2}:\d{2})$'
  then raise exception 'PLATFORM_INVALID_INPUT'; end if;
  begin next_start:=(p_change->>'startsAt')::timestamptz;
  exception when others then raise exception 'PLATFORM_INVALID_INPUT'; end;
  if not isfinite(next_start) or next_start<'2000-01-01T00:00:00+08:00'::timestamptz
    or next_start>='10000-01-01 00:00:00+08'::timestamptz or next_expiry>='10000-01-01 00:00:00+08'::timestamptz
    or (next_mode='term' and (extract(epoch from next_expiry-next_start)>36500::bigint*86400
      or mod(extract(epoch from next_expiry-next_start),86400)<>0))
  then raise exception 'PLATFORM_INVALID_INPUT'; end if;
 end if;
 h:=p_tenant_id::text||':'||p_expected_version::text||':'||p_change::text;
 perform pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));
 select * into r from platform_private.requests where request_id=p_request_id;
 if found then
  if r.actor<>p_actor or r.operation<>'access' or r.payload_hash<>h then raise exception 'PLATFORM_REQUEST_CONFLICT'; end if;
  return r.result;
 end if;
 select * into previous from platform_private.tenants where id=p_tenant_id for update;
 if not found then raise exception 'PLATFORM_TENANT_NOT_FOUND'; end if;
 if previous.version<>p_expected_version then raise exception 'PLATFORM_CONFLICT'; end if;
 next_status:=case when p_change ? 'status' then p_change->>'status' else previous.status end;
 if not (p_change ? 'expiresAt') then next_expiry:=previous.expires_at; end if;
 -- A legacy save cannot remove a scheduled lock. Suspend/resume never edits dates.
 if not (p_change ? 'startsAt') then
  next_start:=previous.starts_at;
  next_mode:=case when next_expiry is not distinct from previous.expires_at then previous.expiry_mode
                  when next_start is null then null when next_expiry is null then 'unlimited' else 'exact' end;
 end if;
 if next_start>=next_expiry then raise exception 'PLATFORM_INVALID_INPUT'; end if;
 if next_status='active' and (previous.runtime_schema is null or previous.isolation_verified_at is null
  or previous.isolation_version is distinct from 'business-v1-20261019') then raise exception 'PLATFORM_RESUME_NOT_READY'; end if;
 t:=previous;
 if previous.status is distinct from next_status or previous.expires_at is distinct from next_expiry
    or previous.starts_at is distinct from next_start or previous.expiry_mode is distinct from next_mode then
  update platform_private.tenants set status=next_status,expires_at=next_expiry,starts_at=next_start,expiry_mode=next_mode,
   version=version+1,updated_by=p_actor,updated_at=clock_timestamp()
  where id=p_tenant_id returning * into t;
  action:=case when p_change ? 'expiresAt' then 'TENANT_EXPIRY_UPDATED' when next_status='active' then 'TENANT_RESUMED' else 'TENANT_SUSPENDED' end;
  insert into platform_private.audit_events(actor,tenant_id,action,detail)
  values(p_actor,p_tenant_id,action,jsonb_build_object('before',jsonb_build_object('status',previous.status,'startsAt',previous.starts_at,'expiresAt',previous.expires_at,'expiryMode',previous.expiry_mode,'version',previous.version),
   'after',jsonb_build_object('status',t.status,'startsAt',t.starts_at,'expiresAt',t.expires_at,'expiryMode',t.expiry_mode,'version',t.version),'result','success'));
 end if;
 insert into platform_private.requests(request_id,actor,operation,payload_hash,result)
 values(p_request_id,p_actor,'access',h,to_jsonb(t));
 return to_jsonb(t);
end $$;
revoke all on function public.platform_update_tenant_access(text,uuid,integer,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.platform_update_tenant_access(text,uuid,integer,uuid,jsonb) to service_role;
-- Keep the deployed transaction bodies, locks, grant checks, and grants.
-- Extend only the reviewed tenant expiry predicates, never tokens, leases
-- or invitations. Include provisioners and existing tenant-local copies.
-- Root configuration and the access RPC remain available before opening.
do $window$
declare
 routine record;
 src text;
 patched text;
begin
 for routine in
  select p.oid,p.proname from pg_proc p join pg_namespace n on n.oid=p.pronamespace
  where (n.nspname in ('public','platform_private') or exists (
    select 1 from platform_private.tenants t where t.runtime_schema=n.nspname
      and n.nspname ~ '^business_[a-f0-9]{32}$'))
  -- Some business functions receive the locked tenant as their first
  -- argument. That type is in the signature, not the function body.
  and p.prokind='f' and (p.prosrc ilike '%platform_private.tenants%' or
    (n.nspname='platform_private' and p.proargtypes[0]='platform_private.tenants'::regtype))
  and p.prosrc ilike '%expires_at%'
  and p.proname in (
    'admin_member_booking', 'admin_scope_member_event_award', 'admin_technician_cancel_projection',
    'admin_technician_edit_cards', 'admin_technician_edit_snapshot',
    'apply_membership_reward_first_event', 'booking_price_require_admin',
    'booking_roster_admin_replan', 'booking_roster_candidate_plan',
    'booking_roster_exclusive_member_candidate_plan', 'booking_roster_exclusive_member_lock_plan',
    'booking_roster_lock_plan', 'booking_roster_optional_member_candidate_plan',
    'booking_roster_optional_member_lock_plan', 'booking_roster_persist_assignments',
    'companion_primary_recipient', 'frontdesk_borrowable_route',
    'frontdesk_edit_technician_cards', 'frontdesk_tenant',
    'guard_offer_usable_dates', 'install_booking_companion_columns',
    'install_booking_item_prices', 'install_booking_owner_activity_reward_preview',
    'install_booking_owner_companion_reward_preview', 'install_booking_owner_friend_reward_preview',
    'install_member_friend_accept_rewards', 'install_member_invitations',
    'line_webhook_material', 'member_exclusive_plan_scope',
    'member_optional_calendar_scope', 'merchant_frontdesk_shared_active', 'merchant_frontdesk_shared_route',
    'mobilerun_activate_shop_impl', 'mobilerun_desk_signal_live',
    'mobilerun_desk_timer_live', 'mobilerun_force_room_view',
    'mobilerun_llm_vision_source', 'mobilerun_oa_prepare_capture',
    'mobilerun_pair_route_current', 'mobilerun_relay_event_tenant',
    'mobilerun_reply_candidates_scoped', 'mobilerun_shop_activation_state',
    'native_root_frontdesk_share', 'notification_admin_allowed',
    'persist_booking_companions', 'phone_registration_roster_core',
    'platform_active_businesses', 'platform_admin_booking_activity_exclusive_leave_calendar',
    'platform_admin_booking_primary_technician_leave_calendar', 'platform_admin_booking_technician_leave_calendar',
    'platform_admin_cancel_booking', 'platform_admin_confirm_booking',
    'platform_admin_member_booking', 'platform_admin_membership_reward_settings',
    'platform_admin_patch_technician', 'platform_admin_platinum_exchange',
    'platform_booking_legacy_closures', 'platform_booking_roster_hours_summary',
    'platform_booking_technician_leave_calendar', 'platform_claim_member_join_admin_notices',
    'platform_claim_membership_reward_notices', 'platform_configuration_replay',
    'platform_confirm_assigned_admin_liff', 'platform_dispatch_booking',
    'platform_frontdesk_share_save', 'platform_member_booking_active_technicians',
    'platform_member_booking_closed_dates_before_roster_hours', 'platform_member_booking_date_technicians',
    'platform_member_direct_cancel_booking', 'platform_member_exclusive_booking_dates',
    'platform_member_platinum_exchange', 'platform_merchant_admin_access_request',
    'platform_mobilerun_activate_confirmed_shop', 'platform_mobilerun_save_enabled_route',
    'platform_notification_admin_fanout', 'platform_notification_credentials',
    'platform_notification_recipient_proof_read', 'platform_notification_recipient_test',
    'platform_notification_test', 'platform_notification_test_for_merchant',
    'platform_operator_authorization', 'platform_queue_member_join_admin_notices',
    'platform_read_member_join_admin_notice', 'platform_read_membership_reward_notice',
    'platform_root_merchant_entry', 'platform_root_shared_frontdesk',
    'platform_save_module_line', 'platform_save_module_line_for_merchant',
    'platform_save_my_line', 'platform_save_my_line_for_merchant',
    'platform_save_notification_route', 'platform_save_notification_route_for_merchant',
    'platform_save_shared_login_for_merchant', 'platform_shared_frontdesk_review_entry',
    'platform_shared_frontdesk_stores', 'platform_tick_booking_reminders',
    'platform_tick_businesses', 'platinum_store', 'shared_frontdesk_notice_recipients',
    'post_companion_booking_credit', 'post_friend_booking_time_credit',
    'prove_membership_reward_transition', 'require_companion_credit_membership',
    'require_merchant_access', 'require_runtime_admin_request',
    'technician_booking_card_projection', 'technician_notice_projection',
    'technician_tenant', 'member_receipt_upload_guard',
    'invitation_tenant_ready', 'member_friend_accept',
    'booking_companion_friends', 'booking_owner_activity_reward_preview',
    'booking_owner_friend_reward_preview', 'booking_owner_rewards_preview'
  )
 loop
  src:=pg_get_functiondef(routine.oid);
  patched:=src;
  if routine.proname='member_receipt_upload_guard' then
   -- Do not turn a real, scheduled tenant into a legacy storage lookup.
   patched:=replace(src,'select t.runtime_schema, t.status, t.expires_at',
     'select t.runtime_schema, case when t.starts_at>statement_timestamp() then null else t.status end, t.expires_at');
   patched:=replace(patched,'tenant_status <> ''active''','tenant_status is distinct from ''active''');
  elsif routine.proname in ('technician_tenant','frontdesk_tenant') then
   patched:=replace(src,'return t;', $gate$if t.starts_at>statement_timestamp() then raise exception 'TENANT_NOT_STARTED'; end if;
 return t;$gate$);
  else
   -- Positive operating selections. Keep the original time source and any
   -- dispatch margin for the upper bound, never open early for that margin.
   patched:=regexp_replace(patched,
    '\((\m(t\.|live\.)?expires_at is null or (t\.|live\.)?expires_at>)',
    '(\2starts_at is null or \2starts_at<=statement_timestamp()) and (\1','gi');
   patched:=regexp_replace(patched,
    '(coalesce\(([tx]\.)expires_at,''infinity''\)>)',
    '(\2starts_at is null or \2starts_at<=statement_timestamp()) and \1','gi');
   -- Negative checks on the same authority row. Invitation tokens also
   -- use a variable named t in the installer and have a separate lifetime.
   if routine.proname<>'install_member_invitations' then
    patched:=regexp_replace(patched,
     '(\m(t|shop|recipient|v_tenant)\.expires_at (is not null and [a-z_]+\.expires_at<=)(clock_timestamp\(\)|statement_timestamp\(\)))',
     '(\2.starts_at>statement_timestamp() or (\1))','gi');
    if patched=src or routine.proname='mobilerun_activate_shop_impl' then
     patched:=regexp_replace(patched,
      '(\m(t|shop|recipient|v_tenant)\.expires_at<=(clock_timestamp\(\)|checked_at))',
      '(\2.starts_at>statement_timestamp() or \1)','gi');
    end if;
   end if;
  end if;
  if routine.proname='platform_read_membership_reward_notice' then
   -- Recheck the live shop after a wait on the credited ledger.
   if position('shop.status=''active''' in patched)=0 then
    raise exception 'TENANT_WINDOW_REWARD_CONTRACT_CHANGED';
   end if;
   patched:=replace(patched,'shop.status=''active''',
    'shop.status=''active'' and (shop.starts_at is null or shop.starts_at<=statement_timestamp())');
  end if;
  if routine.proname='platform_root_merchant_entry' then
   patched:=replace(patched,'''expiresAt'',t.expires_at','''startsAt'',coalesce(t.starts_at,t.created_at),''expiresAt'',t.expires_at');
  end if;
  if patched=src or position('starts_at' in patched)=0 then
   raise exception 'TENANT_WINDOW_CONTRACT_CHANGED: %',routine.oid::regprocedure;
  end if;
  execute patched;
 end loop;
end $window$;
notify pgrst,'reload schema';

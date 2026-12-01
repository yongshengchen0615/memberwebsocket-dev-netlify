-- AC-FD-LINE-EDIT-001..006: allow authenticated merchant owners to revise
-- their frontdesk LINE settings without exposing stored notification secrets.
-- No existing tenant data changes until a merchant explicitly saves.
do $frontdesk_line_edit$
declare
  admin_def text;
  apply_def text;
  staff_def text;
  old_oa_marker text := '''reviewedAt'',s.reviewed_at);';
  new_oa_marker text := '''reviewedAt'',s.reviewed_at,''oaVerified'',s.oa_verified_at is not null);';
  old_login_guard text := 'if cfg->>''loginChannelId'' is not null and (cfg->>''loginChannelId'' is distinct from p_body->>''loginChannelId'' or cfg->>''liffId'' is distinct from p_body->>''liffId'') then raise exception ''PLATFORM_IMMUTABLE_IDENTITY'';end if;';
  old_messaging_guard text := 'if cfg->>''messagingChannelId'' is not null and cfg->>''messagingChannelId'' is distinct from p_body->>''messagingChannelId''' || E'\n   ' ||
    'and exists(select 1 from platform_private.frontdesk_staff where tenant_id=t.id) then raise exception ''PLATFORM_IMMUTABLE_IDENTITY'';end if;';
  new_login_guard text := $guard$
  -- No-token updates may only reuse an active, verified credential belonging to
  -- this tenant and the SAME Login + Messaging Channel; never trust a UI flag.
  if (p_body->>'enabled')::boolean is true
   and (p_body->'envelope' is null or jsonb_typeof(p_body->'envelope')='null')
   and not (
     cfg->>'enabled'='true'
     and cfg->>'loginChannelId'=p_body->>'loginChannelId'
     and cfg->>'messagingChannelId'=p_body->>'messagingChannelId'
     and exists(
       select 1 from platform_private.module_notification_routes nr
       where nr.tenant_id=t.id and nr.feature='booking' and nr.purpose='frontdesk'
         and nr.mode='custom' and nr.channel_id=p_body->>'messagingChannelId'
         and nr.envelope is not null and nr.verified_at is not null
     )
   ) then raise exception 'FRONTDESK_TOKEN_REQUIRED';end if;$guard$;
  new_messaging_guard text := $guard$
  -- Changing Login Channel invalidates existing staff identities. Keep old
  -- rows for audit, but remove access; new Channel users must apply again.
  if cfg->>'loginChannelId' is not null
   and cfg->>'loginChannelId' is distinct from p_body->>'loginChannelId' then
    update platform_private.frontdesk_staff
       set status='suspended',access_revoked_before=clock_timestamp(),
           version=version+1,updated_at=clock_timestamp()
     where tenant_id=t.id and login_channel_id=cfg->>'loginChannelId'
       and status<>'suspended';
  elsif cfg->>'messagingChannelId' is not null
   and cfg->>'messagingChannelId' is distinct from p_body->>'messagingChannelId' then
    -- New Messaging OA must verify each existing staff member again. Old
    -- approvals and earlier auth tokens cannot authorize the new destination.
    update platform_private.frontdesk_staff
       set status=case when status='approved' then 'pending' else status end,
           oa_verified_at=null,access_revoked_before=clock_timestamp(),
           version=version+1,updated_at=clock_timestamp()
     where tenant_id=t.id and login_channel_id=p_body->>'loginChannelId'
       and oa_verified_at is not null;
  end if;
  if (cfg->>'loginChannelId' is distinct from p_body->>'loginChannelId'
      or cfg->>'messagingChannelId' is distinct from p_body->>'messagingChannelId')
    and cfg is not null then
    execute format('update %I.notice_outbox set status=''skipped'',last_error=''FRONTDESK_CHANNEL_CHANGED'' where channel=''frontdesk'' and status in (''pending'',''sending'')',t.runtime_schema);
  end if;$guard$;
  -- Original handler attempts INSERT ... ON CONFLICT for every save. A custom
  -- route with null envelope fails its CHECK before ON CONFLICT can reuse the
  -- encrypted credential. Reuse must instead UPDATE the verified row.
  route_begin text := 'insert into platform_private.module_notification_routes(';
  route_end text := 'update platform_private.tenants set module_line=';
  route_position integer;
  route_length integer;
  original_route text;
  updated_route text;
  old_apply text := 'on conflict(tenant_id,login_channel_id,line_user_id) do nothing;';
  new_apply text := $upsert$on conflict(tenant_id,login_channel_id,line_user_id) do update
   set oa_verified_at=excluded.oa_verified_at,
       display_name=excluded.display_name,
       updated_at=clock_timestamp()
   where platform_private.frontdesk_staff.status='pending'
     and platform_private.frontdesk_staff.oa_verified_at is null;$upsert$;
begin
  select pg_get_functiondef('public.platform_frontdesk_admin(text,uuid,timestamptz,text,jsonb)'::regprocedure)
    into strict admin_def;
  if position(old_login_guard in admin_def)=0 or position(old_messaging_guard in admin_def)=0 then
    raise exception 'FRONTDESK_LINE_EDIT_ADMIN_CONTRACT_DRIFT';
  end if;
  admin_def:=replace(admin_def,old_login_guard,new_login_guard);
  admin_def:=replace(admin_def,old_messaging_guard,new_messaging_guard);
  route_position:=strpos(admin_def,route_begin);
  if route_position=0 then raise exception 'FRONTDESK_LINE_EDIT_ROUTE_CONTRACT_DRIFT';end if;
  route_length:=strpos(substr(admin_def,route_position),route_end)-1;
  if route_length<=0 then raise exception 'FRONTDESK_LINE_EDIT_ROUTE_CONTRACT_DRIFT';end if;
  original_route:=substr(admin_def,route_position,route_length);
  updated_route:=$route$
  if (p_body->>'enabled')::boolean=true
     and (p_body->'envelope' is null or jsonb_typeof(p_body->'envelope')='null') then
    update platform_private.module_notification_routes
       set mode='custom',verified_at=clock_timestamp(),updated_at=clock_timestamp(),
           outbound_only_shared=coalesce((p_body->>'sharedNotificationOnly')::boolean,false)
     where tenant_id=t.id and feature='booking' and purpose='frontdesk'
       and channel_id=p_body->>'messagingChannelId'
       and envelope is not null and mode='custom';
    if not found then raise exception 'FRONTDESK_TOKEN_REQUIRED';end if;
  else
$route$||original_route||$route$
  end if;
  $route$;
  admin_def:=replace(admin_def,original_route,updated_route);
  execute admin_def;

  select pg_get_functiondef('public.platform_frontdesk_request(uuid,text,text,timestamptz,text,jsonb)'::regprocedure)
    into strict apply_def;
  if position(old_apply in apply_def)=0 then
    raise exception 'FRONTDESK_LINE_EDIT_APPLY_CONTRACT_DRIFT';
  end if;
  apply_def:=replace(apply_def,old_apply,new_apply);
  execute apply_def;

  -- Expose only the boolean proof status; never reveal an OA token or user secret.
  -- Pending users must be able to distinguish a new-channel re-verification
  -- from an ordinary already-verified application awaiting manager review.
  select pg_get_functiondef('platform_private.frontdesk_staff_json(platform_private.frontdesk_staff)'::regprocedure)
    into strict staff_def;
  if position(old_oa_marker in staff_def)=0 then
    raise exception 'FRONTDESK_LINE_EDIT_STAFF_PROJECTION_DRIFT';
  end if;
  staff_def:=replace(staff_def,old_oa_marker,new_oa_marker);
  execute staff_def;
end $frontdesk_line_edit$;

-- Existing function owner, SECURITY INVOKER behavior and service-role-only
-- grants are preserved by CREATE OR REPLACE; no direct client DB writes.
notify pgrst,'reload schema';

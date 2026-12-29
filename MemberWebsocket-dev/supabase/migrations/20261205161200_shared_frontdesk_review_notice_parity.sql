-- Keep notify-only delivery generic. An active reviewer at the explicit
-- adopted source may receive the same authorized preview as a local reviewer.
do $migrate$
declare source text;
 anchor constant text:='''bookingBusinessName'',t.name,''mode'',chosen->''mode'',''envelope'',chosen->''envelope'',';
 suffix constant text:='''mode'',r->''mode'',''envelope'',r->''envelope'',''credentialTenantId'',r->''credentialTenantId''';
begin
 select pg_get_functiondef('public.platform_shared_frontdesk_notice_delivery(uuid,uuid,integer)'::regprocedure)
  into strict source;
 if position(anchor in source)=0 or position(suffix in source)=0 or position('j.event_key' in source)=0
  then raise exception 'SHARED_FRONTDESK_REVIEW_NOTICE_CONTRACT';end if;
 source:=replace(source,'v_edit boolean;','v_edit boolean;review_message text;can_review boolean:=false;');
 source:=replace(source,anchor,$fields$
   'bookingBusinessName',t.name,
   'reviewTargetBusiness',case when can_review then t.slug end,
   'reviewMessage',review_message,
   'mode',chosen->'mode','envelope',chosen->'envelope',
$fields$);
 source:=replace(source,'  return jsonb_build_object(''recipientId'',v.recipient,''liffId'',chosen->''liffId'',''business'',chosen->''business'',',$merchant$
  if exists(select 1 from platform_private.frontdesk_staff fs where fs.tenant_id=(chosen->>'tenantId')::uuid
   and fs.line_user_id=v.recipient and fs.login_channel_id=chosen->>'loginChannelId'
   and fs.status='approved' and fs.permission_mode='review' and fs.oa_verified_at is not null
   and greatest(fs.oa_verified_at,fs.reviewed_at)>coalesce(fs.access_revoked_before,'-infinity'::timestamptz)) then
   can_review:=true;
   review_message:=platform_private.shared_frontdesk_review_message(t.runtime_schema,j.booking_id,j.event_key);
  end if;
  return jsonb_build_object('recipientId',v.recipient,'liffId',chosen->'liffId','business',chosen->'business',
$merchant$);
 source:=replace(source,suffix,$fields$
   'reviewMessage',review_message,
   'mode',r->'mode','envelope',r->'envelope','credentialTenantId',r->'credentialTenantId'
$fields$);
 source:=replace(source,' return jsonb_build_object(''recipientId'',v.recipient,''liffId'',v.liff_id,''business'',t.slug,',$platform$
 if exists(select 1 from platform_private.shared_frontdesk_staff fs
  join platform_private.shared_frontdesk_grants g on g.staff_id=fs.id and g.tenant_id=t.id
  join platform_private.shared_frontdesk_stores st on st.tenant_id=g.tenant_id
  join platform_private.shared_frontdesk_portal cfg on cfg.singleton and cfg.enabled
   and cfg.login_channel_id=fs.login_channel_id and cfg.identity_generation=fs.identity_generation
  where fs.line_user_id=v.recipient and fs.status='approved' and st.enabled and g.can_review and (st.allow_confirm or st.allow_reject)
   and j.created_at>coalesce(greatest(fs.access_revoked_before,g.access_revoked_before,st.access_revoked_before),'-infinity'::timestamptz)) then
  review_message:=platform_private.shared_frontdesk_review_message(t.runtime_schema,j.booking_id,j.event_key);
 end if;
 return jsonb_build_object('recipientId',v.recipient,'liffId',v.liff_id,'business',t.slug,
$platform$);
 if position('reviewTargetBusiness' in source)=0 or position('platform_private.shared_frontdesk_review_message' in source)=0
  then raise exception 'SHARED_FRONTDESK_REVIEW_NOTICE_ROUTE_CONTRACT';end if;
 execute source;
end $migrate$;

create function platform_private.shared_frontdesk_review_message(s text,bid uuid,ek text)
returns text language plpgsql stable security invoker set search_path='' as $fn$
declare msg text;
begin
 if coalesce(s,'') !~ '^business_[0-9a-f]{32}$' then return null;end if;
 if ek ~ '^frontdesk-edit:[0-9]{1,18}$' then
  execute format($value$
   select '【櫃檯修改預約】'||E'\n日期：'||to_char(b.start_at,'YYYY-MM-DD')||
          E'\n時段：'||to_char(b.start_at,'HH24:MI')||'–'||to_char(b.end_at,'HH24:MI')||
          E'\n技師或服務項目已更新，請開啟預約查看最新資料。'
    from %I.bookings b where b.id=$1
  $value$,s) into msg using bid;
 else
  -- Copy the exact local outbox card for this event, including the existing
  -- redaction/formatting. Never load a different booking or event as a fallback.
  execute format('select j.message_text from %I.notice_outbox j
   where j.booking_id=$1 and j.event_key=$2 and j.channel in (''frontdesk'',''admin'') order by (j.channel=''frontdesk'') desc,j.id limit 1',s)
  into msg using bid,ek;
 end if;
 return msg;
end $fn$;
revoke all on function platform_private.shared_frontdesk_review_message(text,uuid,text)
 from public,anon,authenticated,service_role;

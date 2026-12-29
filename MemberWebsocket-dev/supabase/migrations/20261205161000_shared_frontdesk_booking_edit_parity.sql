-- Both authenticated entrypoints use the same transaction and outbox. Only
-- the caller-specific permission check differs; no local staff is provisioned.
do $migrate$
declare source text;
 sig constant text:='public.platform_frontdesk_booking_edit(uuid,text,text,timestamptz,text,jsonb)';
 old_name constant text:='public.platform_frontdesk_booking_edit(';
 old_gate constant text:=' perform public.platform_frontdesk_request(p_tenant_id,p_actor,p_channel_id,p_issued_at,''sync.status'',''{}'');';
begin
 select pg_get_functiondef(sig::regprocedure) into strict source;
 if position(old_name in source)=0 or position(old_gate in source)=0 then
  raise exception 'SHARED_FRONTDESK_EDIT_CORE_CONTRACT';
 end if;
 execute replace(replace(source,old_name,'platform_private.frontdesk_booking_edit_core('),old_gate,'');
end $migrate$;

revoke all on function platform_private.frontdesk_booking_edit_core(uuid,text,text,timestamptz,text,jsonb)
 from public,anon,authenticated,service_role;

create or replace function public.platform_frontdesk_booking_edit(
 p_tenant_id uuid,p_actor text,p_channel_id text,p_issued_at timestamptz,p_action text,p_body jsonb
) returns jsonb language plpgsql security definer set search_path='' as $fn$
begin
 perform public.platform_frontdesk_request(p_tenant_id,p_actor,p_channel_id,p_issued_at,'sync.status','{}');
 return platform_private.frontdesk_booking_edit_core(p_tenant_id,p_actor,p_channel_id,p_issued_at,p_action,p_body);
end $fn$;

do $migrate$
declare source text;
 gate constant text:=' if jsonb_typeof(p_body) is distinct from ''object'' or p_action is null';
 entry constant text:=$edit$
 if p_action in ('booking.edit.list','booking.edit.options','booking.edit.save') then
  if coalesce(p_slug,'') !~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*$' or length(p_slug) not between 3 and 40
   or jsonb_typeof(p_body) is distinct from 'object' then raise exception 'PLATFORM_INVALID_INPUT';end if;
  select id into v_id from platform_private.tenants where slug=p_slug;
  -- 'read' means a current, explicitly granted reviewer, never notify-only.
  -- This matches the individual portal's approved reviewer edit policy.
  perform platform_private.require_shared_frontdesk_store(p_actor,p_channel_id,'https://access.line.me',
    p_issued_at,v_id,'read');
  v_result:=platform_private.frontdesk_booking_edit_core(v_id,p_actor,p_channel_id,p_issued_at,
    split_part(p_action,'.',3),p_body);
  if p_action='booking.edit.save' and v_result->>'changed'='true' then
   return v_result||jsonb_build_object('dispatchTenantId',v_id);
  end if;
  return v_result;
 end if;
$edit$;
begin
 select pg_get_functiondef('public.platform_shared_frontdesk_request(text,text,timestamptz,text,text,jsonb)'::regprocedure)
 into strict source;
 if position(gate in source)=0 then raise exception 'SHARED_FRONTDESK_EDIT_ENTRY_CONTRACT';end if;
 execute replace(source,gate,entry||gate);
end $migrate$;

notify pgrst,'reload schema';

-- Scope the canonical editor for an approved home or adopted-source staff
-- identity. The distinct platform-shared reviewer keeps its existing grants.
create function platform_private.frontdesk_edit_allows_view(
 s text,bid uuid,booking_status text,allow_confirmed boolean,allow_modification boolean
) returns boolean language sql stable security invoker set search_path='' as $fn$
 select case booking_status
  when 'confirmed' then allow_confirmed is true
  when 'pending' then case when allow_modification is true then true
    else platform_private.frontdesk_review_kind(s,bid,'pending')='new' end
  else false end
$fn$;
revoke all on function platform_private.frontdesk_edit_allows_view(text,uuid,text,boolean,boolean)
 from public,anon,authenticated,service_role;

do $install_scoped_edit$
declare d text; i int;
 previous_segments text[]:=array[
  'platform_private.frontdesk_booking_edit_core(',
  'p_action text, p_body jsonb)',
  $$ if p_action='list' then$$,
  '   return r.result||jsonb_build_object(''alreadyApplied'',true);',
  ' before_rows:=platform_private.frontdesk_edit_sources(s,bid);'
 ];
 scoped_segments text[]:=array[
  'platform_private.frontdesk_booking_edit_scoped(',
  'p_action text, p_body jsonb, p_allow_confirmed boolean, p_allow_modification boolean)',
  $$ if p_action='list' then
  if p_allow_confirmed is not true then raise exception 'FRONTDESK_BOOKING_VIEW_FORBIDDEN';end if;$$,
  $$   -- A cached write never outranks the currently locked booking scope.
   if p_allow_confirmed is not true or p_allow_modification is not true then
    execute format('select status from %I.bookings where id=$1 for share',s) into replay_status using bid;
    if not platform_private.frontdesk_edit_allows_view(s,bid,replay_status,p_allow_confirmed,p_allow_modification)
     then raise exception 'FRONTDESK_BOOKING_VIEW_FORBIDDEN';end if;
   end if;
   return r.result||jsonb_build_object('alreadyApplied',true);$$,
  $$ if not platform_private.frontdesk_edit_allows_view(s,bid,b.status,p_allow_confirmed,p_allow_modification)
  then raise exception 'FRONTDESK_BOOKING_VIEW_FORBIDDEN';end if;
 before_rows:=platform_private.frontdesk_edit_sources(s,bid);$$
 ];
begin
 select pg_get_functiondef('platform_private.frontdesk_booking_edit_core(uuid,text,text,timestamptz,text,jsonb)'::regprocedure)
 into strict d;
 for i in 1..cardinality(previous_segments) loop
  if length(d)-length(replace(d,previous_segments[i],''))<>length(previous_segments[i]) then
   raise exception 'FRONTDESK_EDIT_VIEW_CORE_DRIFT: %',i;
  end if;
  d:=replace(d,previous_segments[i],scoped_segments[i]);
 end loop;
 if length(d)-length(replace(d,' audit_id bigint;',''))<>length(' audit_id bigint;') then
  raise exception 'FRONTDESK_EDIT_VIEW_REPLAY_DRIFT';
 end if;
 execute replace(d,' audit_id bigint;',' audit_id bigint; replay_status text;');
end $install_scoped_edit$;
revoke all on function platform_private.frontdesk_booking_edit_scoped(uuid,text,text,timestamptz,text,jsonb,boolean,boolean)
 from public,anon,authenticated,service_role;

-- Keep one edit implementation and preserve the older private signature for
-- the platform's separate shared reviewer authorizer.
create or replace function platform_private.frontdesk_booking_edit_core(
 p_tenant_id uuid,p_actor text,p_channel_id text,p_issued_at timestamptz,p_action text,p_body jsonb
) returns jsonb language sql security invoker set search_path='' as $fn$
 select platform_private.frontdesk_booking_edit_scoped(p_tenant_id,p_actor,p_channel_id,p_issued_at,p_action,p_body,true,true)
$fn$;
revoke all on function platform_private.frontdesk_booking_edit_core(uuid,text,text,timestamptz,text,jsonb)
 from public,anon,authenticated,service_role;

create function platform_private.frontdesk_booking_edit_for_reviewer(
 p_source uuid,p_target uuid,p_actor text,p_channel_id text,p_issued_at timestamptz,p_action text,p_body jsonb
) returns jsonb language plpgsql security invoker set search_path='' as $fn$
declare scope jsonb;
begin
 scope:=platform_private.frontdesk_reviewer_booking_views(p_source,p_actor,p_channel_id);
 return platform_private.frontdesk_booking_edit_scoped(p_target,p_actor,p_channel_id,p_issued_at,p_action,p_body,
   (scope->>'allowConfirmedBookings')::boolean,(scope->>'allowModificationReview')::boolean);
end $fn$;
revoke all on function platform_private.frontdesk_booking_edit_for_reviewer(uuid,uuid,text,text,timestamptz,text,jsonb)
 from public,anon,authenticated,service_role;

do $route_scoped_edit$
declare d text; signature regprocedure; old_anchor text; new_anchor text;
begin
 foreach signature in array array[
  'public.platform_frontdesk_booking_edit(uuid,text,text,timestamptz,text,jsonb)'::regprocedure,
  'public.platform_merchant_source_frontdesk_request(uuid,text,text,timestamptz,text,text,jsonb)'::regprocedure
 ] loop
  select pg_get_functiondef(signature) into strict d;
  if signature='public.platform_frontdesk_booking_edit(uuid,text,text,timestamptz,text,jsonb)'::regprocedure then
   old_anchor:='platform_private.frontdesk_booking_edit_core(p_tenant_id,';
   new_anchor:='platform_private.frontdesk_booking_edit_for_reviewer(p_tenant_id,p_tenant_id,';
  else
   old_anchor:='platform_private.frontdesk_booking_edit_core(v_id,';
   new_anchor:='platform_private.frontdesk_booking_edit_for_reviewer(p_source,v_id,';
  end if;
  if length(d)-length(replace(d,old_anchor,''))<>length(old_anchor) then
   raise exception 'FRONTDESK_EDIT_VIEW_ROUTE_DRIFT: %',signature;
  end if;
  execute replace(d,old_anchor,new_anchor);
 end loop;
end $route_scoped_edit$;
notify pgrst,'reload schema';

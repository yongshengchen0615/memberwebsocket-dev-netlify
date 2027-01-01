-- #434. Preserve approved reviewers' existing behavior; this flag never
-- authorizes review, expands a booking view or bypasses a store grant.
alter table platform_private.frontdesk_staff
 add column allow_booking_edit boolean not null default true;

-- Extend the existing versioned transaction and its response, including
-- single-person writes. A missing key in an older request preserves the flag.
do $staff_edit$
declare
 f regprocedure:='public.platform_frontdesk_admin(text,uuid,timestamptz,text,jsonb)'::regprocedure;
 d text; part text; i int;
 anchors constant text[]:=array[
  $$or (item ? 'allowModificationReview' and jsonb_typeof(item->'allowModificationReview') is distinct from 'boolean')$$,
  $$or (p_body ? 'allowModificationReview' and jsonb_typeof(p_body->'allowModificationReview') is distinct from 'boolean')$$,
  $$allow_modification_review=coalesce((item->>'allowModificationReview')::boolean,allow_modification_review),$$,
  $$allow_modification_review=coalesce((p_body->>'allowModificationReview')::boolean,allow_modification_review),$$
 ];
begin
 d:=pg_get_functiondef(f);
 for i in 1..cardinality(anchors) loop
  part:=anchors[i];
  if length(d)-length(replace(d,part,''))<>length(part) then raise exception 'FRONTDESK_EDIT_GRANT_WRITE_DRIFT: %',i;end if;
  d:=replace(d,part,part||E'\n    '||replace(replace(part,'allow_modification_review','allow_booking_edit'),'allowModificationReview','allowBookingEdit'));
 end loop;
 execute d;
 d:=pg_get_functiondef('platform_private.frontdesk_staff_json(platform_private.frontdesk_staff)'::regprocedure);
 part:=$$'allowModificationReview',s.allow_modification_review,$$;
 if length(d)-length(replace(d,part,''))<>length(part) then raise exception 'FRONTDESK_EDIT_GRANT_PROJECTION_DRIFT';end if;
 execute replace(d,part,part||$$'allowBookingEdit',s.allow_booking_edit,$$);
end $staff_edit$;

-- Home and adopted desks lock the authenticated SOURCE staff row. The
-- existing route guard locks the merchant and verifies the relationship.
create or replace function platform_private.frontdesk_reviewer_booking_views(p_tenant uuid,p_actor text,p_channel text)
 returns jsonb language plpgsql security invoker set search_path='' as $fn$
declare scope jsonb;
begin
 select jsonb_build_object('allowConfirmedBookings',s.allow_confirmed_bookings,
  'allowModificationReview',s.allow_modification_review,'allowBookingEdit',s.allow_booking_edit) into scope
 from platform_private.frontdesk_staff s
 where s.tenant_id=p_tenant and s.login_channel_id=p_channel and s.line_user_id=p_actor
  and s.status='approved' and s.permission_mode='review'
 for share;
 if not found then raise exception 'FRONTDESK_REVIEW_REQUIRED';end if;
 return scope;
end $fn$;
revoke all on function platform_private.frontdesk_reviewer_booking_views(uuid,text,text)
 from public,anon,authenticated,service_role;

-- The legacy 'list' is a read of confirmed bookings. It still uses the
-- original confirmed-view guard. Options, slots, new writes AND replays
-- must be authorized before the canonical editor can read cached results.
create or replace function platform_private.frontdesk_booking_edit_for_reviewer(
 p_source uuid,p_target uuid,p_actor text,p_channel_id text,p_issued_at timestamptz,p_action text,p_body jsonb
) returns jsonb language plpgsql security invoker set search_path='' as $fn$
declare scope jsonb;
begin
 scope:=platform_private.frontdesk_reviewer_booking_views(p_source,p_actor,p_channel_id);
 if p_action is distinct from 'list' and scope->'allowBookingEdit' is distinct from 'true'::jsonb then
  raise exception 'FRONTDESK_EDIT_FORBIDDEN';
 end if;
 return platform_private.frontdesk_booking_edit_scoped(p_target,p_actor,p_channel_id,p_issued_at,p_action,p_body,
   (scope->>'allowConfirmedBookings')::boolean,(scope->>'allowModificationReview')::boolean);
end $fn$;
revoke all on function platform_private.frontdesk_booking_edit_for_reviewer(uuid,uuid,text,text,timestamptz,text,jsonb)
 from public,anon,authenticated,service_role;

-- Source probes, roster and alert snapshots already use the common scope.
-- Keep the local probe on its existing authorized staff row.
do $local_probe$
declare
 d text:=pg_get_functiondef('public.platform_frontdesk_request(uuid,text,text,timestamptz,text,jsonb)'::regprocedure);
 part constant text:=$a$return jsonb_build_object('revision',hash,'bookingViews',jsonb_build_object($a$;
begin
 if length(d)-length(replace(d,part,''))<>length(part) then raise exception 'FRONTDESK_EDIT_PROBE_DRIFT';end if;
 execute replace(d,part,part||$$'allowBookingEdit',s.allow_booking_edit,$$);
end $local_probe$;

-- Private empty hint only. No booking mutation or extra timer is needed.
do $edit_hint$
declare
 d text:=pg_get_functiondef('platform_private.frontdesk_access_invalidate()'::regprocedure);
 part text;
begin
 foreach part in array array['new','old'] loop
  if length(d)-length(replace(d,part||'.allow_modification_review)',''))<>length(part||'.allow_modification_review)')
   then raise exception 'FRONTDESK_EDIT_INVALIDATION_DRIFT';end if;
  d:=replace(d,part||'.allow_modification_review)',part||'.allow_modification_review,'||part||'.allow_booking_edit)');
 end loop;
 execute d;
end $edit_hint$;
drop trigger frontdesk_staff_access_invalidation on platform_private.frontdesk_staff;
create trigger frontdesk_staff_access_invalidation
 after update of status,permission_mode,access_revoked_before,allow_confirmed_bookings,allow_modification_review,allow_booking_edit
 or delete on platform_private.frontdesk_staff
 for each row execute function platform_private.frontdesk_access_invalidate();

notify pgrst,'reload schema';

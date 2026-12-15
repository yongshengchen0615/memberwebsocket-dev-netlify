-- Attribute-level restrictions on an existing per-person review grant. The
-- defaults preserve reviewers' old access but never grant review by themselves.
alter table platform_private.frontdesk_staff
 add column allow_confirmed_bookings boolean not null default true,
 add column allow_modification_review boolean not null default true;

do $install_staff_views$
declare
 projection text;
 administrator text;
 anchor text;
 old_projection constant text:=$a$'permissionMode',s.permission_mode,$a$;
 new_projection constant text:=$a$'permissionMode',s.permission_mode,
  'allowConfirmedBookings',s.allow_confirmed_bookings,
  'allowModificationReview',s.allow_modification_review,$a$;
 batch_anchor constant text:=$a$allow_notification_toggle=(item->>'allowNotificationToggle')::boolean,$a$;
 single_anchor constant text:=$a$allow_notification_toggle=coalesce((p_body->>'allowNotificationToggle')::boolean,allow_notification_toggle),$a$;
begin
 select pg_get_functiondef('platform_private.frontdesk_staff_json(platform_private.frontdesk_staff)'::regprocedure) into strict projection;
 if length(projection)-length(replace(projection,old_projection,''))<>length(old_projection) then
  raise exception 'FRONTDESK_STAFF_VIEW_PROJECTION_DRIFT';
 end if;
 execute replace(projection,old_projection,new_projection);

 -- Modify only the staff update fields inside the existing authorized atomic
 -- transaction. Versions, retry keys, and notification reconciliation stay intact.
 select pg_get_functiondef('public.platform_frontdesk_admin(text,uuid,timestamptz,text,jsonb)'::regprocedure) into strict administrator;
 anchor:=$a$or jsonb_typeof(item->'allowNotificationToggle') is distinct from 'boolean'$a$;
 if length(administrator)-length(replace(administrator,anchor,''))<>length(anchor)
   or length(administrator)-length(replace(administrator,batch_anchor,''))<>length(batch_anchor)
   or length(administrator)-length(replace(administrator,single_anchor,''))<>length(single_anchor) then
  raise exception 'FRONTDESK_STAFF_VIEW_WRITE_DRIFT';
 end if;
 administrator:=replace(administrator,anchor,anchor||$a$
    or (item ? 'allowConfirmedBookings' and jsonb_typeof(item->'allowConfirmedBookings') is distinct from 'boolean')
    or (item ? 'allowModificationReview' and jsonb_typeof(item->'allowModificationReview') is distinct from 'boolean')$a$);
 administrator:=replace(administrator,batch_anchor,batch_anchor||$a$
    allow_confirmed_bookings=coalesce((item->>'allowConfirmedBookings')::boolean,allow_confirmed_bookings),
    allow_modification_review=coalesce((item->>'allowModificationReview')::boolean,allow_modification_review),$a$);
 anchor:=$a$elsif p_action='staff.save' then$a$;
 if length(administrator)-length(replace(administrator,anchor,''))<>length(anchor) then
  raise exception 'FRONTDESK_STAFF_VIEW_SINGLE_DRIFT';
 end if;
 administrator:=replace(administrator,anchor,anchor||$a$
  if (p_body ? 'allowConfirmedBookings' and jsonb_typeof(p_body->'allowConfirmedBookings') is distinct from 'boolean')
   or (p_body ? 'allowModificationReview' and jsonb_typeof(p_body->'allowModificationReview') is distinct from 'boolean')
  then raise exception 'PLATFORM_INVALID_INPUT';end if;$a$);
 administrator:=replace(administrator,single_anchor,single_anchor||$a$
   allow_confirmed_bookings=coalesce((p_body->>'allowConfirmedBookings')::boolean,allow_confirmed_bookings),
   allow_modification_review=coalesce((p_body->>'allowModificationReview')::boolean,allow_modification_review),$a$);
 execute administrator;
end $install_staff_views$;

notify pgrst,'reload schema';

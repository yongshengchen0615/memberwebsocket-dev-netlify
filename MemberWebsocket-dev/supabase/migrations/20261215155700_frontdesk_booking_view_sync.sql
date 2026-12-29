-- The existing authenticated fallback probe also carries the current compact
-- scope. A permission change need not create a booking revision or more pollers.
do $frontdesk_view_sync$
declare d text; f regprocedure; flags text;
 a constant text:=$src$return jsonb_build_object('revision',hash);$src$;
 local_probe constant regprocedure:='public.platform_frontdesk_request(uuid,text,text,timestamptz,text,jsonb)'::regprocedure;
 source_probe constant regprocedure:='platform_private.execute_source_frontdesk_booking(uuid,uuid,text,text,timestamptz,text,jsonb)'::regprocedure;
begin
 foreach f in array array[local_probe,source_probe] loop
  select pg_get_functiondef(f) into strict d;
  if length(d)-length(replace(d,a,''))<>length(a) then
   raise exception 'FRONTDESK_VIEW_SYNC_DRIFT: %',f;
  end if;
  flags:=case when f=local_probe then $src$jsonb_build_object(
   'allowConfirmedBookings',s.allow_confirmed_bookings,'allowModificationReview',s.allow_modification_review)$src$
   else 'platform_private.frontdesk_reviewer_booking_views(p_source,p_actor,p_channel_id)' end;
  execute replace(d,a,'return jsonb_build_object(''revision'',hash,''bookingViews'','||flags||');');
 end loop;
end $frontdesk_view_sync$;
notify pgrst,'reload schema';

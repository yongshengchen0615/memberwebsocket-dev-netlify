-- Filter unauthorized modification alerts before the size cap. The qualified
-- review snapshot can carry view scope; the access-only snapshot stays empty.
do $frontdesk_booking_view_alert_scope$
declare d text; i integer;
 f regprocedure:='public.platform_frontdesk_alert_snapshot(text,uuid,text,text,text,timestamptz,uuid)'::regprocedure;
 a constant text[]:=array[
  'target uuid; payload jsonb;',
  ' -- A too-large set is not authoritative',
  'and ($1::uuid is null or b.id=$1) limit 513',
  'select id,platform_private.frontdesk_review_kind($2,id,''pending'') kind from pending',
  'using p_booking_id,t.runtime_schema;',
  'return payload||jsonb_build_object(''topic'',''frontdesk-alert:''||'
 ];
 b constant text[]:=array[
  'target uuid; payload jsonb; views jsonb;',
  $v$ views:=case when p_surface in ('local','source')
  then platform_private.frontdesk_reviewer_booking_views(p_source,p_actor,p_channel_id)
  else jsonb_build_object('allowConfirmedBookings',true,'allowModificationReview',true) end;
 -- A too-large set is not authoritative$v$,
  $v$and ($1::uuid is null or b.id=$1)
    and (case when $3::boolean then true else platform_private.frontdesk_review_kind($2,b.id,'pending')='new' end)
   limit 513$v$,
  $v$select id,case when $3::boolean then platform_private.frontdesk_review_kind($2,id,'pending') else 'new' end kind from pending$v$,
  $v$using p_booking_id,t.runtime_schema,(views->>'allowModificationReview')::boolean;$v$,
  'return payload||jsonb_build_object(''bookingViews'',views,''topic'',''frontdesk-alert:''||'
 ];
begin
 select pg_get_functiondef(f) into strict d;
 for i in 1..cardinality(a) loop
  if length(d)-length(replace(d,a[i],''))<>length(a[i]) then
   raise exception 'FRONTDESK_ALERT_VIEW_SCOPE_DRIFT: %',i;
  end if;
  d:=replace(d,a[i],b[i]);
 end loop;
 execute d;
end $frontdesk_booking_view_alert_scope$;
notify pgrst,'reload schema';

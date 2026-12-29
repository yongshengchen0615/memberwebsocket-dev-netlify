-- Apply the same scoped reads to legacy and notification deep links.
-- Filter before pagination; do not alter existing tenant/authentication guards.
do $booking_views_legacy$
declare
 local_queue regprocedure:='public.platform_frontdesk_request(uuid,text,text,timestamptz,text,jsonb)'::regprocedure;
 source_queue regprocedure:='public.platform_merchant_source_frontdesk_request(uuid,text,text,timestamptz,text,text,jsonb)'::regprocedure;
 f regprocedure; d text; i integer; before_parts text[]; after_parts text[];
begin
 foreach f in array array[local_queue,source_queue] loop
  if f=local_queue then
   before_parts:=array[
    $a$select platform_private.frontdesk_booking_json($1,id) from %I.bookings where id=$2$a$,
    $a$into v using t.runtime_schema,bid;$a$,
    $a$select id,start_at from %I.bookings where status='pending'$a$,
    $a$using t.runtime_schema, (p_body#>>'{cursor,startAt}')::timestamp,(p_body#>>'{cursor,id}')::uuid;$a$
   ];
   after_parts:=array[
    $a$select platform_private.frontdesk_booking_json($1,id) from %I.bookings where id=$2
      and (status<>''confirmed'' or $3::boolean)
      and (case when $4::boolean or status not in (''pending'',''rejected'') then true
        else platform_private.frontdesk_review_kind($1,id,status)<>''modification'' end)$a$,
    $a$into v using t.runtime_schema,bid,s.allow_confirmed_bookings,s.allow_modification_review;$a$,
    $a$select id,start_at from %I.bookings where status='pending'
          and (case when $4::boolean then true else platform_private.frontdesk_review_kind($1,id,'pending')='new' end)$a$,
    $a$using t.runtime_schema, (p_body#>>'{cursor,startAt}')::timestamp,(p_body#>>'{cursor,id}')::uuid,s.allow_modification_review;$a$
   ];
  else
   before_parts:=array[
    $a$select b.id,b.start_at from %I.bookings b where b.status='pending'$a$,
    $a$using v_tenant.runtime_schema,v_booking_id,v_booking_day,v_cursor_at,v_cursor_id;$a$
   ];
   after_parts:=array[
    $a$select b.id,b.start_at from %I.bookings b where b.status='pending'
     and (case when $6::boolean then true else platform_private.frontdesk_review_kind($1,b.id,'pending')='new' end)$a$,
    $a$using v_tenant.runtime_schema,v_booking_id,v_booking_day,v_cursor_at,v_cursor_id,
     (platform_private.frontdesk_reviewer_booking_views(p_source,p_actor,p_channel_id)->>'allowModificationReview')::boolean;$a$
   ];
  end if;
  select pg_get_functiondef(f) into strict d;
  for i in 1..cardinality(before_parts) loop
   if length(d)-length(replace(d,before_parts[i],''))<>length(before_parts[i]) then
    raise exception 'FRONTDESK_LEGACY_BOOKING_VIEW_DRIFT: % (%)',f,i;
   end if;
   d:=replace(d,before_parts[i],after_parts[i]);
  end loop;
  execute d;
 end loop;
end $booking_views_legacy$;
notify pgrst,'reload schema';

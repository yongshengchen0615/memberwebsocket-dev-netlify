-- The authorized edit options already read this merchant's service catalog.
-- Project only the display price and the same type order used by member booking.
-- Do not alter eligibility, selected line snapshots, request payloads or writes.
do $patch$
declare src text; patch record;
begin
 select pg_get_functiondef('platform_private.frontdesk_booking_edit_scoped(uuid,text,text,timestamptz,text,jsonb,boolean,boolean)'::regprocedure) into strict src;
 for patch in select * from (values
  ($a$'services',coalesce((select jsonb_agg(jsonb_build_object('id',id,'name',title,'active',is_active,$a$,
   $b$'serviceTypes',coalesce((select jsonb_agg(name order by sort_order,created_at) from %1$I.booking_service_types),'[]'::jsonb),
    'services',coalesce((select jsonb_agg(jsonb_build_object('id',id,'name',title,'active',is_active,'priceAmount',price_amount,$b$),
  ($a$order by service_type,title,id)$a$,$b$order by created_at,id)$b$)
 ) v(before_sql,after_sql) loop
  if length(src)-length(replace(src,patch.before_sql,''))<>length(patch.before_sql) then
   raise exception 'FRONTDESK_EDIT_DISPLAY_ORDER_CONTRACT';
  end if;
  src:=replace(src,patch.before_sql,patch.after_sql);
 end loop;
 execute src;
end $patch$;

-- The same authorized booking card is used by local, platform-shared and
-- merchant-source desks. Expose only a display reason matching the existing
-- transaction checks; never expose the request ID or relax the write guard.
-- Reuse already-projected participant details, with no extra database read.
do $editability$
declare src text;
 anchor constant text:=$a$'bookingDate',b.booking_date,'startAt',b.start_at,'endAt',b.end_at,$a$;
 replacement constant text:=$b$'bookingDate',b.booking_date,'startAt',b.start_at,'endAt',b.end_at,
   'editUnavailableReason',case
     when b.status not in ('pending','confirmed') then 'status'
     when b.request_id like 'PHONE-%%' then 'phone'
     when b.start_at<=timezone('Asia/Taipei',clock_timestamp()) then 'started'
     when b.cancellation_requested_at is not null and b.cancellation_reviewed_at is null then 'cancellation'
     else null end,$b$;
 return_anchor constant text:=' return v;';
 return_replacement constant text:=$r$ if v is not null and v->>'editUnavailableReason' is null and (
   (v->>'partySize')::int not between 1 and 10
   or jsonb_array_length(v->'participants')<>(v->>'partySize')::int
   or exists(select 1 from jsonb_array_elements(v->'participants') person where jsonb_array_length(person->'services')=0)
 ) then v:=jsonb_set(v,'{editUnavailableReason}',to_jsonb('incomplete'::text));end if;
 return v;$r$;
begin
 select pg_get_functiondef('platform_private.frontdesk_booking_json(text,uuid)'::regprocedure) into strict src;
 if length(src)-length(replace(src,anchor,''))<>length(anchor)
   or length(src)-length(replace(src,return_anchor,''))<>length(return_anchor)
 then raise exception 'FRONTDESK_EDIT_CARD_CONTRACT';end if;
 execute replace(replace(src,anchor,replacement),return_anchor,return_replacement);
end $editability$;

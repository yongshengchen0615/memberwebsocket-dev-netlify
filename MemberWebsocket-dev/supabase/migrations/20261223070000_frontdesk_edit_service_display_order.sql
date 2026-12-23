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

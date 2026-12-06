-- Reuse the same authorized booking name (including the member's surname
-- and salutation) as admin/desk/member notices. Most member bookings have
-- no custom contact_surname. Do not reveal the latest name to historical
-- removals, or copy phone/other contact data into a technician card.
-- Legacy delegated bookings keep the same recipient identity as technician confirmation.
do $edit_booker$
declare
 src text;
 old_expr constant text:=$old$then coalesce(nullif(btrim(b.contact_surname),''),'會員') else '' end booking_name,$old$;
 new_expr constant text:=$new$then coalesce(case
      when b.service_recipient_member_id is not null and b.contact_source is distinct from 'custom'
       then (select nullif(btrim(m.surname),'')||
        case m.salutation when 'mr' then '先生' when 'ms' then '小姐' else '' end
        from %1$I.members m where m.id=b.service_recipient_member_id)
      else nullif(btrim(platform_private.frontdesk_booking_json(%1$L,b.id)->>'name'),'')
     end,'會員')
     else '' end booking_name,$new$;
begin
 select pg_get_functiondef('platform_private.frontdesk_edit_technician_cards(uuid,uuid,bigint)'::regprocedure) into strict src;
 if length(src)-length(replace(src,old_expr,''))<>length(old_expr) then
  raise exception 'FRONTDESK_TECHNICIAN_EDIT_BOOKER_CONTRACT';
 end if;
 execute replace(src,old_expr,new_expr);
end $edit_booker$;

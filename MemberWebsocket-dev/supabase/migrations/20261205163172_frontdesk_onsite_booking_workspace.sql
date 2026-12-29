-- The workspace groups a booking by the customer's or staff's explicit
-- choices, never by an old temporary capacity allocation.
do $workspace$
declare
 src text;
 old_assignment constant text:='coalesce(r.technician_id,p.technician_id,case when b.party_size=1 then b.technician_id end)';
 new_assignment constant text:='coalesce(p.technician_id,case when b.party_size=1 then b.technician_id end)';
 old_tabs_join constant text:=$q$    left join %1$I.booking_participant_reservations r on r.booking_id=b.id and r.participant_id=p.id and r.is_active
$q$;
 old_page_join constant text:=$q$      left join %1$I.booking_participant_reservations r on r.booking_id=owner.id and r.participant_id=p.id and r.is_active
$q$;
begin
 select pg_get_functiondef('platform_private.frontdesk_technician_workspace(platform_private.tenants,text,jsonb,jsonb)'::regprocedure) into strict src;
 if length(src)-length(replace(src,old_assignment,''))<>2*length(old_assignment)
 or position(old_tabs_join in src)=0 or position(old_page_join in src)=0 then
  raise exception 'ONSITE_BOOKING_FRONTDESK_WORKSPACE_CONTRACT';
 end if;
 execute replace(replace(replace(src,old_assignment,new_assignment),old_tabs_join,''),old_page_join,'');
end $workspace$;

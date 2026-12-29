-- A retained onsite participant does not acquire the old roster's hold.
do $edit$
declare
 src text;
 old_assignment constant text:='coalesce(r.technician_id,p.technician_id,case when b.party_size=1 then b.technician_id end)';
 new_assignment constant text:='coalesce(p.technician_id,case when b.party_size=1 then b.technician_id end)';
 old_join constant text:=$q$  left join %1$I.booking_participant_reservations r on r.participant_id=p.id and r.is_active
$q$;
 old_plan constant text:=$q$ -- On the original slot, keep unchanged on-site assignments instead of
 -- asking the planner to assign a different available technician.
 select jsonb_agg(case when x->>'unchangedAssigned' is not null and x->>'technicianId' is null
    then jsonb_set(x,'{technicianId}',x->'unchangedAssigned') else x end order by (x->>'position')::int)
 into plan_rows from jsonb_array_elements(edit_rows) x;$q$;
begin
 select pg_get_functiondef('platform_private.frontdesk_booking_edit_core(uuid,text,text,timestamptz,text,jsonb)'::regprocedure) into strict src;
 if length(src)-length(replace(src,old_plan,''))<>length(old_plan) then
  raise exception 'ONSITE_BOOKING_FRONTDESK_EDIT_CONTRACT';
 end if;
 execute replace(src,old_plan,' -- Onsite positions remain unassigned in both preview and save. '||E'\n plan_rows:=edit_rows;');
 select pg_get_functiondef('platform_private.frontdesk_edit_sources(text,uuid)'::regprocedure) into strict src;
 if length(src)-length(replace(src,old_assignment,''))<>length(old_assignment) then
  raise exception 'ONSITE_BOOKING_FRONTDESK_SOURCE_CONTRACT';
 end if;
 execute replace(replace(src,old_assignment,new_assignment),old_join,'');
end $edit$;

-- TEST-only. Preserve the recorded technician assignment in each event
-- snapshot; all authorized destinations consume identical participant facts.
-- Update only the snapshot projection, not dispatch, contact authorization,
-- cancellation receipts, retry behavior, or delivery state.
do $source$
declare
 definition text;
 group_marker constant text := $old$coalesce(t.name,'現場安排')$old$;
 solo_marker constant text := $old$coalesce(bt.name,'現場安排')$old$;
 solo_gender_marker constant text := $old$case m.salutation when 'mr' then 'male' when 'ms' then 'female' else '' end$old$;
 recipient_join_marker constant text := $old$left join %1$I.members m on m.id=b.member_id$old$;
 recorded_salutation constant text := $read$case when b.service_recipient_member_id is not null then recipient.salutation else coalesce(nullif(b.contact_salutation,''),m.salutation) end$read$;
 group_replacement constant text := $new$coalesce(t.name,case
  when p.technician_id is null and p.gender='female' and exists (
   select 1 from %1$I.booking_participant_items si
   join %1$I.booking_services ss on ss.id=si.service_id
   where si.participant_id=p.id and ss.female_requires_female_technician is true
    and si.service_id<>'00000000-0000-4000-8000-000000000010'::uuid
  ) then '現場安排女技師' else '現場安排' end)$new$;
 solo_replacement constant text := $new$coalesce(bt.name,case
  when b.technician_id is null and (RECORDED_SALUTATION)='ms' and exists (
   select 1 from %1$I.booking_items si
   join %1$I.booking_services ss on ss.id=si.service_id
   where si.booking_id=b.id and ss.female_requires_female_technician is true
    and si.service_id<>'00000000-0000-4000-8000-000000000010'::uuid
  ) then '現場安排女技師' else '現場安排' end)$new$;
begin
 select pg_get_functiondef('platform_private.mobilerun_relay_member_create()'::regprocedure)
  into strict definition;
 if length(definition)-length(replace(definition,group_marker,''))<>length(group_marker)
  or length(definition)-length(replace(definition,solo_marker,''))<>length(solo_marker)
  or length(definition)-length(replace(definition,solo_gender_marker,''))<>length(solo_gender_marker)
  or length(definition)-length(replace(definition,recipient_join_marker,''))<>length(recipient_join_marker) then
  raise exception 'MOBILERUN_PARTICIPANT_SNAPSHOT_DRIFT';
 end if;
 definition:=replace(definition,group_marker,group_replacement);
 definition:=replace(definition,solo_marker,replace(solo_replacement,'RECORDED_SALUTATION',recorded_salutation));
 definition:=replace(definition,solo_gender_marker,'case ('||recorded_salutation||') when ''mr'' then ''male'' when ''ms'' then ''female'' else '''' end');
 definition:=replace(definition,recipient_join_marker,recipient_join_marker||E'\n left join %1$I.members recipient on recipient.id=b.service_recipient_member_id');
 execute definition;
end
$source$;

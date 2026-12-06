-- The optional source position is relative to the existing locked booking at
-- expectedUpdatedAt, not a caller-supplied participant ID. Old clients retain
-- their original positional contract. Kept participants retain their rows so
-- their notes, snapshots and reservation identity are not copied or lost.
do $patch$
declare src text; p record;
begin
 src:=pg_get_functiondef('platform_private.frontdesk_booking_edit_core(uuid,text,text,timestamptz,text,jsonb)'::regprocedure);
 for p in select * from (values
 ($old$ audit_id bigint;$old$,$new$ audit_id bigint;
 mapped boolean:=false; source_pos int; plan_rows jsonb; old_assigned uuid;$new$),
 ($old$ changed_items:=party<>b.party_size;$old$,$new$ changed_items:=party<>b.party_size;
 mapped:=exists(select 1 from jsonb_array_elements(p_body->'participants') j where j ? 'sourcePosition');$new$),
 ($old$for p in select value from jsonb_array_elements(p_body->'participants') order by value->>'position' collate "C" loop$old$,
  $new$for p in select value from jsonb_array_elements(p_body->'participants') order by lpad(value->>'position',2,'0') collate "C" loop$new$),
 ($old$(p-array['position','technicianId','items','gender'])<>'{}'$old$,
  $new$(p-array['position','technicianId','items','gender','sourcePosition'])<>'{}'$new$),
 ($old$  select x into old_person from jsonb_array_elements(before_rows) x where x->>'position'=pos::text;$old$,
  $new$  source_pos:=pos;
  if mapped then
   if not (p ? 'sourcePosition') or (p->'sourcePosition'<>'null'::jsonb and
    (jsonb_typeof(p->'sourcePosition')<>'number' or p->>'sourcePosition' !~ '^(10|[1-9])$'))
   then raise exception 'INVALID_BOOKING_PARTICIPANTS';end if;
   source_pos:=(p->>'sourcePosition')::int;
   if source_pos is not null and (source_pos<pos or source_pos>b.party_size or
    exists(select 1 from jsonb_array_elements(edit_rows) x
     where x->>'sourcePosition' is null or (x->>'sourcePosition')::int>=source_pos))
   then raise exception 'INVALID_BOOKING_PARTICIPANTS';end if;
  end if;
  select x into old_person from jsonb_array_elements(before_rows) x where x->>'position'=source_pos::text;
  if mapped and source_pos is not null and old_person is null
  then raise exception 'INVALID_BOOKING_PARTICIPANTS';end if;
  changed_items:=changed_items or (mapped and source_pos is distinct from pos);$new$),
 ($old$  edit_rows:=edit_rows||jsonb_build_object('position',pos,'technicianId',p->'technicianId',
    'gender',coalesce(old_person->'gender',p->'gender'),'items',normalized,'minutes',person_min);$old$,
  $new$  old_assigned:=case when mapped and old_items=wire_items
   and old_person->'technicianId' is not distinct from p->'technicianId'
   then (old_person->>'assigned')::uuid end;
  edit_rows:=edit_rows||jsonb_build_object('position',pos,'sourcePosition',source_pos,'technicianId',p->'technicianId',
    'unchangedAssigned',old_assigned,'gender',coalesce(old_person->'gender',p->'gender'),'items',normalized,'minutes',person_min);$new$),
 ($old$if p_action='save' and wire_before=wire_after and not time_changed and party=b.party_size then$old$,
  $new$if p_action='save' and wire_before=wire_after and not changed_items and not time_changed and party=b.party_size then$new$),
 ($old$ select jsonb_agg(x order by (x->>'position')::int) into edit_rows from jsonb_array_elements(edit_rows) x;$old$,
  $new$ select jsonb_agg(x order by (x->>'position')::int) into edit_rows from jsonb_array_elements(edit_rows) x;
 -- On the original slot, keep unchanged on-site assignments instead of
 -- asking the planner to assign a different available technician.
 select jsonb_agg(case when x->>'unchangedAssigned' is not null and x->>'technicianId' is null
    then jsonb_set(x,'{technicianId}',x->'unchangedAssigned') else x end order by (x->>'position')::int)
 into plan_rows from jsonb_array_elements(edit_rows) x;$new$),
 ($old$booking_roster_candidate_plan(t.id,slot_cursor,edit_rows,bid,$old$,
  $new$booking_roster_candidate_plan(t.id,slot_cursor,case when slot_cursor=b.start_at then plan_rows else edit_rows end,bid,$new$),
 ($old$booking_roster_lock_plan(t.id,v_start_at,edit_rows,bid,true,store_minutes);
  primary_tech:=$old$,
  $new$booking_roster_lock_plan(t.id,v_start_at,case when not time_changed then plan_rows else edit_rows end,bid,true,store_minutes);
  primary_tech:=$new$),
 ($old$booking_roster_lock_plan(t.id,v_start_at,edit_rows,bid,true,store_minutes);
  elsif$old$,
  $new$booking_roster_lock_plan(t.id,v_start_at,case when not time_changed then plan_rows else edit_rows end,bid,true,store_minutes);
  elsif$new$),
 ($old$ if party<b.party_size then
  execute format('delete from %I.booking_participants where booking_id=$1 and position>$2',s) using bid,party;
 end if;$old$,
  $new$ if mapped then
  execute format('delete from %I.booking_participants where booking_id=$1 and position<>all($2)',s)
   using bid,array(select (x->>'sourcePosition')::int from jsonb_array_elements(edit_rows) x where x->>'sourcePosition' is not null);
 elsif party<b.party_size then
  execute format('delete from %I.booking_participants where booking_id=$1 and position>$2',s) using bid,party;
 end if;$new$),
 ($old$  execute format('update %I.booking_participants set technician_id=$3 where booking_id=$1 and position=$2 returning id',s)
   into participant_id using bid,pos,selected;$old$,
  $new$  -- In-order compaction moves positions only to the left, allowing the
  -- existing immediate UNIQUE (booking_id,position) constraint to stay in place.
  execute format('update %I.booking_participants set technician_id=$3,position=$4 where booking_id=$1 and position=$2 returning id',s)
   into participant_id using bid,(p->>'sourcePosition')::int,selected,pos;$new$)
 ) v(before_sql,after_sql) loop
  if (length(src)-length(replace(src,p.before_sql,'')))/length(p.before_sql)<>1 then
   raise exception 'FRONTDESK_REMOVE_PARTICIPANT_CORE_DRIFT: %',left(p.before_sql,75);
  end if;
  src:=replace(src,p.before_sql,p.after_sql);
 end loop;
 execute src;
end $patch$;

-- The participant identity is internal to the audit/delivery view. Readers
-- keep supporting prior in-flight audits which only stored a position.
do $patch$
declare src text;
begin
 src:=pg_get_functiondef('platform_private.frontdesk_edit_sources(text,uuid)'::regprocedure);
 if position($q$jsonb_build_object('position',p.position,'technicianId',p.technician_id,$q$ in src)=0 then
  raise exception 'FRONTDESK_REMOVE_PARTICIPANT_SOURCE_DRIFT';
 end if;
 execute replace(src,$q$jsonb_build_object('position',p.position,'technicianId',p.technician_id,$q$,
  $q$jsonb_build_object('position',p.position,'participantId',p.id,'technicianId',p.technician_id,$q$);
 src:=pg_get_functiondef('platform_private.frontdesk_edit_affected(jsonb,jsonb)'::regprocedure);
 if position($q$on b->>'position'=a->>'position'$q$ in src)=0 then
  raise exception 'FRONTDESK_REMOVE_PARTICIPANT_DIFF_DRIFT';
 end if;
 execute replace(src,$q$on b->>'position'=a->>'position'$q$,
  $q$on coalesce(b->>'participantId','position:'||(b->>'position'))=coalesce(a->>'participantId','position:'||(a->>'position'))$q$);
 -- Stable-ID events must check whether the technician is back anywhere in
 -- the booking, not merely in a position that may have been compacted.
 src:=pg_get_functiondef('platform_private.frontdesk_edit_technician_cards(uuid,uuid,bigint)'::regprocedure);
 if position($q$where p.position=a.participant_position$q$ in src)=0
    or position($q$where x.participant_position=a.participant_position$q$ in src)=0
 then raise exception 'FRONTDESK_REMOVE_PARTICIPANT_NOTICE_DRIFT';end if;
 src:=replace(src,$q$where p.position=a.participant_position$q$,
  $q$where ((e.metadata->'before'->0 ? 'participantId') or p.position=a.participant_position)$q$);
 execute replace(src,$q$where x.participant_position=a.participant_position$q$,
  $q$where ((e.metadata->'before'->0 ? 'participantId') or x.participant_position=a.participant_position)$q$);
end $patch$;
notify pgrst,'reload schema';

-- Persist only explicitly selected technicians. Revalidate exact positional
-- agreement before touching participants or writing a new capacity claim.
do $onsite_persist$
declare
 src text;
 old_shape constant text:=$old$or cardinality(p_plan) is distinct from party or array_position(p_plan,null) is not null
    or (select count(distinct x) from unnest(p_plan) x)<>party$old$;
 new_shape constant text:=$new$or cardinality(p_plan) is distinct from party
    or (select count(x)<>count(distinct x) from unnest(p_plan) x)$new$;
 old_guard constant text:='if desired is not null and desired is distinct from p_plan[a.position]';
 new_guard constant text:='if desired is distinct from p_plan[a.position]';
 old_insert constant text:=$old$   execute format('insert into %I.booking_participant_reservations$old$;
 new_insert constant text:=$new$   if desired is not null then
   execute format('insert into %I.booking_participant_reservations$new$;
 old_finish constant text:=$old$   written:=written+1;$old$;
 new_finish constant text:=$new$   end if;
   written:=written+1;$new$;
begin
 select pg_get_functiondef('platform_private.booking_roster_persist_assignments(uuid,uuid,jsonb,uuid[])'::regprocedure)
 into strict src;
 if length(src)-length(replace(src,old_shape,''))<>length(old_shape)
 or length(src)-length(replace(src,old_guard,''))<>length(old_guard)
 or length(src)-length(replace(src,old_insert,''))<>length(old_insert)
 or length(src)-length(replace(src,old_finish,''))<>length(old_finish)
 then raise exception 'ONSITE_BOOKING_PERSIST_CONTRACT';end if;
 execute replace(replace(replace(replace(src,old_shape,new_shape),old_guard,new_guard),
   old_insert,new_insert),old_finish,new_finish);
end $onsite_persist$;

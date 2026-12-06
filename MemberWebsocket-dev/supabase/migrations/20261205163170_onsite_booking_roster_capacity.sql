-- A NULL plan position is a valid onsite choice, not permission to pick
-- someone from the merchant's roster. Keep explicit technician guards.
do $onsite_candidate$
declare
 src text;
 old_plan constant text:=$old$), choices as (
     select g.pos,coalesce(jsonb_agg(e.id order by e.id) filter(where e.id is not null),'[]'::jsonb) tech
     from group_rows g left join eligible e on e.pos=g.pos group by g.pos
   )
   select platform_private.booking_roster_match((select jsonb_agg(tech order by pos) from choices))
   from settings cfg
   where exists$old$;
 new_plan constant text:=$new$)
   select (select array_agg(g.requested order by g.pos) from group_rows g)
   from settings cfg
   where (select count(*) from requested_services)=jsonb_array_length($3)
     and (select count(requested) from group_rows)=(select count(distinct requested) from group_rows)
     and not exists(
       select 1 from requested_services r
       where r.valid is not true or r.duration is null or r.duration not between 1 and 1439
          or r.gender not in ('','female','male')
          or (r.requested is null and r.requires_female and r.gender='')
          or (r.requested is not null and not exists(select 1 from eligible e where e.pos=r.pos and e.id=r.requested))
     )
     and exists$new$;
begin
 select pg_get_functiondef('platform_private.booking_roster_candidate_plan(uuid,timestamp,jsonb,uuid,integer,uuid[],boolean,integer)'::regprocedure)
 into strict src;
 if length(src)-length(replace(src,old_plan,''))<>length(old_plan) then
  raise exception 'ONSITE_BOOKING_CANDIDATE_CONTRACT';
 end if;
 execute replace(src,old_plan,new_plan);
end $onsite_candidate$;

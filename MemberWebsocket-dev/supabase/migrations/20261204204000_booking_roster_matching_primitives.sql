-- Transaction-side primitives. No existing RPC or booking clock is changed
-- until the create/update contract installs their callers.
create function platform_private.booking_roster_start_on_grid(
 p_start timestamp, p_open time, p_close time, p_step integer
) returns boolean language sql immutable strict set search_path='' as $fn$
 select coalesce(p_step between 5 and 120 and p_step%5=0 and p_open<>p_close
  and extract(second from p_open)=0 and extract(minute from p_open)::int%5=0
  and exists (
   select 1 from (values (p_start::date),(p_start::date-1)) d(day)
   where p_start>=d.day+p_open
    and p_start<d.day+p_close+case when p_close<p_open then interval '1 day' else interval '0 days' end
    and mod(extract(epoch from (p_start-(d.day+p_open))),nullif(p_step*60::numeric,0))=0
  ),false)
$fn$;

-- Each row is a set of already eligible/available technician IDs for a
-- participant. Explicit assignments are represented by singleton rows;
-- a full matching must therefore retain them. A NULL result means there
-- is no assignment. Left-to-right reservation alone isn't sufficient.
create function platform_private.booking_roster_match(p_candidates jsonb)
returns uuid[] language plpgsql immutable strict set search_path='' as $fn$
declare
 n integer; i integer; head integer; participant integer; assigned integer;
 queue integer[]; matches uuid[]; seen_ids uuid[]; parent_row integer[];
 via_tech uuid[]; next_tech uuid; technician uuid; found_path boolean;
begin
 if jsonb_typeof(p_candidates)<>'array' then return null; end if;
 n:=jsonb_array_length(p_candidates);
 if n not between 1 and 10 then return null; end if;
 if exists(select 1 from jsonb_array_elements(p_candidates) c(value)
           where jsonb_typeof(value)<>'array') then return null; end if;
 if exists(select 1 from jsonb_array_elements(p_candidates) c(value)
           cross join lateral jsonb_array_elements(c.value) t(value)
           where jsonb_typeof(t.value)<>'string'
              or (t.value #>> '{}') !~* '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$')
 then return null; end if;
 matches:=array_fill(null::uuid,array[n]);
 for i in 1..n loop
  queue:=array[i]; head:=1; seen_ids:='{}'::uuid[];
  parent_row:=array_fill(null::integer,array[n]); via_tech:=array_fill(null::uuid,array[n]);
  found_path:=false;
  while head<=cardinality(queue) and not found_path loop
   participant:=queue[head]; head:=head+1;
   for technician in
    select v::uuid from jsonb_array_elements_text(p_candidates->(participant-1)) with ordinality t(v,ord) order by ord
   loop
    if technician=any(seen_ids) then continue; end if;
    seen_ids:=array_append(seen_ids,technician);
    assigned:=array_position(matches,technician);
    if assigned is null then
     -- Follow the augmenting path backwards, reassigning prior rows.
     next_tech:=technician;
     loop
      matches[participant]:=next_tech;
      exit when parent_row[participant] is null;
      next_tech:=via_tech[participant];
      participant:=parent_row[participant];
     end loop;
     found_path:=true;
     exit;
    end if;
    parent_row[assigned]:=participant;
    via_tech[assigned]:=technician;
    queue:=array_append(queue,assigned);
   end loop;
  end loop;
  if not found_path then return null; end if;
 end loop;
 return matches;
end
$fn$;

revoke all on function platform_private.booking_roster_start_on_grid(timestamp,time,time,integer) from public,anon,authenticated;
revoke all on function platform_private.booking_roster_match(jsonb) from public,anon,authenticated;

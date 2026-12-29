-- Consume the exact position-ordered plan selected by the transactional
-- roster lock. Keep the customer's explicit choices separate from internally
-- allocated capacity. This helper is not a callable PostgREST function.
create function platform_private.booking_roster_persist_assignments(
 p_tenant_id uuid,p_booking_id uuid,p_selections jsonb,p_plan uuid[]
) returns void
language plpgsql volatile security invoker set search_path='' as $fn$
declare s text; a record; written integer:=0; party integer; desired uuid;
begin
 select t.runtime_schema into s from platform_private.tenants t
 where t.id=p_tenant_id and t.status='active' and t.features->>'booking'='true'
 and (t.expires_at is null or t.expires_at>statement_timestamp());
 if s is null or s is distinct from ('business_'||replace(p_tenant_id::text,'-',''))
    or jsonb_typeof(p_selections) is distinct from 'array'
 then raise exception 'INVALID_BOOKING_RESERVATION';end if;
 party:=jsonb_array_length(p_selections);
 if party not between 1 and 10 or array_lower(p_plan,1) is distinct from 1
    or cardinality(p_plan) is distinct from party or array_position(p_plan,null) is not null
    or (select count(distinct x) from unnest(p_plan) x)<>party
 then raise exception 'INVALID_BOOKING_RESERVATION';end if;

 -- The exact plan already owns every relevant availability lock. Clear
 -- only this booking's rows first so a valid within-booking swap cannot
 -- conflict with the other participant's old reservation.
 execute format('delete from %I.booking_participant_reservations where booking_id=$1',s) using p_booking_id;
 for a in execute format($query$
   select p.id,p.position,b.booking_date,b.start_time,
          sum(i.unit_duration_minutes*i.quantity)::integer duration
   from %1$I.bookings b
   join %1$I.booking_participants p on p.booking_id=b.id
   join %1$I.booking_participant_items i on i.participant_id=p.id
   where b.id=$1 and b.roster_civil_date and b.party_size=$2 and b.status in ('pending','confirmed')
   group by p.id,p.position,b.booking_date,b.start_time
   order by p.position
 $query$,s) using p_booking_id,party
 loop
   if a.position<>written+1 or a.duration not between 1 and 1439
   then raise exception 'INVALID_BOOKING_RESERVATION';end if;
   desired:=nullif(p_selections->(a.position-1)->>'technicianId','')::uuid;
   if desired is not null and desired is distinct from p_plan[a.position]
   then raise exception 'INVALID_BOOKING_RESERVATION';end if;
   execute format('update %I.booking_participants set technician_id=$2 where id=$1',s)
     using a.id,desired;
   execute format('insert into %I.booking_participant_reservations
     (participant_id,booking_id,technician_id,booking_date,start_time,end_time,is_active)
     values($1,$2,$3,$4,$5,$5+make_interval(mins=>$6),true)
     on conflict(participant_id) do update set technician_id=excluded.technician_id,
       booking_date=excluded.booking_date,start_time=excluded.start_time,end_time=excluded.end_time,
       is_active=true',s)
     using a.id,p_booking_id,p_plan[a.position],a.booking_date,a.start_time,a.duration;
   written:=written+1;
 end loop;
 if written<>party then raise exception 'INVALID_BOOKING_RESERVATION';end if;
exception when exclusion_violation then raise exception 'BOOKING_SLOT_TAKEN';
end
$fn$;
revoke all on function platform_private.booking_roster_persist_assignments(uuid,uuid,jsonb,uuid[])
 from public,anon,authenticated,service_role;

-- Build a private authoritative reservation plan for admin edits without
-- clearing the booking's existing capacity. A caller must first authorize the
-- actor and check its expected version, then apply the plan in this transaction.
create function platform_private.booking_roster_admin_replan(
 p_tenant uuid,p_booking uuid,p_change text,p_edits jsonb
) returns table(selections jsonb,technician_plan uuid[])
language plpgsql volatile security invoker set search_path='' as $fn$
declare s text; b record; store_minutes integer;
begin
 if p_change not in ('items','technicians') or p_change is null
    or jsonb_typeof(p_edits) is distinct from 'array'
    or jsonb_array_length(p_edits) not between 1 and 10
 then raise exception 'INVALID_BOOKING_PARTICIPANTS';end if;
 if exists(select 1 from jsonb_array_elements(p_edits) e
           where coalesce(e->>'position','') !~ '^(10|[1-9])$')
    or (select count(distinct e->>'position') from jsonb_array_elements(p_edits) e)<>jsonb_array_length(p_edits)
 then raise exception 'INVALID_BOOKING_PARTICIPANTS';end if;
 select t.runtime_schema into s from platform_private.tenants t
 where t.id=p_tenant and t.status='active' and t.features->>'booking'='true'
 and (t.expires_at is null or t.expires_at>statement_timestamp());
 if s is null or s is distinct from ('business_'||replace(p_tenant::text,'-',''))
 then raise exception 'BOOKING_NOT_EDITABLE';end if;
 execute format($read$
   select id,start_at,party_size,roster_civil_date,status,cancellation_requested_at,cancellation_reviewed_at
   from %I.bookings where id=$1 for update
 $read$,s) into b using p_booking;
 if b.id is null or not b.roster_civil_date or b.status not in ('pending','confirmed')
    or (b.cancellation_requested_at is not null and b.cancellation_reviewed_at is null)
 then raise exception 'BOOKING_NOT_EDITABLE';end if;
 if b.party_size<>jsonb_array_length(p_edits) then raise exception 'INVALID_BOOKING_PARTICIPANTS';end if;

 execute format($selection$
   select jsonb_agg(jsonb_build_object('gender',p.gender,
     'technicianId',case when $2='technicians' then nullif(j.value->>'technicianId','') else p.technician_id::text end,
     'items',case when $2='items' then j.value->'items' else
       (select jsonb_agg(jsonb_build_object('serviceId',i.service_id,'quantity',i.quantity,'unitDurationMinutes',i.unit_duration_minutes) order by i.service_id)
        from %1$I.booking_participant_items i where i.participant_id=p.id) end) order by p.position)
   from %1$I.booking_participants p
   join jsonb_array_elements($3) j on p.position::text=j.value->>'position'
   where p.booking_id=$1
 $selection$,s) into selections using p_booking,p_change,p_edits;
 if jsonb_typeof(selections) is distinct from 'array' or jsonb_array_length(selections)<>b.party_size
    or exists(select 1 from jsonb_array_elements(selections) e
             where jsonb_typeof(e->'items') is distinct from 'array')
 then raise exception 'INVALID_BOOKING_PARTICIPANTS';end if;

 -- Hold durations and restrictions steady until the caller commits.
 execute format($catalog$
   select x.id from %I.booking_services x where x.id::text in (
      select i->>'serviceId' from jsonb_array_elements($1) p
        cross join lateral jsonb_array_elements(p->'items') i
      union select '00000000-0000-4000-8000-000000000010'
   ) order by x.id for share
 $catalog$,s) using selections;
 execute format('select sum(unit_duration_minutes*quantity)::integer from %I.booking_items
   where booking_id=$1 and service_id=''00000000-0000-4000-8000-000000000010''',s) into store_minutes using p_booking;
 if store_minutes is null or store_minutes<0 or store_minutes>1439 then raise exception 'INVALID_BOOKING_ITEMS';end if;
 technician_plan:=platform_private.booking_roster_lock_plan(p_tenant,b.start_at,selections,p_booking,p_change='technicians',store_minutes);
 return next;
end
$fn$;
revoke all on function platform_private.booking_roster_admin_replan(uuid,uuid,text,jsonb)
 from public,anon,authenticated,service_role;

-- This private read is shared by future transaction callers. Writers must lock
-- the pertinent technician availability keys, recompute the plan, and create
-- the reservations atomically. This migration does not activate any writer.
create function platform_private.booking_roster_candidate_plan(
 p_tenant_id uuid, p_start timestamp, p_participants jsonb, p_excluded_booking uuid,
 p_member_buffer_minutes integer, p_locked_technicians uuid[] default null,
 p_snapshot_durations boolean default false,p_store_minutes integer default null
) returns uuid[]
language plpgsql stable security invoker set search_path='' as $fn$
declare s text; result uuid[];
begin
 if p_tenant_id is null or p_start is null or not isfinite(p_start) or p_member_buffer_minutes is null
    or p_member_buffer_minutes not between 0 and 1439 or jsonb_typeof(p_participants) is distinct from 'array'
 then return null;end if;
 if jsonb_array_length(p_participants) not between 1 and 10 then return null;end if;
 select runtime_schema into s from platform_private.tenants
 where id=p_tenant_id and status='active' and features->>'booking'='true'
 and (expires_at is null or expires_at>statement_timestamp());
 if s is distinct from ('business_'||replace(p_tenant_id::text,'-','')) then return null;end if;

 execute format($sql$
   with settings as (
     select slot_interval_minutes,require_primary_technician,primary_technician_id
     from %1$I.booking_settings where id=1 and max_party_size>=jsonb_array_length($3)
   ), group_rows as (
     select ord::int pos, p, nullif(p->>'technicianId','')::uuid requested, coalesce(p->>'gender','') gender
     from jsonb_array_elements($3) with ordinality j(p,ord)
   ), requested_services as (
     select g.pos,g.requested,g.gender,
       array_agg(svc.id) ids,
       bool_and(svc.id is not null and ($7 or svc.is_active) and coalesce(i->>'quantity' in ('1','2'),false))
         and count(*)=count(distinct svc.id) and count(*)<=20 valid,
       bool_or(svc.female_requires_female_technician) requires_female,
       sum((case when $7 then (i->>'unitDurationMinutes')::integer else svc.duration_minutes end) * (i->>'quantity')::integer)::int duration
     from group_rows g
     cross join lateral jsonb_array_elements(g.p->'items') i
     left join %1$I.booking_services svc on svc.id=(i->>'serviceId')::uuid
       and svc.id<>'00000000-0000-4000-8000-000000000010'::uuid
     group by g.pos,g.requested,g.gender
   ), roster as materialized (
     select t.id,t.gender,t.allowed_service_ids,h.work_start_time,h.work_end_time
     from %1$I.booking_technicians t
     join platform_private.technician_schedules h on h.tenant_id=$1 and h.technician_id=t.id and h.archived_at is null
     where t.is_active and ($6 is null or t.id=any($6))
   ), eligible as (
     select r.pos,t.id
     from requested_services r cross join roster t
     cross join lateral (select $2+make_interval(mins=>r.duration) ends) clock
     where r.valid and r.duration between 1 and 1439
       and r.gender in ('','female','male')
       and (r.requested is null or r.requested=t.id)
       and (t.allowed_service_ids is null or t.allowed_service_ids @> r.ids)
       and (not r.requires_female or r.gender='male' or (r.gender='female' and t.gender='female'))
       and platform_private.technician_shift_contains($2,clock.ends,t.work_start_time,t.work_end_time)
       and not exists (
        select 1 from platform_private.technician_vacations v
        where v.tenant_id=$1 and v.technician_id=t.id and v.archived_at is null
         and v.start_date::timestamp<clock.ends and (v.end_date+1)::timestamp>$2
       )
       and not exists (
         select 1 from %1$I.booking_participant_reservations b
         where b.technician_id=t.id and b.is_active and b.booking_id is distinct from $4
          and tsrange(b.start_at,b.end_at,'[)') && tsrange($2-make_interval(mins=>$5),clock.ends+make_interval(mins=>$5),'[)')
       )
       and not exists (
         select 1 from %1$I.bookings b
         where b.technician_id=t.id and b.party_size=1 and b.status in ('pending','confirmed') and b.id is distinct from $4
          and tsrange(b.start_at,b.end_at,'[)') && tsrange($2-make_interval(mins=>$5),clock.ends+make_interval(mins=>$5+
            case when jsonb_array_length($3)=1 and r.requested=t.id then coalesce($8,(
              select duration_minutes from %1$I.booking_services
              where id='00000000-0000-4000-8000-000000000010'::uuid),0) else 0 end),'[)')
       )
   ), choices as (
     select g.pos,coalesce(jsonb_agg(e.id order by e.id) filter(where e.id is not null),'[]'::jsonb) tech
     from group_rows g left join eligible e on e.pos=g.pos group by g.pos
   )
   select platform_private.booking_roster_match((select jsonb_agg(tech order by pos) from choices))
   from settings cfg
   where exists (select 1 from roster t where (not cfg.require_primary_technician or t.id=cfg.primary_technician_id)
                 and platform_private.booking_roster_start_on_grid($2,t.work_start_time,t.work_end_time,cfg.slot_interval_minutes))
     and (not cfg.require_primary_technician or exists(select 1 from group_rows where requested=cfg.primary_technician_id))
     and not exists (
       select 1 from %1$I.bookings b
       cross join lateral (
         select (select max(duration) from requested_services)+coalesce($8,(
           select duration_minutes from %1$I.booking_services
           where id='00000000-0000-4000-8000-000000000010'::uuid),0) total_minutes
       ) total
       where b.request_id like 'PHONE-%%' and b.status in ('pending','confirmed') and b.id is distinct from $4
         and b.start_at<$2+make_interval(mins=>total.total_minutes+$5)
         and b.end_at>$2-make_interval(mins=>$5)
     )
 $sql$,s) into result using p_tenant_id,p_start,p_participants,p_excluded_booking,p_member_buffer_minutes,p_locked_technicians,p_snapshot_durations,p_store_minutes;
 return result;
end
$fn$;

revoke all on function platform_private.booking_roster_candidate_plan(uuid,timestamp,jsonb,uuid,integer,uuid[],boolean,integer)
 from public,anon,authenticated,service_role;

-- Add clipboard fields to the existing technician-only day projection.
-- Never expose the contact phone or participants assigned to another technician.
-- "Day" is Taiwan civil time, the storage convention for assignment timestamps.
create or replace function platform_private.technician_booking_day(s text, tech_id uuid, paired_at timestamptz, day date)
returns jsonb language plpgsql stable security invoker set search_path='' as $fn$
declare result jsonb;
begin
 execute format($day$
  with candidates as materialized (
   select b.id,b.status,b.booking_date,b.request_id,b.member_id,b.service_recipient_member_id,
    b.admin_note,b.contact_surname,b.contact_salutation,b.party_size
   from %1$I.bookings b
   where b.status in ('confirmed','cancelled')
    -- A participant can start the next day and end across one more midnight.
    and b.booking_date between $4::date-2 and $4::date
    and ($3::timestamptz is null or ((b.end_at at time zone 'Asia/Taipei') >= $3
      and (b.status<>'cancelled' or coalesce(b.cancelled_at,b.end_at at time zone 'Asia/Taipei') >= $3)))
    and (exists(select 1 from %1$I.booking_participant_reservations r where r.booking_id=b.id and r.technician_id=$2)
      or exists(select 1 from %1$I.booking_participants p where p.booking_id=b.id and p.technician_id=$2)
      or (b.party_size=1 and b.technician_id=$2))
  ), scoped as (
   select b.id,b.status,b.party_size,own.first_start,own.assignments,
    left(coalesce(platform_private.frontdesk_conflict_identity(%1$L,b.id,b.booking_date,
      b.request_id,b.member_id,b.service_recipient_member_id,b.admin_note),
      nullif(btrim(b.contact_surname),'')||case b.contact_salutation when 'mr' then '先生' when 'ms' then '小姐' else '' end,'會員'),80) as booking_name
   from candidates b
   cross join lateral (
    select min(a.start_at) as first_start,jsonb_agg(jsonb_build_object(
     'startAt',a.start_at,'endAt',a.end_at,
     'position',coalesce(p.position,case when b.party_size=1 then 1 end),
     'gender',p.gender,'technicianName',left(k.name,80),'items',
     coalesce((select jsonb_agg(left(x.service_title,100) order by x.created_at,x.id)
       from %1$I.booking_participant_items x where x.participant_id=a.participant_id
       and x.service_id<>'00000000-0000-4000-8000-000000000010'::uuid),
      (select jsonb_agg(left(x.service_title,100) order by x.created_at,x.id)
       from %1$I.booking_items x where x.booking_id=b.id and b.party_size=1
       and x.service_id<>'00000000-0000-4000-8000-000000000010'::uuid),'[]'::jsonb))
     order by a.start_at,a.end_at,a.participant_id) as assignments
    from platform_private.technician_booking_assignments($1,b.id,b.status) a
    left join %1$I.booking_participants p on p.id=a.participant_id and p.booking_id=b.id
    left join %1$I.booking_technicians k on k.id=a.technician_id
    where a.technician_id=$2 and a.start_at<($4::date+1)::timestamp and a.end_at>$4::timestamp
   ) own
   where own.first_start is not null
  )
  select jsonb_build_object('date',$4::date,'complete',true,
   'bookings',coalesce(jsonb_agg(jsonb_build_object(
    'status',status,'bookingName',booking_name,'partySize',party_size,'assignments',assignments)
    order by first_start,id),'[]'::jsonb))
  from scoped
 $day$,s) into result using s,tech_id,paired_at,day;
 return result;
end $fn$;
revoke all on function platform_private.technician_booking_day(text,uuid,timestamptz,date)
 from public,anon,authenticated,service_role;

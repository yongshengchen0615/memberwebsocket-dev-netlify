-- Read a complete day in one statement, scoped to the already checked pairing.
-- "Day" is Taiwan civil time, the storage convention for assignment timestamps.
create function platform_private.technician_booking_day(s text, tech_id uuid, paired_at timestamptz, day date)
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
   select b.id,b.status,own.first_start,own.assignments,
    left(coalesce(platform_private.frontdesk_conflict_identity(%1$L,b.id,b.booking_date,
      b.request_id,b.member_id,b.service_recipient_member_id,b.admin_note),
      nullif(btrim(b.contact_surname),'')||case b.contact_salutation when 'mr' then '先生' when 'ms' then '小姐' else '' end,'會員'),80) as booking_name
   from candidates b
   cross join lateral (
    select min(a.start_at) as first_start,jsonb_agg(jsonb_build_object(
     'startAt',a.start_at,'endAt',a.end_at,'items',
     coalesce((select jsonb_agg(left(x.service_title,100) order by x.created_at,x.id)
       from %1$I.booking_participant_items x where x.participant_id=a.participant_id
       and x.service_id<>'00000000-0000-4000-8000-000000000010'::uuid),
      (select jsonb_agg(left(x.service_title,100) order by x.created_at,x.id)
       from %1$I.booking_items x where x.booking_id=b.id and b.party_size=1
       and x.service_id<>'00000000-0000-4000-8000-000000000010'::uuid),'[]'::jsonb))
     order by a.start_at,a.end_at,a.participant_id) as assignments
    from platform_private.technician_booking_assignments($1,b.id,b.status) a
    where a.technician_id=$2 and a.start_at<($4::date+1)::timestamp and a.end_at>$4::timestamp
   ) own
   where own.first_start is not null
  )
  select jsonb_build_object('date',$4::date,'complete',true,
   'bookings',coalesce(jsonb_agg(jsonb_build_object(
    'status',status,'bookingName',booking_name,'assignments',assignments)
    order by first_start,id),'[]'::jsonb))
  from scoped
 $day$,s) into result using s,tech_id,paired_at,day;
 return result;
end $fn$;
revoke all on function platform_private.technician_booking_day(text,uuid,timestamptz,date)
 from public,anon,authenticated,service_role;

-- The new read must follow the same tenant, LINE proof, revocation, pairing
-- and active roster locks as the existing workspace. Do not clone their rules.
do $workspace$
declare
 d text;
 a constant text:=$old$not in ('booking.list','booking.preview','booking.complete','booking.no_show')$old$;
 b constant text:=$old$ if p_action='booking.list' then$old$;
 begin_day constant text:=$new$ if p_action='booking.day' then
  if (p_body-'date')<>'{}'::jsonb or jsonb_typeof(p_body->'date') is distinct from 'string'
   or coalesce(p_body->>'date','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
  then raise exception 'PLATFORM_INVALID_INPUT';end if;
  begin
   if (p_body->>'date')::date < date '1900-01-01' then raise exception 'PLATFORM_INVALID_INPUT';end if;
  exception when datetime_field_overflow or invalid_datetime_format then raise exception 'PLATFORM_INVALID_INPUT';
  end;
  return platform_private.technician_booking_day(s,app.technician_id,app.booking_access_started_at,(p_body->>'date')::date);
 end if;

 if p_action='booking.list' then$new$;
begin
 select pg_get_functiondef('public.platform_technician_booking_workspace(uuid,text,text,timestamptz,text,jsonb)'::regprocedure) into strict d;
 if length(d)-length(replace(d,a,''))<>length(a) or length(d)-length(replace(d,b,''))<>length(b)
 then raise exception 'TECHNICIAN_BOOKING_DAY_CONTRACT_CHANGED';end if;
 execute replace(replace(d,a,$new$not in ('booking.list','booking.preview','booking.complete','booking.no_show','booking.day')$new$),b,begin_day);
end $workspace$;

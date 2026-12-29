-- Project only the dates with a confirmed assignment for the verified pairing.
-- Assignment timestamps use Taiwan civil time, as in technician_booking_day.
create function platform_private.technician_booking_month(s text, tech_id uuid, paired_at timestamptz, month_start date)
returns jsonb language plpgsql stable security invoker set search_path='' as $fn$
declare result jsonb;
declare month_end date:=(month_start + interval '1 month')::date;
begin
 execute format($month$
  with candidates as materialized (
   select b.id
   from %1$I.bookings b
   where b.status='confirmed'
    and b.booking_date >= $4::date-2 and b.booking_date < $5::date
    and ($3::timestamptz is null or (b.end_at at time zone 'Asia/Taipei') >= $3)
    and (exists(select 1 from %1$I.booking_participant_reservations r where r.booking_id=b.id and r.technician_id=$2)
      or exists(select 1 from %1$I.booking_participants p where p.booking_id=b.id and p.technician_id=$2)
      or (b.party_size=1 and b.technician_id=$2))
  ), days as (
   select distinct day.at::date as date
   from candidates b
   cross join lateral platform_private.technician_booking_assignments($1,b.id,'confirmed') a
   cross join lateral generate_series(
    greatest($4::timestamp,date_trunc('day',a.start_at)),
    least(($5::date-1)::timestamp,date_trunc('day',a.end_at)),
    interval '1 day'
   ) day(at)
   where a.technician_id=$2 and a.start_at < day.at+interval '1 day' and a.end_at > day.at
  )
  select jsonb_build_object('month',$4::date,'dates',coalesce(jsonb_agg(date order by date),'[]'::jsonb))
  from days
 $month$,s) into result using s,tech_id,paired_at,month_start,month_end;
 return result;
end $fn$;
revoke all on function platform_private.technician_booking_month(text,uuid,timestamptz,date)
 from public,anon,authenticated,service_role;

do $workspace$
declare
 d text;
 a constant text:=$old$not in ('booking.list','booking.preview','booking.complete','booking.no_show','booking.day')$old$;
 b constant text:=$old$ if p_action='booking.day' then$old$;
 begin_month constant text:=$new$ if p_action='booking.month' then
  if (p_body-'month')<>'{}'::jsonb or jsonb_typeof(p_body->'month') is distinct from 'string'
   or coalesce(p_body->>'month','') !~ '^[0-9]{4}-(0[1-9]|1[0-2])-01$'
   or (p_body->>'month') < '1900-01-01'
  then raise exception 'PLATFORM_INVALID_INPUT';end if;
  return platform_private.technician_booking_month(s,app.technician_id,app.booking_access_started_at,(p_body->>'month')::date);
 end if;

 if p_action='booking.day' then$new$;
begin
 select pg_get_functiondef('public.platform_technician_booking_workspace(uuid,text,text,timestamptz,text,jsonb)'::regprocedure) into strict d;
 if length(d)-length(replace(d,a,''))<>length(a) or length(d)-length(replace(d,b,''))<>length(b)
 then raise exception 'TECHNICIAN_BOOKING_MONTH_CONTRACT_CHANGED';end if;
 execute replace(replace(d,a,$new$not in ('booking.list','booking.preview','booking.complete','booking.no_show','booking.day','booking.month')$new$),b,begin_month);
end $workspace$;

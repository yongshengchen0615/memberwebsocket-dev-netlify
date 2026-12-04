-- One transaction for the selections of one authorized technician.
-- Existing vacation.add owns the identity, pairing, permission and booking
-- locks. The same transaction holds those locks until every range succeeds.
create function public.platform_technician_vacations_add_batch(
 p_tenant_id uuid,p_actor text,p_channel_id text,p_issued_at timestamptz,p_body jsonb
) returns jsonb language plpgsql security invoker set search_path='' as $fn$
declare
 item jsonb; iso text; dates date[]:='{}'; day_value date; today date;
 first_date date; last_date date; reason text; result jsonb;
begin
 if jsonb_typeof(p_body->'dates') is distinct from 'array'
  or jsonb_typeof(p_body->'reason') not in ('string','null') then
  raise exception 'PLATFORM_INVALID_INPUT';
 end if;
 if jsonb_array_length(p_body->'dates') not between 1 and 62 then raise exception 'PLATFORM_INVALID_INPUT';end if;
 today:=(clock_timestamp() at time zone 'Asia/Taipei')::date;
 reason:=btrim(coalesce(p_body->>'reason',''));
 if char_length(reason)>120 or reason ~ '[[:cntrl:]]' then raise exception 'PLATFORM_INVALID_INPUT';end if;
 for item in select value from jsonb_array_elements(p_body->'dates') loop
  iso:=item#>>'{}';
  if jsonb_typeof(item) is distinct from 'string' or coalesce(iso,'') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
   raise exception 'PLATFORM_INVALID_INPUT';
  end if;
  begin day_value:=iso::date;
  exception when datetime_field_overflow or invalid_datetime_format then raise exception 'PLATFORM_INVALID_INPUT';end;
  if day_value<today or day_value>today+730 or day_value=any(dates) then raise exception 'PLATFORM_INVALID_INPUT';end if;
  dates:=array_append(dates,day_value);
 end loop;
 for day_value in select d from unnest(dates) d order by d loop
  if first_date is null then
   first_date:=day_value;last_date:=day_value;
  elsif day_value=last_date+1 then
   last_date:=day_value;
  else
   perform public.platform_technician_request(p_tenant_id,p_actor,p_channel_id,p_issued_at,'vacation.add',
     jsonb_build_object('startDate',to_char(first_date,'YYYY-MM-DD'),'endDate',to_char(last_date,'YYYY-MM-DD'),'reason',reason));
   first_date:=day_value;last_date:=day_value;
  end if;
 end loop;
 result:=public.platform_technician_request(p_tenant_id,p_actor,p_channel_id,p_issued_at,'vacation.add',
    jsonb_build_object('startDate',to_char(first_date,'YYYY-MM-DD'),'endDate',to_char(last_date,'YYYY-MM-DD'),'reason',reason));
 return result;
end $fn$;
revoke all on function public.platform_technician_vacations_add_batch(uuid,text,text,timestamptz,jsonb) from public,anon,authenticated;
grant execute on function public.platform_technician_vacations_add_batch(uuid,text,text,timestamptz,jsonb) to service_role;
notify pgrst,'reload schema';

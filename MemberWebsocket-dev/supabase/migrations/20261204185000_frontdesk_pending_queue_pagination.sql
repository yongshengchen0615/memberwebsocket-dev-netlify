-- Keep authorization, rejection settings, and single-booking history in the
-- existing service-role RPC. Change only the already authorized bookings read.
do $migration$
declare
 definition text;
 old_query constant text := $old$
  execute format('select coalesce(jsonb_agg(platform_private.frontdesk_booking_json($1,x.id) order by x.start_at),''[]'') from (select id,start_at from %I.bookings where ($2::uuid is null and status=''pending'') or id=$2 order by start_at,id limit 50) x',t.runtime_schema) into v using t.runtime_schema,bid;
  return jsonb_build_object('bookings',v,'rejectionSettings',coalesce(t.module_line#>'{booking,frontdesk,rejectionSettings}',platform_private.frontdesk_rejection_defaults()));
$old$;
 new_query constant text := $new$
  if p_body ? 'cursor' and (bid is not null or jsonb_typeof(p_body->'cursor') is distinct from 'object'
     or nullif(p_body#>>'{cursor,id}','') is null or nullif(p_body#>>'{cursor,startAt}','') is null
     or (p_body#>>'{cursor,startAt}') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,6})?$') then
    raise exception 'PLATFORM_INVALID_INPUT';
  end if;
  if bid is not null then
    execute format('select platform_private.frontdesk_booking_json($1,id) from %I.bookings where id=$2',t.runtime_schema)
      into v using t.runtime_schema,bid;
    v:=jsonb_build_object('bookings',case when v is null then '[]'::jsonb else jsonb_build_array(v) end,'nextCursor',null);
  else
    execute format($page$
      with candidates as materialized (
        select id,start_at from %I.bookings where status='pending'
          and ($2::timestamp is null or (start_at,id)>($2::timestamp,$3::uuid))
        order by start_at,id limit 51
      ), page as (
        select id,start_at from candidates order by start_at,id limit 50
      )
      select jsonb_build_object(
        'bookings',(select coalesce(jsonb_agg(platform_private.frontdesk_booking_json($1,id) order by start_at,id),'[]') from page),
        'nextCursor',case when (select count(*) from candidates)>50 then
          (select jsonb_build_object('id',id,'startAt',start_at) from page order by start_at desc,id desc limit 1) end
      )
    $page$,t.runtime_schema) into v
      using t.runtime_schema, (p_body#>>'{cursor,startAt}')::timestamp,(p_body#>>'{cursor,id}')::uuid;
  end if;
  return v||jsonb_build_object('rejectionSettings',coalesce(t.module_line#>'{booking,frontdesk,rejectionSettings}',platform_private.frontdesk_rejection_defaults()));
$new$;
begin
 select pg_get_functiondef('public.platform_frontdesk_request(uuid,text,text,timestamptz,text,jsonb)'::regprocedure) into strict definition;
 if strpos(definition,old_query)=0 then
   raise exception 'frontdesk bookings query changed before pending queue pagination';
 end if;
 execute replace(definition,old_query,new_query);
end $migration$;

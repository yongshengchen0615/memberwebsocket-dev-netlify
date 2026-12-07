-- Keep the three existing authorized workspace entry points and their grants.
-- Member edits use the same pending booking row; classify via its review audit.
-- 'pending' remains the combined queue for old clients and exact links.
create or replace function platform_private.frontdesk_technician_workspace(
 t platform_private.tenants,p_action text,p_body jsonb,p_rejection_settings jsonb
) returns jsonb language plpgsql stable security invoker set search_path='' as $fn$
declare s text:=t.runtime_schema; selected uuid; booking_status text; page_at timestamp; page_id uuid; out_json jsonb;
 pattern constant text:='^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$';
begin
 if s is null or s is distinct from ('business_'||replace(t.id::text,'-',''))
   or jsonb_typeof(p_body) is distinct from 'object'
   or p_action is null or p_action not in ('booking.technicians','booking.technician.list')
 then raise exception 'PLATFORM_INVALID_INPUT';end if;
 if p_action='booking.technicians' then
  if p_body<>'{}'::jsonb then raise exception 'PLATFORM_INVALID_INPUT';end if;
  execute format($tabs$
   with active as materialized (
    select id,technician_id,party_size,status,
     case when status='pending' then platform_private.frontdesk_review_kind($3,id,status) end review_kind
    from %1$I.bookings where status='pending'
       or (status='confirmed' and start_at>timezone('Asia/Taipei',statement_timestamp()))
   ), assignments as materialized (
    select distinct b.id,b.status,b.review_kind,
     coalesce(p.technician_id,case when b.party_size=1 then b.technician_id end) tech
    from active b left join %1$I.booking_participants p on p.booking_id=b.id
   ), counts as (
    select a.tech,count(*) filter(where a.status='pending' and a.review_kind='new') new_count,
     count(*) filter(where a.status='pending' and a.review_kind='modification') modification_count,
     count(*) filter(where a.status='confirmed') confirmed_count
    from assignments a group by a.tech
   ), roster as (
    select k.id,k.name,k.sort_order,coalesce(c.new_count,0) new_count,
     coalesce(c.modification_count,0) modification_count,coalesce(c.confirmed_count,0) confirmed_count
    from %1$I.booking_technicians k left join counts c on c.tech=k.id
    where k.is_active or c.tech is not null
    union all
    select null,'未分配技師／現場安排',null,coalesce(c.new_count,0),
     coalesce(c.modification_count,0),coalesce(c.confirmed_count,0)
    from (select 1) fallback left join counts c on c.tech is null
   )
   select jsonb_build_object('business',$1::text,'storeName',$2::text,'technicians',jsonb_agg(
    jsonb_build_object('technicianId',id,'name',name,'sortOrder',sort_order,
     'pendingCount',new_count+modification_count,'newCount',new_count,
     'confirmedCount',confirmed_count,'modificationCount',modification_count)
    order by (id is null),sort_order,name,id))
   from roster
  $tabs$,s) into out_json using t.slug,t.name,s;
  return out_json;
 end if;
 if (p_body-array['technicianId','status','cursor','bookingId'])<>'{}'::jsonb
  or not (p_body ? 'technicianId')
  or (p_body->>'technicianId' is not null and p_body->>'technicianId' !~ pattern)
  or coalesce(p_body->>'status','') not in ('pending','confirmed','new','modification')
  or (p_body ? 'bookingId' and (p_body ? 'cursor' or coalesce(p_body->>'bookingId','') !~ pattern))
  or (p_body ? 'cursor' and (jsonb_typeof(p_body->'cursor') is distinct from 'object'
    or ((p_body->'cursor')-array['id','startAt'])<>'{}'::jsonb
    or coalesce(p_body#>>'{cursor,id}','') !~ pattern
    or coalesce(p_body#>>'{cursor,startAt}','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,6})?$'))
 then raise exception 'PLATFORM_INVALID_INPUT';end if;
 selected:=(p_body->>'technicianId')::uuid;
 booking_status:=p_body->>'status';
 page_at:=(p_body#>>'{cursor,startAt}')::timestamp;
 page_id:=(p_body#>>'{cursor,id}')::uuid;
 execute format($page$
  with candidates as materialized (
   select b.id,b.start_at from %1$I.bookings b where b.status=case when $2='confirmed' then 'confirmed' else 'pending' end
     and case when $2 in ('new','modification')
       then platform_private.frontdesk_review_kind($1,b.id,b.status)=$2 else true end
     and ($2<>'confirmed' or b.start_at>timezone('Asia/Taipei',statement_timestamp()))
     and ($3::timestamp is null or (b.start_at,b.id)>($3,$4::uuid))
     and ($6::uuid is null or b.id=$6)
     and exists(
      select 1 from (select b.id) owner left join %1$I.booking_participants p on p.booking_id=owner.id
      where coalesce(p.technician_id,case when b.party_size=1 then b.technician_id end) is not distinct from $5::uuid
     )
   order by b.start_at,b.id limit 51
  ), agenda_page as (select id,start_at from candidates order by start_at,id limit 50)
  select jsonb_build_object('bookings',coalesce((select jsonb_agg(platform_private.frontdesk_booking_json($1,id)
   order by start_at,id) from agenda_page),'[]'::jsonb),
   'nextCursor',case when (select count(*) from candidates)>50 then
    (select jsonb_build_object('id',id,'startAt',start_at) from agenda_page order by start_at desc,id desc limit 1) end)
 $page$,s) into out_json using s,booking_status,page_at,page_id,selected,(p_body->>'bookingId')::uuid;
 return out_json||case when p_rejection_settings is not null and booking_status<>'confirmed'
   then jsonb_build_object('rejectionSettings',p_rejection_settings,
    'conflictCadence',t.module_line#>'{booking,frontdesk,conflictCadence}') else '{}'::jsonb end;
exception when invalid_text_representation or invalid_datetime_format or datetime_field_overflow then
 raise exception 'PLATFORM_INVALID_INPUT';
end $fn$;

notify pgrst,'reload schema';

-- Technician-first frontdesk navigation. Queries run only after the same live
-- store review guard used by each of the local/shared/source booking portals.
create function platform_private.frontdesk_technician_workspace(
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
    select id,technician_id,party_size,status from %1$I.bookings where status in ('pending','confirmed')
   ), assignments as materialized (
    select distinct b.id,b.status,
     coalesce(r.technician_id,p.technician_id,case when b.party_size=1 then b.technician_id end) tech
    from active b left join %1$I.booking_participants p on p.booking_id=b.id
    left join %1$I.booking_participant_reservations r on r.booking_id=b.id and r.participant_id=p.id and r.is_active
   ), counts as (select a.tech,count(*) filter(where a.status='pending') n from assignments a group by a.tech)
   select jsonb_build_object('business',$1::text,'storeName',$2::text,'technicians',coalesce((
    select jsonb_agg(jsonb_build_object('technicianId',k.id,'name',k.name,'pendingCount',coalesce(c.n,0))
     order by k.sort_order,k.name,k.id) from %1$I.booking_technicians k left join counts c on c.tech=k.id
    where k.is_active or c.tech is not null
   ),'[]'::jsonb)||jsonb_build_array(jsonb_build_object('technicianId',null,'name','未分配技師／現場安排',
     'pendingCount',coalesce((select n from counts where tech is null),0))))
  $tabs$,s) into out_json using t.slug,t.name;
  return out_json;
 end if;
 if (p_body-array['technicianId','status','cursor','bookingId'])<>'{}'::jsonb
  or not (p_body ? 'technicianId')
  or (p_body->>'technicianId' is not null and p_body->>'technicianId' !~ pattern)
  or coalesce(p_body->>'status','') not in ('pending','confirmed')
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
   select b.id,b.start_at from %1$I.bookings b where b.status=$2
     and ($2<>'confirmed' or b.start_at>timezone('Asia/Taipei',statement_timestamp()))
     and ($3::timestamp is null or (b.start_at,b.id)>($3,$4::uuid))
     and ($6::uuid is null or b.id=$6)
     and exists(
      select 1 from (select b.id) owner left join %1$I.booking_participants p on p.booking_id=owner.id
      left join %1$I.booking_participant_reservations r on r.booking_id=owner.id and r.participant_id=p.id and r.is_active
      where coalesce(r.technician_id,p.technician_id,case when b.party_size=1 then b.technician_id end) is not distinct from $5::uuid
     )
   order by b.start_at,b.id limit 51
  ), agenda_page as (select id,start_at from candidates order by start_at,id limit 50)
  select jsonb_build_object('bookings',coalesce((select jsonb_agg(platform_private.frontdesk_booking_json($1,id)
   order by start_at,id) from agenda_page),'[]'::jsonb),
   'nextCursor',case when (select count(*) from candidates)>50 then
    (select jsonb_build_object('id',id,'startAt',start_at) from agenda_page order by start_at desc,id desc limit 1) end)
 $page$,s) into out_json using s,booking_status,page_at,page_id,selected,(p_body->>'bookingId')::uuid;
 return out_json||case when p_rejection_settings is not null and booking_status='pending'
   then jsonb_build_object('rejectionSettings',p_rejection_settings) else '{}'::jsonb end;
exception when invalid_text_representation or invalid_datetime_format or datetime_field_overflow then
 raise exception 'PLATFORM_INVALID_INPUT';
end $fn$;
revoke all on function platform_private.frontdesk_technician_workspace(platform_private.tenants,text,jsonb,jsonb)
 from public,anon,authenticated,service_role;

create function public.platform_frontdesk_technician_workspace(
 p_tenant_id uuid,p_actor text,p_channel_id text,p_issued_at timestamptz,p_action text,p_body jsonb
) returns jsonb language plpgsql security definer set search_path='' as $fn$
declare t platform_private.tenants;
begin
 perform public.platform_frontdesk_request(p_tenant_id,p_actor,p_channel_id,p_issued_at,'sync.status','{}');
 select * into strict t from platform_private.tenants where id=p_tenant_id;
 return platform_private.frontdesk_technician_workspace(t,p_action,p_body,
  coalesce(t.module_line#>'{booking,frontdesk,rejectionSettings}',platform_private.frontdesk_rejection_defaults()));
end $fn$;
revoke all on function public.platform_frontdesk_technician_workspace(uuid,text,text,timestamptz,text,jsonb) from public,anon,authenticated;
grant execute on function public.platform_frontdesk_technician_workspace(uuid,text,text,timestamptz,text,jsonb) to service_role;

do $change$
declare src text;
 shared_entry constant text:=$entry$
 if p_action in ('booking.technicians','booking.technician.list') then
  select id into v_id from platform_private.tenants where slug=p_slug;
  v_tenant:=platform_private.require_shared_frontdesk_store(p_actor,p_channel_id,'https://access.line.me',p_issued_at,v_id,'read');
  v_staff:=platform_private.require_shared_frontdesk_staff(p_actor,p_channel_id,'https://access.line.me',p_issued_at);
  select * into strict v_grant from platform_private.shared_frontdesk_grants where tenant_id=v_id and staff_id=v_staff.id;
  select * into strict v_store from platform_private.shared_frontdesk_stores where tenant_id=v_id;
  return platform_private.frontdesk_technician_workspace(v_tenant,p_action,p_body,
   case when v_grant.can_review and v_store.allow_reject then platform_private.shared_frontdesk_effective_rejection(v_tenant) end);
 end if;
$entry$;
 source_entry constant text:=$entry$
 if p_action in ('booking.technicians','booking.technician.list') then
  select id into v_id from platform_private.tenants where slug=p_slug;
  v_tenant:=platform_private.require_source_frontdesk_store(p_source,p_actor,p_channel_id,p_issued_at,v_id,'read');
  return platform_private.frontdesk_technician_workspace(v_tenant,p_action,p_body,
   coalesce(v_tenant.module_line#>'{booking,frontdesk,rejectionSettings}',platform_private.frontdesk_rejection_defaults()));
 end if;
$entry$;
begin
 select pg_get_functiondef('public.platform_shared_frontdesk_request(text,text,timestamptz,text,text,jsonb)'::regprocedure) into strict src;
 if position(E'\nbegin\n' in src)=0 then raise exception 'FRONTDESK_TECHNICIAN_SHARED_ENTRY_DRIFT';end if;
 execute replace(src,E'\nbegin\n',E'\nbegin\n'||shared_entry);
 select pg_get_functiondef('public.platform_merchant_source_frontdesk_request(uuid,text,text,timestamptz,text,text,jsonb)'::regprocedure) into strict src;
 if position(E'\nbegin\n' in src)=0 then raise exception 'FRONTDESK_TECHNICIAN_SOURCE_ENTRY_DRIFT';end if;
 execute replace(src,E'\nbegin\n',E'\nbegin\n'||source_entry);
end $change$;
notify pgrst,'reload schema';

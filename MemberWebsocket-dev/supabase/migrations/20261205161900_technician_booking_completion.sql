-- Preserve existing valid links without rewriting history. From this release
-- onward a new pairing must not gain the previous person's past appointments.
alter table platform_private.technician_applications add column booking_access_started_at timestamptz;
create function platform_private.stamp_technician_booking_pairing()
returns trigger language plpgsql set search_path='' as $pair$
begin
 if tg_op='INSERT' then
  new.booking_access_started_at:=case when new.technician_id is not null then clock_timestamp() end;
 elsif new.technician_id is distinct from old.technician_id then
  new.booking_access_started_at:=case when new.technician_id is not null then clock_timestamp() end;
 end if;
 return new;
end $pair$;
create trigger stamp_technician_booking_pairing before insert or update of technician_id
 on platform_private.technician_applications for each row execute function platform_private.stamp_technician_booking_pairing();
revoke all on function platform_private.stamp_technician_booking_pairing() from public,anon,authenticated,service_role;

-- Dedicated technician action surface. Never accept a requested technician,
-- schema, member id, change to services, or notification destination.
create function platform_private.technician_booking_assignments(s text,bid uuid,booking_status text)
returns table(technician_id uuid,participant_id uuid,start_at timestamp,end_at timestamp)
language plpgsql stable security invoker set search_path='' as $fn$
begin
 return query execute format($sql$
  select coalesce(r.technician_id,p.technician_id),p.id,coalesce(r.start_at,b.start_at),coalesce(r.end_at,b.end_at)
  from %1$I.bookings b join %1$I.booking_participants p on p.booking_id=b.id
  left join %1$I.booking_participant_reservations r on r.booking_id=b.id and r.participant_id=p.id
  where b.id=$1 and (r.participant_id is null or r.is_active or $2='cancelled')
    and coalesce(r.technician_id,p.technician_id) is not null
  union all
  select b.technician_id,null::uuid,b.start_at,b.end_at from %1$I.bookings b
   where b.id=$1 and b.party_size=1 and b.technician_id is not null
   and not exists(select 1 from %1$I.booking_participants p where p.booking_id=b.id)
   and not exists(select 1 from %1$I.booking_participant_reservations r where r.booking_id=b.id)
 $sql$,s) using bid,booking_status;
end $fn$;
revoke all on function platform_private.technician_booking_assignments(text,uuid,text) from public,anon,authenticated,service_role;

create function public.platform_technician_booking_workspace(
 p_tenant_id uuid,p_actor text,p_channel_id text,p_issued_at timestamptz,p_action text,p_body jsonb
) returns jsonb language plpgsql security definer set search_path='' as $fn$
declare
 t platform_private.tenants; route platform_private.technician_routes; app platform_private.technician_applications;
 s text; active boolean; primary_id uuid; bid uuid; b record; page_at timestamp; page_id uuid; status_filter text;
 expected timestamptz; result jsonb; has_receipt boolean; assigned boolean;
 uuid_pattern constant text:='^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$';
begin
 if p_action is null or p_action not in ('booking.list','booking.preview','booking.complete')
  or jsonb_typeof(p_body) is distinct from 'object' or coalesce(p_actor,'') !~ '^U[0-9a-f]{32}$'
 then raise exception 'PLATFORM_INVALID_INPUT';end if;
 t:=platform_private.technician_tenant(p_tenant_id);
 s:=t.runtime_schema;
 if s is distinct from ('business_'||replace(t.id::text,'-','')) then raise exception 'TECHNICIAN_UNAVAILABLE';end if;
 select * into route from platform_private.technician_routes where tenant_id=t.id for share;
 if route.config->'enabled' is distinct from 'true'::jsonb
  or route.messaging_channel_id is distinct from route.config->>'messagingChannelId'
 then raise exception 'TECHNICIAN_UNAVAILABLE';end if;
 if p_channel_id is null or p_channel_id is distinct from route.config->>'loginChannelId'
  or p_issued_at is null or not isfinite(p_issued_at) or p_issued_at>clock_timestamp()+interval '60 seconds'
  or p_issued_at<=greatest(t.access_revoked_before,(route.config->>'accessRevokedBefore')::timestamptz)
 then raise exception 'TECHNICIAN_REAUTH_REQUIRED';end if;
 select * into app from platform_private.technician_applications
 where tenant_id=t.id and login_channel_id=p_channel_id and line_user_id=p_actor for share;
 if app.access_revoked_before is not null and p_issued_at<=app.access_revoked_before then raise exception 'TECHNICIAN_REAUTH_REQUIRED';end if;
 if app.status is distinct from 'approved' or app.technician_id is null
  or app.proof_channel_id is distinct from route.messaging_channel_id
  or to_jsonb(app.proof_revision) is distinct from route.config->'identityRevision'
 then raise exception 'TECHNICIAN_LINK_REQUIRED';end if;
 execute format('select is_active from %I.booking_technicians where id=$1 for share',s) into active using app.technician_id;
 if active is distinct from true then raise exception 'TECHNICIAN_UNAVAILABLE';end if;

 if p_action='booking.list' then
  status_filter:=p_body->>'status';
  if (p_body-array['status','cursor'])<>'{}'::jsonb or coalesce(status_filter,'') not in ('confirmed','cancelled')
   or (p_body ? 'cursor' and (jsonb_typeof(p_body->'cursor') is distinct from 'object'
    or ((p_body->'cursor')-array['id','startAt'])<>'{}'::jsonb
    or coalesce(p_body#>>'{cursor,id}','') !~ uuid_pattern
    or coalesce(p_body#>>'{cursor,startAt}','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,6})?$'))
  then raise exception 'PLATFORM_INVALID_INPUT';end if;
  page_at:=(p_body#>>'{cursor,startAt}')::timestamp;page_id:=(p_body#>>'{cursor,id}')::uuid;
  execute format($page$
   with own as materialized (
    select b.id,b.start_at,b.end_at,b.updated_at,b.party_size,b.cancellation_requested_at,b.cancellation_reviewed_at,
     coalesce(nullif(btrim(b.contact_surname),'')||case b.contact_salutation when 'mr' then '先生' when 'ms' then '小姐' else '' end,'會員') booking_name
    from %1$I.bookings b
    where b.status=$2 and b.start_at is not null and b.end_at is not null
     and ($6::timestamptz is null or case when $2='cancelled'
       then coalesce(b.cancelled_at,b.end_at at time zone 'Asia/Taipei') else b.end_at at time zone 'Asia/Taipei' end >= $6)
     and ($3::timestamp is null or (b.start_at,b.id)<($3,$4::uuid))
     and (exists(select 1 from %1$I.booking_participant_reservations r where r.booking_id=b.id and r.technician_id=$5)
       or exists(select 1 from %1$I.booking_participants p where p.booking_id=b.id and p.technician_id=$5)
       or (b.party_size=1 and b.technician_id=$5))
     and exists(select 1 from platform_private.technician_booking_assignments($1,b.id,$2) a where a.technician_id=$5)
    order by b.start_at desc,b.id desc limit 31
   ), page as (select * from own order by start_at desc,id desc limit 30)
   select jsonb_build_object('bookings',coalesce((select jsonb_agg(jsonb_build_object(
    'id',b.id,'startAt',b.start_at,'endAt',b.end_at,'updatedAt',b.updated_at,'bookingName',left(b.booking_name,80),
    'canComplete',$2='confirmed' and (b.cancellation_requested_at is null or b.cancellation_reviewed_at is not null) and b.end_at<=timezone('Asia/Taipei',statement_timestamp())
      and exists(select 1 from %1$I.booking_settings cfg where cfg.id=1 and cfg.primary_technician_id=$5),
    'assignments',coalesce((select jsonb_agg(jsonb_build_object('startAt',a.start_at,'endAt',a.end_at,'items',
      coalesce((select jsonb_agg(left(x.service_title,100) order by x.created_at,x.id)
       from %1$I.booking_participant_items x where x.participant_id=a.participant_id
       and x.service_id<>'00000000-0000-4000-8000-000000000010'::uuid),
       (select jsonb_agg(left(x.service_title,100) order by x.created_at,x.id)
        from %1$I.booking_items x where x.booking_id=b.id and b.party_size=1
        and x.service_id<>'00000000-0000-4000-8000-000000000010'::uuid),'[]'::jsonb))
       order by a.start_at,a.participant_id)
     from platform_private.technician_booking_assignments($1,b.id,$2) a where a.technician_id=$5),'[]'::jsonb))
    order by b.start_at desc,b.id desc) from page b),'[]'::jsonb),
    'nextCursor',case when (select count(*) from own)>30 then
     (select jsonb_build_object('id',id,'startAt',start_at) from page order by start_at,id limit 1) end)
  $page$,s) into result using s,status_filter,page_at,page_id,app.technician_id,app.booking_access_started_at;
  return result;
 end if;

 if (p_body-array['bookingId','expectedUpdatedAt'])<>'{}'::jsonb
  or coalesce(p_body->>'bookingId','') !~ uuid_pattern
  or coalesce(p_body->>'expectedUpdatedAt','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,6})?(Z|[+-][0-9]{2}:[0-9]{2})$'
 then raise exception 'PLATFORM_INVALID_INPUT';end if;
 bid:=(p_body->>'bookingId')::uuid;expected:=(p_body->>'expectedUpdatedAt')::timestamptz;
 execute format('select id,status,end_at,updated_at,party_size,cancellation_requested_at,cancellation_reviewed_at from %I.bookings where id=$1%s',s,
  case when p_action='booking.complete' then ' for update' else ' for share' end) into b using bid;
 if b.id is null then raise exception 'TECHNICIAN_BOOKING_NOT_AVAILABLE';end if;
 execute format('select primary_technician_id from %I.booking_settings where id=1 for share',s) into primary_id;
 select exists(select 1 from platform_private.technician_booking_assignments(s,bid,b.status) x
  where x.technician_id=app.technician_id) into assigned;
 if primary_id is distinct from app.technician_id or not assigned
  or (app.booking_access_started_at is not null and (b.end_at at time zone 'Asia/Taipei')<app.booking_access_started_at)
 then raise exception 'TECHNICIAN_BOOKING_NOT_AVAILABLE';end if;
 if b.status<>'confirmed' or b.updated_at is distinct from expected then raise exception 'BOOKING_CONFLICT';end if;
 if b.cancellation_requested_at is not null and b.cancellation_reviewed_at is null then raise exception 'BOOKING_CANCELLATION_PENDING';end if;
 if b.end_at is null or b.end_at>timezone('Asia/Taipei',clock_timestamp()) then raise exception 'BOOKING_NOT_FINISHED_YET';end if;
 if p_action='booking.preview' then
  execute format($preview$
   with items as (
    select p.position,i.service_title,i.unit_duration_minutes,i.quantity,i.unit_price_amount
    from %1$I.booking_participants p join %1$I.booking_participant_items i on i.participant_id=p.id where p.booking_id=$1
     and i.service_id<>'00000000-0000-4000-8000-000000000010'::uuid
    union all
    select 1,i.service_title,i.unit_duration_minutes,i.quantity,i.unit_price_amount from %1$I.booking_items i
     where i.booking_id=$1 and $2=1 and i.service_id<>'00000000-0000-4000-8000-000000000010'::uuid
     and not exists(select 1 from %1$I.booking_participant_items pi join %1$I.booking_participants p on p.id=pi.participant_id where p.booking_id=$1)
   )
   select jsonb_build_object('bookingId',$1,'expectedUpdatedAt',$3::timestamptz,'people',$2,
    'itemCount',(select count(*) from items),
    'items',coalesce((select jsonb_agg(jsonb_build_object('position',position,'name',left(service_title,100),
     'minutes',unit_duration_minutes,'quantity',quantity,'price',unit_price_amount) order by position,service_title) from items),'[]'::jsonb),
    'totalAmount',coalesce((select sum(unit_price_amount::bigint*quantity) from items),0),
    'pendingBenefits',(select count(*) from %1$I.booking_benefit_selections x where x.booking_id=$1 and x.status='pending'))
  $preview$,s) into result using bid,b.party_size,expected;
  return result;
 end if;
 -- Canonical admin settlement paths; hold the booking version throughout,
 -- and keep the existing outbox trigger as the only member notification source.
 execute format('select exists(select 1 from %I.booking_receipts where booking_id=$1 and status=''awaiting_review'')',s)
  into has_receipt using bid;
 if has_receipt then
  execute format('select %I.admin_confirm_booking_receipt_request($1,$2,$3,'''')',s) into result using bid,expected,p_actor;
 else
  execute format('select %I.complete_booking_with_benefits_request($1,$2,$3,'''')',s) into result using bid,expected,p_actor;
 end if;
 insert into platform_private.audit_events(actor,tenant_id,action,detail)
 values(p_actor,t.id,'TECHNICIAN_BOOKING_COMPLETED',jsonb_build_object('bookingId',bid,'technicianId',app.technician_id));
 return jsonb_build_object('bookingId',bid,'completed',true);
exception when invalid_text_representation or invalid_datetime_format or datetime_field_overflow then
 raise exception 'PLATFORM_INVALID_INPUT';
end $fn$;
revoke all on function public.platform_technician_booking_workspace(uuid,text,text,timestamptz,text,jsonb) from public,anon,authenticated;
grant execute on function public.platform_technician_booking_workspace(uuid,text,text,timestamptz,text,jsonb) to service_role;
notify pgrst,'reload schema';

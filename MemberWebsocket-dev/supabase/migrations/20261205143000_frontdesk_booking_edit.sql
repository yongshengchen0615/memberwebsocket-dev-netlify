-- Merchant frontdesk reschedule-free edit: replace service/technician selection
-- in one transaction. No application, member, payment, or status change.
create function platform_private.frontdesk_edit_sources(s text,bid uuid)
returns jsonb language plpgsql stable security invoker set search_path='' as $f$
declare v jsonb;
begin
 execute format($q$
  select coalesce(jsonb_agg(jsonb_build_object('position',p.position,'technicianId',p.technician_id,
   'assigned',coalesce(r.technician_id,p.technician_id,case when b.party_size=1 then b.technician_id end),
   'gender',p.gender,'items',coalesce(i.items,'[]'::jsonb)) order by p.position),'[]'::jsonb)
  from %1$I.bookings b join %1$I.booking_participants p on p.booking_id=b.id
  left join %1$I.booking_participant_reservations r on r.participant_id=p.id and r.is_active
  left join lateral(select jsonb_agg(jsonb_build_object('serviceId',i.service_id,'quantity',i.quantity,
   'title',left(i.service_title,100),'unitDurationMinutes',i.unit_duration_minutes,'price',i.unit_price_amount)
   order by i.service_id) items from %1$I.booking_participant_items i where i.participant_id=p.id) i on true
  where b.id=$1
 $q$,s) into v using bid;
 return v;
end $f$;
revoke all on function platform_private.frontdesk_edit_sources(text,uuid) from public,anon,authenticated,service_role;

create function public.platform_frontdesk_booking_edit(
 p_tenant_id uuid,p_actor text,p_channel_id text,p_issued_at timestamptz,p_action text,p_body jsonb
) returns jsonb
language plpgsql security definer set search_path='' as $f$
declare t platform_private.tenants; s text; b record; cfg record; sv record; r platform_private.requests;
 bid uuid; rid uuid; participant_id uuid; expected timestamptz; cursor_at timestamp; cursor_id uuid;
 before_rows jsonb; edit_rows jsonb; after_rows jsonb; out_json jsonb; p jsonb; old_person jsonb;
 i jsonb; prior jsonb; normalized jsonb; wire_items jsonb; wire_before jsonb; wire_after jsonb;
 old_items jsonb; plan uuid[]; selected uuid; primary_tech uuid; first_service uuid;
 store_minutes integer; person_min integer; max_min integer:=0; total_min integer; pos integer;
 applied_at timestamptz; sig text; changed_items boolean:=false;
 pattern constant text:='^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
 audit_id bigint;
begin
 if p_action is null or p_action not in ('list','options','save')
    or jsonb_typeof(p_body) is distinct from 'object' then raise exception 'PLATFORM_INVALID_INPUT';end if;
 -- Reuse current shop/channel/staff review gate. It locks and revalidates
 -- both the tenant and the authenticated staff row, including revocation.
 perform public.platform_frontdesk_request(p_tenant_id,p_actor,p_channel_id,p_issued_at,'sync.status','{}');
 select * into strict t from platform_private.tenants where id=p_tenant_id;
 s:=t.runtime_schema;
 if s is distinct from ('business_'||replace(t.id::text,'-','')) then raise exception 'FRONTDESK_UNAVAILABLE';end if;
 if p_action='list' then
  if (p_body-array['cursor'])<>'{}' or (p_body ? 'cursor' and (
   jsonb_typeof(p_body->'cursor') is distinct from 'object' or
   coalesce(p_body#>>'{cursor,id}','') !~ pattern or
   coalesce(p_body#>>'{cursor,startAt}','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,6})?$'))
   then raise exception 'PLATFORM_INVALID_INPUT';end if;
  cursor_at:=(p_body#>>'{cursor,startAt}')::timestamp;
  cursor_id:=(p_body#>>'{cursor,id}')::uuid;
  execute format($list$
   with candidates as materialized (
    select id,start_at from %I.bookings
     where status='confirmed' and start_at>timezone('Asia/Taipei',clock_timestamp())
     and ($2::timestamp is null or (start_at,id)>($2,$3::uuid))
     order by start_at,id limit 51
   ), page as (select * from candidates order by start_at,id limit 50)
   select jsonb_build_object('bookings',coalesce((select jsonb_agg(platform_private.frontdesk_booking_json($1,id)
      order by start_at,id) from page),'[]'::jsonb),
     'nextCursor',case when (select count(*) from candidates)>50 then
      (select jsonb_build_object('id',id,'startAt',start_at) from page order by start_at desc,id desc limit 1) end)
  $list$,s) into out_json using s,cursor_at,cursor_id;
  return out_json;
 end if;
 if coalesce(p_body->>'bookingId','') !~ pattern then raise exception 'PLATFORM_INVALID_INPUT';end if;
 bid:=(p_body->>'bookingId')::uuid;
 if p_action='save' then
  if (p_body-array['bookingId','expectedUpdatedAt','requestId','participants'])<>'{}'
    or coalesce(p_body->>'requestId','') !~ pattern
    or jsonb_typeof(p_body->'participants') is distinct from 'array'
    or jsonb_array_length(p_body->'participants') not between 1 and 10
    then raise exception 'PLATFORM_INVALID_INPUT';end if;
  expected:=(p_body->>'expectedUpdatedAt')::timestamptz;
  if expected is null or not isfinite(expected) then raise exception 'PLATFORM_INVALID_INPUT';end if;
  rid:=(p_body->>'requestId')::uuid;
  sig:=encode(sha256(convert_to(jsonb_build_array(p_tenant_id,p_actor,p_channel_id,p_body)::text,'UTF8')),'hex');
  perform pg_advisory_xact_lock(hashtextextended(rid::text,0));
  select * into r from platform_private.requests where request_id=rid;
  if found then
   if r.actor is distinct from p_actor or r.operation is distinct from 'frontdesk.booking.edit'
     or r.payload_hash is distinct from sig then raise exception 'FRONTDESK_REQUEST_CONFLICT';end if;
   return r.result||jsonb_build_object('alreadyApplied',true);
  end if;
 elsif (p_body-array['bookingId'])<>'{}' then raise exception 'PLATFORM_INVALID_INPUT';end if;
 execute format('select * from %I.bookings where id=$1%s',s,case when p_action='save' then ' for update' else '' end)
 into b using bid;
 if b.id is null or b.status not in ('pending','confirmed') or b.request_id like 'PHONE-%%'
    or b.start_at<=timezone('Asia/Taipei',clock_timestamp()) then raise exception 'FRONTDESK_EDIT_UNAVAILABLE';end if;
 if b.cancellation_requested_at is not null and b.cancellation_reviewed_at is null
 then raise exception 'BOOKING_CANCELLATION_PENDING';end if;

 before_rows:=platform_private.frontdesk_edit_sources(s,bid);
 if jsonb_array_length(before_rows)<>b.party_size or b.party_size not between 1 and 10
   or exists(select 1 from jsonb_array_elements(before_rows) j where jsonb_array_length(j->'items')=0)
 then raise exception 'FRONTDESK_EDIT_UNAVAILABLE';end if;
 if p_action='options' then
  execute format($opts$
   select jsonb_build_object('technicians',coalesce((select jsonb_agg(jsonb_build_object('id',id,'name',name)
    order by sort_order,name,id) from %1$I.booking_technicians where is_active),'[]'::jsonb),
    'services',coalesce((select jsonb_agg(jsonb_build_object('id',id,'name',title,'active',is_active,
     'type',service_type,'durationMinutes',duration_minutes) order by service_type,title,id)
    from %1$I.booking_services where deleted_at is null and id<>'00000000-0000-4000-8000-000000000010'
    and (is_active or id::text in (select i->>'serviceId' from jsonb_array_elements($1) p
         cross join lateral jsonb_array_elements(p->'items') i))),'[]'::jsonb))
  $opts$,s) into out_json using before_rows;
  return out_json||jsonb_build_object('bookingId',bid,'updatedAt',b.updated_at,'participants',(
   select jsonb_agg(jsonb_build_object('position',j->'position','technicianId',j->'technicianId','items',(
      select jsonb_agg(v-array['price','unitDurationMinutes']) from jsonb_array_elements(j->'items') v))
    order by (j->>'position')::int) from jsonb_array_elements(before_rows) j));
 end if;
 if b.updated_at is distinct from expected then raise exception 'BOOKING_CONFLICT';end if;
 if jsonb_array_length(p_body->'participants')<>b.party_size then raise exception 'INVALID_BOOKING_PARTICIPANTS';end if;
 execute format('select * from %I.booking_settings where id=1 for share',s) into cfg;
 execute format('select sum(i.unit_duration_minutes*i.quantity)::int from %I.booking_items i
   where i.booking_id=$1 and i.service_id=''00000000-0000-4000-8000-000000000010''',s)
 into store_minutes using bid;
 if store_minutes is null then raise exception 'INVALID_BOOKING_DURATION';end if;
 edit_rows:='[]'; wire_before:='[]';wire_after:='[]';pos:=0;
 for p in select value from jsonb_array_elements(p_body->'participants') order by value->>'position' collate "C" loop
  -- Positions must exactly cover the existing participants, regardless of
  -- object order in the supplied JSON. Sort final rows numerically below.
  if jsonb_typeof(p) is distinct from 'object' or
   (p-array['position','technicianId','items'])<>'{}' or
   coalesce(p->>'position','') !~ '^(10|[1-9])$' or not (p ? 'technicianId') or
   (p->>'technicianId' is not null and p->>'technicianId' !~ pattern) or
   jsonb_typeof(p->'items') is distinct from 'array' or jsonb_array_length(p->'items') not between 1 and 20
  then raise exception 'INVALID_BOOKING_PARTICIPANTS';end if;
  pos:=(p->>'position')::integer;
  if exists(select 1 from jsonb_array_elements(edit_rows) x where x->>'position'=pos::text)
   then raise exception 'INVALID_BOOKING_PARTICIPANTS';end if;
  select x into old_person from jsonb_array_elements(before_rows) x where x->>'position'=pos::text;
  if old_person is null then raise exception 'INVALID_BOOKING_PARTICIPANTS';end if;
  normalized:='[]'; wire_items:='[]'; person_min:=0;
  for i in select value from jsonb_array_elements(p->'items') order by value->>'serviceId' loop
   if jsonb_typeof(i) is distinct from 'object' or (i-array['serviceId','quantity'])<>'{}'
    or coalesce(i->>'serviceId','') !~ pattern or i->>'serviceId'='00000000-0000-4000-8000-000000000010'
    or coalesce(i->>'quantity','') !~ '^[12]$'
    or exists(select 1 from jsonb_array_elements(normalized) x where x->>'serviceId'=i->>'serviceId')
    then raise exception 'INVALID_BOOKING_ITEMS';end if;
   select x into prior from jsonb_array_elements(old_person->'items') x where x->>'serviceId'=i->>'serviceId';
   execute format('select k.id,k.title,k.is_active,k.deleted_at,k.duration_minutes,k.price_amount,
     snap.service_title snapshot_title,snap.unit_duration_minutes snapshot_duration,snap.unit_price_amount snapshot_price
    from %1$I.booking_services k left join %1$I.booking_items snap on snap.booking_id=$2 and snap.service_id=k.id
    where k.id=$1 for share of k',s) into sv using (i->>'serviceId')::uuid,bid;
   if sv.id is null or sv.deleted_at is not null or (not sv.is_active and (prior is null or prior->'quantity' is distinct from i->'quantity'))
   then raise exception 'INVALID_BOOKING_ITEMS';end if;
   normalized:=normalized||jsonb_build_object('serviceId',sv.id,'quantity',(i->>'quantity')::int,
    'title',coalesce(prior->>'title',sv.snapshot_title,left(sv.title,100)),
    'unitDurationMinutes',coalesce((prior->>'unitDurationMinutes')::int,sv.snapshot_duration,sv.duration_minutes),
    'price',coalesce((prior->>'price')::int,sv.snapshot_price,sv.price_amount));
   wire_items:=wire_items||jsonb_build_object('serviceId',sv.id,'quantity',(i->>'quantity')::int);
   person_min:=person_min+coalesce((prior->>'unitDurationMinutes')::int,sv.snapshot_duration,sv.duration_minutes)*(i->>'quantity')::int;
  end loop;
  select jsonb_agg(jsonb_build_object('serviceId',x->'serviceId','quantity',x->'quantity') order by x->>'serviceId')
    into old_items from jsonb_array_elements(old_person->'items') x;
  changed_items:=changed_items or old_items is distinct from wire_items;
  wire_before:=wire_before||jsonb_build_object('position',pos,'technicianId',old_person->'technicianId','items',old_items);
  wire_after:=wire_after||jsonb_build_object('position',pos,'technicianId',p->'technicianId','items',wire_items);
  edit_rows:=edit_rows||jsonb_build_object('position',pos,'technicianId',p->'technicianId',
    'gender',old_person->'gender','items',normalized,'minutes',person_min);
  max_min:=greatest(max_min,person_min);
 end loop;
 if wire_before=wire_after then
  insert into platform_private.requests(request_id,actor,operation,payload_hash,result)
   values(rid,p_actor,'frontdesk.booking.edit',sig,jsonb_build_object('bookingId',bid,'changed',false));
  return jsonb_build_object('booking',platform_private.frontdesk_booking_json(s,bid),'changed',false);
 end if;
 if changed_items then
  execute format('select 1 from %I.booking_benefit_selections where booking_id=$1 and status<>''cancelled'' limit 1',s) into pos using bid;
  if pos=1 then raise exception 'FRONTDESK_EDIT_BENEFIT';end if;
 end if;
 total_min:=store_minutes+max_min;
 if total_min not between 1 and 1439 then raise exception 'INVALID_BOOKING_DURATION';end if;
 select jsonb_agg(x order by (x->>'position')::int) into edit_rows from jsonb_array_elements(edit_rows) x;
 if b.roster_civil_date then
  plan:=platform_private.booking_roster_lock_plan(t.id,b.start_at,edit_rows,bid,true,store_minutes);
  primary_tech:=case when cfg.require_primary_technician then cfg.primary_technician_id
                     when b.party_size=1 then (edit_rows->0->>'technicianId')::uuid end;
 else
  execute format('select %I.validate_group_booking_technicians($1)',s) into primary_tech using edit_rows;
  execute format('select case when %I.booking_slot_fits($1,$2,$3,$4,$5,$6) then 1 else 0 end',s)
   into pos using b.booking_date,b.start_time,total_min,cfg.work_start_time,cfg.work_end_time,cfg.slot_interval_minutes;
  if pos is distinct from 1 then raise exception 'INVALID_BOOKING_DURATION';end if;
  -- Match the local phone writer's lock in legacy shops. In roster shops,
  -- use the same civil-date fence even if all explicit technician picks are cleared.
  if not coalesce((to_jsonb(cfg)->>'technician_hours_enabled')::bool,false) then
   perform pg_advisory_xact_lock(hashtextextended(b.booking_date::text,0));
  end if;
  if exists(select 1 from jsonb_array_elements(edit_rows) x where x->>'technicianId' is not null) then
   plan:=platform_private.booking_roster_lock_plan(t.id,b.start_at,edit_rows,bid,true,store_minutes);
  elsif coalesce((to_jsonb(cfg)->>'technician_hours_enabled')::bool,false) then
   perform platform_private.booking_roster_lock_local_dates(t.id,b.start_at,b.start_at+make_interval(mins=>total_min),0);
  end if;
  execute format('select 1 from %I.bookings x where x.id<>$1 and x.status in (''pending'',''confirmed'')
   and x.request_id like ''PHONE-%%'' and x.start_at<$2+make_interval(mins=>$3) and x.end_at>$2 limit 1',s)
    into pos using bid,b.start_at,total_min;
  if pos=1 then raise exception 'BOOKING_SLOT_TAKEN';end if;
  execute format('delete from %I.booking_participant_reservations where booking_id=$1',s) using bid;
 end if;
 for p in select value from jsonb_array_elements(edit_rows) loop
  pos:=(p->>'position')::int; selected:=(p->>'technicianId')::uuid;
  execute format('update %I.booking_participants set technician_id=$3 where booking_id=$1 and position=$2 returning id',s)
   into participant_id using bid,pos,selected;
  if changed_items then
   -- UPDATE only quantity for retained items. Even an INSERT ... ON CONFLICT
   -- would run the BEFORE INSERT price trigger and re-read the live catalog.
   execute format($participant$
    with desired as materialized (
     select (i->>'serviceId')::uuid service_id,(i->>'quantity')::smallint quantity,
      i->>'title' title,(i->>'unitDurationMinutes')::int duration,(i->>'price')::int price
     from jsonb_array_elements($2) i
    ), removed as (
     delete from %1$I.booking_participant_items i where i.participant_id=$1
      and not exists(select 1 from desired d where d.service_id=i.service_id)
    ), retained as (
     update %1$I.booking_participant_items i set quantity=d.quantity from desired d
      where i.participant_id=$1 and i.service_id=d.service_id and i.quantity<>d.quantity
    )
    insert into %1$I.booking_participant_items(participant_id,service_id,service_title,unit_duration_minutes,unit_price_amount,quantity)
    select $1,d.service_id,d.title,d.duration,d.price,d.quantity from desired d
    where not exists(select 1 from %1$I.booking_participant_items i where i.participant_id=$1 and i.service_id=d.service_id)
   $participant$,s) using participant_id,p->'items';
  end if;
  if not b.roster_civil_date and selected is not null then
   execute format('insert into %I.booking_participant_reservations
    (participant_id,booking_id,technician_id,booking_date,start_time,end_time,is_active)
    values($1,$2,$3,$4,$5,$5+make_interval(mins=>$6),true)',s)
   using participant_id,bid,selected,b.booking_date,b.start_time,(p->>'minutes')::int;
  end if;
 end loop;
 if changed_items then
  -- Keep historical aggregate snapshots (including title and unit price)
  -- intact on quantity changes. New aggregate lines use the current catalog.
  execute format($agg$
   with desired as materialized (
    select i.service_id,sum(i.quantity)::smallint quantity
    from %1$I.booking_participant_items i join %1$I.booking_participants p on p.id=i.participant_id
    where p.booking_id=$1 group by i.service_id
   ), removed as (
    delete from %1$I.booking_items i where i.booking_id=$1
     and i.service_id<>'00000000-0000-4000-8000-000000000010'
     and not exists(select 1 from desired d where d.service_id=i.service_id)
   ), retained as (
    update %1$I.booking_items i set quantity=d.quantity from desired d
     where i.booking_id=$1 and i.service_id=d.service_id and i.quantity<>d.quantity
   )
   insert into %1$I.booking_items(booking_id,service_id,service_title,unit_duration_minutes,unit_price_amount,quantity,service_type,counts_toward_membership)
   select $1,k.id,k.title,k.duration_minutes,k.price_amount,d.quantity,k.service_type,k.counts_toward_membership
   from desired d join %1$I.booking_services k on k.id=d.service_id
   where not exists(select 1 from %1$I.booking_items i where i.booking_id=$1 and i.service_id=d.service_id)
  $agg$,s) using bid;
 end if;
 first_service:=(edit_rows->0->'items'->0->>'serviceId')::uuid;
 execute format('update %I.bookings set service_id=$2,technician_id=$3,total_duration_minutes=$4,
   end_time=start_time+make_interval(mins=>$4),updated_at=clock_timestamp() where id=$1 returning updated_at',s)
 into applied_at using bid,first_service,primary_tech,total_min;
 if b.roster_civil_date then perform platform_private.booking_roster_persist_assignments(t.id,bid,edit_rows,plan);end if;
 after_rows:=platform_private.frontdesk_edit_sources(s,bid);
 execute format('insert into %I.booking_audit_events
  (actor_line_user_id,actor_role,action,target_type,target_id,result,metadata,created_at)
  values($1,''frontdesk'',''FRONTDESK_BOOKING_EDITED'',''booking'',$2::text,''success'',$3,$4) returning id',s)
 into audit_id using p_actor,bid,jsonb_build_object('before',before_rows,'after',after_rows),applied_at;
 perform platform_private.enqueue_frontdesk_booking_edit(t.id,bid,audit_id);
 out_json:=jsonb_build_object('booking',platform_private.frontdesk_booking_json(s,bid),'changed',true);
 insert into platform_private.requests(request_id,actor,operation,payload_hash,result)
 values(rid,p_actor,'frontdesk.booking.edit',sig,
  jsonb_build_object('bookingId',bid,'changed',true));
 return out_json;
exception
 when invalid_text_representation or invalid_datetime_format or datetime_field_overflow then raise exception 'PLATFORM_INVALID_INPUT';
 when exclusion_violation then raise exception 'BOOKING_SLOT_TAKEN';
end $f$;
revoke all on function public.platform_frontdesk_booking_edit(uuid,text,text,timestamptz,text,jsonb) from public,anon,authenticated;
grant execute on function public.platform_frontdesk_booking_edit(uuid,text,text,timestamptz,text,jsonb) to service_role;
notify pgrst,'reload schema';

create function platform_private.frontdesk_edit_affected(before_rows jsonb,after_rows jsonb)
returns table(technician_id uuid,participant_position integer,change_kind text,items jsonb)
language sql immutable security invoker set search_path='' as $f$
 with pairs as (
  select (a->>'position')::int pos,b->>'assigned' old_id,a->>'assigned' new_id,
     b->'items' old_items,a->'items' new_items
  from jsonb_array_elements(before_rows) b join jsonb_array_elements(after_rows) a
    on b->>'position'=a->>'position'
 )
 select old_id::uuid,pos,'removed',old_items from pairs
  where old_id is not null and old_id is distinct from new_id
 union all
 select new_id::uuid,pos,case when old_id is distinct from new_id then 'assigned' else 'changed' end,new_items
  from pairs where new_id is not null and (old_id is distinct from new_id or old_items is distinct from new_items)
$f$;

create function platform_private.frontdesk_edit_technician_cards(tid uuid,bid uuid,aid bigint)
returns table(recipient text, event_key text,messaging_id text,route_revision integer,card jsonb)
language plpgsql stable security definer set search_path='' as $f$
declare s text;
begin
 select t.runtime_schema into s from platform_private.tenants t
 join platform_private.admin_qualifications q on q.applicant_line_user_id=t.owner_line_user_id and q.status='approved'
  where t.id=tid and t.status='active' and (t.expires_at is null or t.expires_at>clock_timestamp())
  and t.features->>'booking'='true' and t.features->>'frontdesk'='true'
  and t.features->>'technician' is distinct from 'false';
 if s is distinct from ('business_'||replace(tid::text,'-','')) then return;end if;
 return query execute format($query$
  with event as (
   select b.start_at,b.end_at,case when e.created_at=b.updated_at
     then coalesce(nullif(btrim(b.contact_surname),''),'會員') else '' end booking_name,
     e.metadata,e.created_at=b.updated_at is_current
    from %1$I.bookings b join %1$I.booking_audit_events e on e.target_id=b.id::text
     and e.target_type='booking' and e.id=$3 and e.actor_role='frontdesk'
     and e.action='FRONTDESK_BOOKING_EDITED' and e.result='success'
    where b.id=$2 and b.status in ('pending','confirmed') and b.start_at>timezone('Asia/Taipei',clock_timestamp())
      and not exists(select 1 from %1$I.members m where m.is_test_account and m.id in(b.member_id,b.service_recipient_member_id))
  ), current_positions as materialized (
   select (p->>'position')::int position,(p->>'assigned')::uuid technician_id
   from event e cross join lateral jsonb_array_elements(
    platform_private.frontdesk_edit_sources(%1$L,$2)) p
   where not e.is_current
  ), superseding_removals as materialized (
   select a.technician_id,a.participant_position
   from event e join %1$I.booking_audit_events later
    on later.target_id=$2::text and later.target_type='booking' and later.id>$3
    and later.actor_role='frontdesk' and later.action='FRONTDESK_BOOKING_EDITED' and later.result='success'
   cross join lateral platform_private.frontdesk_edit_affected(later.metadata->'before',later.metadata->'after') a
   where not e.is_current and a.change_kind='removed'
  ), affected as (
   select e.*,a.technician_id,a.participant_position as position,a.change_kind,a.items
   from event e cross join lateral platform_private.frontdesk_edit_affected(e.metadata->'before',e.metadata->'after') a
   -- Only the newest proven removal for an exact participant position may
   -- survive a newer update, and only while that technician is still absent.
   where e.is_current or (a.change_kind='removed'
    and exists(select 1 from current_positions p where p.position=a.participant_position
      and p.technician_id is distinct from a.technician_id)
    and not exists(select 1 from superseding_removals x where x.participant_position=a.participant_position
      and x.technician_id=a.technician_id))
  ), audience as (
   select a.technician_id,a.start_at,a.end_at,a.booking_name,
    jsonb_agg(jsonb_build_object('position',a.position,'change',a.change_kind,'items',coalesce((
      select jsonb_agg(x->>'title'||case when (x->>'quantity')::int>1 then ' ×'||(x->>'quantity') else '' end)
      from jsonb_array_elements(a.items) x),'[]')) order by a.position,a.change_kind) changes
   from affected a group by a.technician_id,a.start_at,a.end_at,a.booking_name
  )
  select ap.line_user_id, 'frontdesk-edit:technician:'||$3::text||':'||
   md5(concat_ws(':',a.technician_id,ap.id,ap.version,r.config->>'revision',r.messaging_channel_id)),
   r.messaging_channel_id,(r.config->>'revision')::int,
   jsonb_build_object('kind','frontdesk-edited','startAt',to_char(a.start_at,'YYYY-MM-DD HH24:MI'),
    'endAt',to_char(a.end_at,'YYYY-MM-DD HH24:MI'),'bookingName',left(a.booking_name,70),'changes',a.changes)
  from audience a join %1$I.booking_technicians k on k.id=a.technician_id and k.is_active
   join platform_private.technician_applications ap on ap.tenant_id=$1 and ap.technician_id=k.id and ap.status='approved'
   join platform_private.technician_routes r on r.tenant_id=ap.tenant_id and r.config->>'enabled'='true' and r.envelope is not null
  where ap.line_user_id ~ '^U[0-9a-f]{32}$' and ap.login_channel_id=r.config->>'loginChannelId'
   and ap.proof_channel_id=r.messaging_channel_id and to_jsonb(ap.proof_revision)=r.config->'identityRevision'
 $query$,s) using tid,bid,aid;
end $f$;

create function platform_private.enqueue_frontdesk_booking_edit(tid uuid,bid uuid,aid bigint)
returns void language plpgsql security definer set search_path='' as $f$
declare t platform_private.tenants;s text;b record; payload text; ek text; chosen jsonb; shared_route jsonb;
begin
 select * into t from platform_private.tenants where id=tid;
 s:=t.runtime_schema;
 if s is distinct from ('business_'||replace(tid::text,'-','')) then raise exception 'FRONTDESK_UNAVAILABLE';end if;
 execute format($read$
  select b.start_at,b.end_at,m.line_user_id,b.id,
   exists(select 1 from %1$I.members x where x.is_test_account and x.id in(b.member_id,b.service_recipient_member_id)) test
  from %1$I.bookings b left join %1$I.members m on m.id=b.member_id where b.id=$1
 $read$,s) into b using bid;
 if b.id is null or b.test then return;end if;
 ek:='frontdesk-edit:'||aid;
 payload:='【櫃檯修改預約】'||E'\n日期：'||to_char(b.start_at,'YYYY-MM-DD')||
   E'\n時段：'||to_char(b.start_at,'HH24:MI')||'–'||to_char(b.end_at,'HH24:MI')||
   E'\n技師或服務項目已更新，請開啟預約查看最新資料。';
 execute format($fanout$
  insert into %1$I.notice_outbox(booking_id,event_key,channel,recipient,message_text)
  select $1,$2,'admin',a.line_user_id,$3 from %1$I.admins a where a.status='active' and a.role='admin' and a.line_user_id ~ '^U[0-9a-f]{32}$'
  union all select $1,$2,'member',$4,$3 where $4 ~ '^U[0-9a-f]{32}$'
  on conflict(event_key,channel,recipient) do nothing
 $fanout$,s) using bid,ek,payload,b.line_user_id;
 chosen:=platform_private.merchant_frontdesk_shared_active(t);
 if chosen is not null then
  execute format('insert into %I.notice_outbox(booking_id,event_key,channel,recipient,message_text)
    select $1,$2,''shared_frontdesk'',p.recipient,$3 from platform_private.merchant_frontdesk_shared_recipients($4) p
    on conflict(event_key,channel,recipient) do nothing',s)
  using bid,ek,'merchant-source:'||(chosen->>'sourceVersion'),chosen;
 else
  execute format('insert into %I.notice_outbox(booking_id,event_key,channel,recipient,message_text)
    select $1,$2,''frontdesk'',p.line_user_id,$3 from %I.frontdesk_notice_recipients p
    on conflict(event_key,channel,recipient) do nothing',s,s) using bid,ek,payload;
  shared_route:=platform_private.shared_frontdesk_notice_source(t);
  if shared_route is not null then
   execute format('insert into %I.notice_outbox(booking_id,event_key,channel,recipient,message_text)
    select $1,$2,''shared_frontdesk'',p.recipient,''櫃檯預約通知''
    from platform_private.shared_frontdesk_notice_recipients($3,$4) p
    on conflict(event_key,channel,recipient) do nothing',s) using bid,ek,t,shared_route;
  end if;
 end if;
 execute format('insert into %I.notice_outbox(booking_id,event_key,channel,recipient,message_text)
  select $1,p.event_key,''technician'',p.recipient,''櫃檯修改預約''
  from platform_private.frontdesk_edit_technician_cards($2,$1,$3) p
  on conflict(event_key,channel,recipient) do nothing',s) using bid,tid,aid;
end $f$;

-- Staff and route checks stay in the existing delivery functions; this
-- recognized audit event is a new notification purpose, not a bypass.
do $patch$
declare d text; old_gate text; addition text;
begin
 select pg_get_functiondef('public.platform_technician_booking_delivery(uuid,uuid,integer)'::regprocedure) into strict d;
 old_gate:=' -- Old unproven confirmations are never republished with identifying data.';
 addition:=$tech$
 if coalesce(job_key,'') ~ '^frontdesk-edit:technician:[0-9]{1,18}:[a-f0-9]{32}$' then
  select x.recipient,x.card,x.messaging_id as messaging_channel_id,x.route_revision as revision
   into receiver from platform_private.frontdesk_edit_technician_cards(p_tenant_id,bid,split_part(job_key,':',3)::bigint) x
   where x.event_key=job_key and x.recipient=job_recipient;
  if not found then return null;end if;
  credentials:=public.platform_technician_credentials(p_tenant_id,receiver.messaging_channel_id,receiver.revision);
  if credentials->'envelope' is null then return null;end if;
  return jsonb_build_object('recipientId',receiver.recipient,'card',receiver.card,'envelope',credentials->'envelope');
 end if;
$tech$;
 if position(old_gate in d)=0 then raise exception 'FRONTDESK_EDIT_TECH_OUTBOX_CONTRACT';end if;
 execute replace(d,old_gate,addition||old_gate);

 select pg_get_functiondef('public.platform_shared_frontdesk_notice_delivery(uuid,uuid,integer)'::regprocedure) into strict d;
 old_gate:=' if j.booking_id is null or not platform_private.shared_frontdesk_notice_booking_current(t.runtime_schema,j.booking_id) then return null;end if;';
 if position(old_gate in d)=0 then raise exception 'FRONTDESK_EDIT_SHARED_OUTBOX_CONTRACT';end if;
 d:=replace(d,';j record;v record;', ';j record;v record;v_edit boolean;');
 d:=replace(d,'select booking_id,recipient,created_at,message_text from','select booking_id,recipient,created_at,message_text,event_key from');
 if position('v_edit boolean;' in d)=0 or position('message_text,event_key from' in d)=0 then
  raise exception 'FRONTDESK_EDIT_SHARED_LEASE_CONTRACT';end if;
 addition:=$shared$
 if j.booking_id is null then return null;end if;
 if j.event_key ~ '^frontdesk-edit:[0-9]{1,18}$' then
  execute format('select exists(select 1 from %1$I.bookings b join %1$I.booking_audit_events e
   on e.target_id=b.id::text and e.id=$2 and e.actor_role=''frontdesk'' and e.action=''FRONTDESK_BOOKING_EDITED''
   where b.id=$1 and b.status in (''pending'',''confirmed'') and e.created_at=b.updated_at
    and not exists(select 1 from %1$I.members m where m.is_test_account and m.id in(b.member_id,b.service_recipient_member_id)))',t.runtime_schema)
   into v_edit using j.booking_id,split_part(j.event_key,':',2)::bigint;
  if not v_edit then return null;end if;
 elsif not platform_private.shared_frontdesk_notice_booking_current(t.runtime_schema,j.booking_id) then return null;end if;
$shared$;
 execute replace(d,old_gate,addition);
end $patch$;

revoke all on function platform_private.frontdesk_edit_affected(jsonb,jsonb),
 platform_private.frontdesk_edit_technician_cards(uuid,uuid,bigint),
 platform_private.enqueue_frontdesk_booking_edit(uuid,uuid,bigint)
 from public,anon,authenticated,service_role;

-- The date comes from the locked original booking. No client date is accepted.
create or replace function platform_private.frontdesk_booking_edit_core(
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
 party int; v_start time; v_start_at timestamp; old_date date; time_changed boolean; slot_cursor timestamp; requested_named boolean; slot_count int:=0; slots jsonb:='[]';
 pattern constant text:='^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
 audit_id bigint;
begin
 if p_action is null or p_action not in ('list','options','slots','save')
    or jsonb_typeof(p_body) is distinct from 'object' then raise exception 'PLATFORM_INVALID_INPUT';end if;
 -- The local, shared, and adopted-source wrappers verify the current reviewer first.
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
 if p_action in ('save','slots') then
  if (p_body-array['bookingId','expectedUpdatedAt','requestId','participants','startTime'])<>'{}'
    or (p_action='save' and coalesce(p_body->>'requestId','') !~ pattern)
    or (p_action='slots' and p_body ?| array['requestId','startTime'])
    or jsonb_typeof(p_body->'participants') is distinct from 'array'
    or jsonb_array_length(p_body->'participants') not between 1 and 10
    then raise exception 'PLATFORM_INVALID_INPUT';end if;
  expected:=(p_body->>'expectedUpdatedAt')::timestamptz;
  if expected is null or not isfinite(expected) then raise exception 'PLATFORM_INVALID_INPUT';end if;
  if p_action='save' then
  rid:=(p_body->>'requestId')::uuid;
  sig:=encode(sha256(convert_to(jsonb_build_array(p_tenant_id,p_actor,p_channel_id,p_body)::text,'UTF8')),'hex');
  perform pg_advisory_xact_lock(hashtextextended(rid::text,0));
  select * into r from platform_private.requests where request_id=rid;
  if found then
   if r.actor is distinct from p_actor or r.operation is distinct from 'frontdesk.booking.edit'
     or r.payload_hash is distinct from sig then raise exception 'FRONTDESK_REQUEST_CONFLICT';end if;
   return r.result||jsonb_build_object('alreadyApplied',true);
  end if;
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
 execute format('select * from %I.booking_settings where id=1 for share',s) into cfg;
 if p_action='options' then
  execute format($opts$
   select jsonb_build_object('technicians',coalesce((select jsonb_agg(jsonb_build_object('id',id,'name',name,'gender',gender,'allowedServiceIds',allowed_service_ids)
    order by sort_order,name,id) from %1$I.booking_technicians where is_active),'[]'::jsonb),
    'services',coalesce((select jsonb_agg(jsonb_build_object('id',id,'name',title,'active',is_active,
     'type',service_type,'durationMinutes',duration_minutes,'femaleRequiresFemaleTechnician',female_requires_female_technician) order by service_type,title,id)
    from %1$I.booking_services where deleted_at is null and id<>'00000000-0000-4000-8000-000000000010'
    and (is_active or id::text in (select i->>'serviceId' from jsonb_array_elements($1) p
         cross join lateral jsonb_array_elements(p->'items') i))),'[]'::jsonb))
  $opts$,s) into out_json using before_rows;
  return out_json||jsonb_build_object('bookingId',bid,'updatedAt',b.updated_at,'bookingDate',b.booking_date,
   'startTime',to_char(b.start_time,'HH24:MI'),'maxPartySize',cfg.max_party_size,
   'primaryRequired',cfg.require_primary_technician,'primaryTechnicianId',cfg.primary_technician_id,'participants',(
   select jsonb_agg(jsonb_build_object('position',j->'position','technicianId',j->'technicianId','gender',j->'gender','items',(
      select jsonb_agg(v-array['price','unitDurationMinutes']) from jsonb_array_elements(j->'items') v))
    order by (j->>'position')::int) from jsonb_array_elements(before_rows) j));
 end if;
 if b.updated_at is distinct from expected then raise exception 'BOOKING_CONFLICT';end if;
 party:=jsonb_array_length(p_body->'participants');
 if party>cfg.max_party_size and party<>b.party_size then raise exception 'INVALID_BOOKING_PARTICIPANTS';end if;
 changed_items:=party<>b.party_size;
 if p_body ? 'startTime' and coalesce(p_body->>'startTime','') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' then
  raise exception 'PLATFORM_INVALID_INPUT';end if;
 v_start:=coalesce((p_body->>'startTime')::time,b.start_time);
 old_date:=b.booking_date;
 time_changed:=v_start is distinct from b.start_time;
 if not time_changed then v_start_at:=b.start_at;
 elsif b.roster_civil_date then v_start_at:=old_date+v_start;
 else
  execute format('select %I.booking_slot_start_at($1,$2,$3,$4)',s) into v_start_at
   using old_date,v_start,cfg.work_start_time,cfg.work_end_time;
 end if;
 if v_start_at<=timezone('Asia/Taipei',clock_timestamp()) then raise exception 'FRONTDESK_EDIT_UNAVAILABLE';end if;
 execute format('select sum(i.unit_duration_minutes*i.quantity)::int from %I.booking_items i
   where i.booking_id=$1 and i.service_id=''00000000-0000-4000-8000-000000000010''',s)
 into store_minutes using bid;
 if store_minutes is null then raise exception 'INVALID_BOOKING_DURATION';end if;
 edit_rows:='[]'; wire_before:='[]';wire_after:='[]';pos:=0;
 for p in select value from jsonb_array_elements(p_body->'participants') order by value->>'position' collate "C" loop
  -- Positions must exactly cover the existing participants, regardless of
  -- object order in the supplied JSON. Sort final rows numerically below.
  if jsonb_typeof(p) is distinct from 'object' or
   (p-array['position','technicianId','items','gender'])<>'{}' or
   coalesce(p->>'position','') !~ '^(10|[1-9])$' or not (p ? 'technicianId') or
   (p->>'technicianId' is not null and p->>'technicianId' !~ pattern) or
   jsonb_typeof(p->'items') is distinct from 'array' or jsonb_array_length(p->'items') not between 1 and 20
  then raise exception 'INVALID_BOOKING_PARTICIPANTS';end if;
  pos:=(p->>'position')::integer;
  if pos>party or exists(select 1 from jsonb_array_elements(edit_rows) x where x->>'position'=pos::text)
   then raise exception 'INVALID_BOOKING_PARTICIPANTS';end if;
  select x into old_person from jsonb_array_elements(before_rows) x where x->>'position'=pos::text;
  if (old_person is null and coalesce(p->>'gender','') not in ('male','female'))
   or (old_person is not null and p ? 'gender' and p->'gender' is distinct from old_person->'gender')
  then raise exception 'INVALID_BOOKING_PARTICIPANTS';end if;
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
    'gender',coalesce(old_person->'gender',p->'gender'),'items',normalized,'minutes',person_min);
  max_min:=greatest(max_min,person_min);
 end loop;
 if p_action='save' and wire_before=wire_after and not time_changed and party=b.party_size then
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
 if p_action='slots' then
  requested_named:=exists(select 1 from jsonb_array_elements(edit_rows) x where x->>'technicianId' is not null);
  if not b.roster_civil_date then
   execute format('select %I.validate_group_booking_technicians($1)',s) into primary_tech using edit_rows;
  end if;
  for slot_cursor in
   select distinct candidate from (
    select g.candidate from generate_series(b.booking_date::timestamp,b.booking_date+time '23:59',interval '1 minute') g(candidate)
    where b.roster_civil_date and exists(
     select 1 from platform_private.technician_schedules rs where rs.tenant_id=t.id and rs.archived_at is null
      -- The designated primary controls the shop's grid even if selection
      -- is optional. Matches the current member preview and the SQL planner
      -- contract installed by 20261205150000.
      and (cfg.primary_technician_id is null or rs.technician_id=cfg.primary_technician_id)
      and platform_private.booking_roster_start_on_grid(g.candidate,rs.work_start_time,rs.work_end_time,
        cfg.slot_interval_minutes,coalesce((to_jsonb(rs)->>'early_booking_minutes')::int,0)))
    union all
    select g.candidate from generate_series(b.booking_date+cfg.work_start_time,
      b.booking_date+cfg.work_end_time+case when cfg.work_end_time<cfg.work_start_time then interval '1 day' else interval '0' end,
      make_interval(mins=>cfg.slot_interval_minutes)) g(candidate) where not b.roster_civil_date
   ) a where candidate>timezone('Asia/Taipei',statement_timestamp()) order by candidate
  loop
   if not b.roster_civil_date then
    execute format('select case when %I.booking_slot_fits($1,$2,$3,$4,$5,$6) then 1 else 0 end',s)
     into pos using b.booking_date,slot_cursor::time,total_min,cfg.work_start_time,cfg.work_end_time,cfg.slot_interval_minutes;
    if pos is distinct from 1 then continue;end if;
   end if;
   if b.roster_civil_date or requested_named then
    plan:=platform_private.booking_roster_candidate_plan(t.id,slot_cursor,edit_rows,bid,
      coalesce((to_jsonb(cfg)->>'slot_buffer_minutes')::int,0),null,true,store_minutes);
    if plan is null then continue;end if;
   end if;
   execute format('select 1 from %I.bookings x where x.id<>$1 and x.status in (''pending'',''confirmed'')
    and x.request_id like ''PHONE-%%'' and x.start_at<$2+make_interval(mins=>$3) and x.end_at>$2 limit 1',s)
    into pos using bid,slot_cursor,total_min;
   if pos=1 then continue;end if;
   slot_count:=slot_count+1;
   slots:=slots||jsonb_build_object('startTime',to_char(slot_cursor,'HH24:MI'),
     'endTime',to_char(slot_cursor+make_interval(mins=>total_min),'HH24:MI'),'available',true);
   if slot_count>=300 then exit;end if;
  end loop;
  return jsonb_build_object('bookingId',bid,'bookingDate',old_date,'updatedAt',b.updated_at,'slots',slots);
 end if;
 if b.roster_civil_date then
  plan:=platform_private.booking_roster_lock_plan(t.id,v_start_at,edit_rows,bid,true,store_minutes);
  primary_tech:=case when cfg.require_primary_technician then cfg.primary_technician_id
                     when party=1 then (edit_rows->0->>'technicianId')::uuid end;
 else
  execute format('select %I.validate_group_booking_technicians($1)',s) into primary_tech using edit_rows;
  execute format('select case when %I.booking_slot_fits($1,$2,$3,$4,$5,$6) then 1 else 0 end',s)
   into pos using b.booking_date,v_start,total_min,cfg.work_start_time,cfg.work_end_time,cfg.slot_interval_minutes;
  if pos is distinct from 1 then raise exception 'INVALID_BOOKING_DURATION';end if;
  -- Match the local phone writer's lock in legacy shops. In roster shops,
  -- use the same civil-date fence even if all explicit technician picks are cleared.
  if not coalesce((to_jsonb(cfg)->>'technician_hours_enabled')::bool,false) then
   perform pg_advisory_xact_lock(hashtextextended(b.booking_date::text,0));
  end if;
  if exists(select 1 from jsonb_array_elements(edit_rows) x where x->>'technicianId' is not null) then
   plan:=platform_private.booking_roster_lock_plan(t.id,v_start_at,edit_rows,bid,true,store_minutes);
  elsif coalesce((to_jsonb(cfg)->>'technician_hours_enabled')::bool,false) then
   perform platform_private.booking_roster_lock_local_dates(t.id,v_start_at,v_start_at+make_interval(mins=>total_min),0);
  end if;
  execute format('select 1 from %I.bookings x where x.id<>$1 and x.status in (''pending'',''confirmed'')
   and x.request_id like ''PHONE-%%'' and x.start_at<$2+make_interval(mins=>$3) and x.end_at>$2 limit 1',s)
    into pos using bid,v_start_at,total_min;
  if pos=1 then raise exception 'BOOKING_SLOT_TAKEN';end if;
  execute format('delete from %I.booking_participant_reservations where booking_id=$1',s) using bid;
 end if;
 if party<b.party_size then
  execute format('delete from %I.booking_participants where booking_id=$1 and position>$2',s) using bid,party;
 end if;
 for p in select value from jsonb_array_elements(edit_rows) loop
  pos:=(p->>'position')::int; selected:=(p->>'technicianId')::uuid;
  execute format('update %I.booking_participants set technician_id=$3 where booking_id=$1 and position=$2 returning id',s)
   into participant_id using bid,pos,selected;
  if participant_id is null then
   execute format('insert into %I.booking_participants(booking_id,position,technician_id,gender) values($1,$2,$3,$4) returning id',s)
    into participant_id using bid,pos,selected,p->>'gender';
  end if;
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
 execute format('update %I.bookings set service_id=$2,technician_id=$3,total_duration_minutes=$4,party_size=$5,
   start_time=$6,end_time=$6::time+make_interval(mins=>$4),updated_at=clock_timestamp() where id=$1 returning updated_at',s)
 into applied_at using bid,first_service,primary_tech,total_min,party,v_start;
 if b.roster_civil_date then perform platform_private.booking_roster_persist_assignments(t.id,bid,edit_rows,plan);
 else
  for p in select value from jsonb_array_elements(edit_rows) loop
   pos:=(p->>'position')::int; selected:=(p->>'technicianId')::uuid;
   execute format('select id from %I.booking_participants where booking_id=$1 and position=$2',s)
    into participant_id using bid,pos;
  if not b.roster_civil_date and selected is not null then
   execute format('insert into %I.booking_participant_reservations
    (participant_id,booking_id,technician_id,booking_date,start_time,end_time,is_active)
    values($1,$2,$3,$4,$5,$5+make_interval(mins=>$6),true)',s)
   using participant_id,bid,selected,b.booking_date,v_start,(p->>'minutes')::int;
  end if;
  end loop;
 end if;
 after_rows:=platform_private.frontdesk_edit_sources(s,bid);
 execute format('insert into %I.booking_audit_events
  (actor_line_user_id,actor_role,action,target_type,target_id,result,metadata,created_at)
  values($1,''frontdesk'',''FRONTDESK_BOOKING_EDITED'',''booking'',$2::text,''success'',$3,$4) returning id',s)
 into audit_id using p_actor,bid,jsonb_build_object(
  'before',(select jsonb_agg(x||jsonb_build_object('startAt',b.start_at)) from jsonb_array_elements(before_rows)x),
  'after',(select jsonb_agg(x||jsonb_build_object('startAt',v_start_at)) from jsonb_array_elements(after_rows)x)),applied_at;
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
create or replace function platform_private.frontdesk_edit_affected(before_rows jsonb,after_rows jsonb)
returns table(technician_id uuid,participant_position integer,change_kind text,items jsonb)
language sql immutable security invoker set search_path='' as $f$
 with pairs as (
  select coalesce(a->>'position',b->>'position')::int pos,b->>'assigned' old_id,a->>'assigned' new_id,
     b->'items' old_items,a->'items' new_items, b->'startAt' is distinct from a->'startAt' moved
  from jsonb_array_elements(before_rows) b full join jsonb_array_elements(after_rows) a
    on b->>'position'=a->>'position'
 )
 select old_id::uuid,pos,'removed',old_items from pairs
  where old_id is not null and old_id is distinct from new_id
 union all
 select new_id::uuid,pos,case when old_id is distinct from new_id then 'assigned' else 'changed' end,new_items
  from pairs where new_id is not null and (old_id is distinct from new_id or old_items is distinct from new_items or moved)
$f$;


do $migrate$
declare signature text; src text;
 old constant text:='''booking.edit.list'',''booking.edit.options'',''booking.edit.save''';
 revised constant text:='''booking.edit.list'',''booking.edit.options'',''booking.edit.slots'',''booking.edit.save''';
begin
 foreach signature in array array[
 'public.platform_shared_frontdesk_request(text,text,timestamptz,text,text,jsonb)',
 'public.platform_merchant_source_frontdesk_request(uuid,text,text,timestamptz,text,text,jsonb)'] loop
  if to_regprocedure(signature) is null then raise exception 'FRONTDESK_SAME_DAY_EDIT_ROUTE_MISSING';end if;
  select pg_get_functiondef(signature::regprocedure) into strict src;
  if position(old in src)=0 then raise exception 'FRONTDESK_SAME_DAY_EDIT_ROUTE_DRIFT';end if;
  execute replace(src,old,revised);
 end loop;
end $migrate$;
notify pgrst,'reload schema';

-- Single message source for a settled desk edit, including time-only or
-- group-size-only changes. Both delivery routes already fence the exact audit.
create function platform_private.frontdesk_edit_notice_message(s text,bid uuid)
returns text language plpgsql stable security invoker set search_path='' as $fn$
declare msg text;
begin
 if coalesce(s,'') !~ '^business_[0-9a-f]{32}$' then return null;end if;
 execute format($v$
  select '【櫃檯修改預約】'||E'\n日期：'||to_char(b.start_at,'YYYY-MM-DD')||
         E'\n時段：'||to_char(b.start_at,'HH24:MI')||'–'||to_char(b.end_at,'HH24:MI')||
         E'\n預約人數：'||b.party_size::text||' 位'||
         E'\n預約內容已更新，請開啟預約查看最新資料。'
  from %I.bookings b where b.id=$1
 $v$,s) into msg using bid;
 return msg;
end $fn$;
revoke all on function platform_private.frontdesk_edit_notice_message(text,uuid) from public,anon,authenticated,service_role;

do $migrate$
declare src text;a int;b int;
begin
 select pg_get_functiondef('platform_private.enqueue_frontdesk_booking_edit(uuid,uuid,bigint)'::regprocedure) into strict src;
 a:=position(' payload:=' in src);
 b:=position(' execute format($fanout$' in src);
 if a=0 or b<=a then raise exception 'FRONTDESK_EDIT_NOTICE_TEXT_DRIFT';end if;
 execute left(src,a-1)||E' payload:=platform_private.frontdesk_edit_notice_message(s,bid);\n'||substring(src from b);
 select pg_get_functiondef('platform_private.shared_frontdesk_review_message(text,uuid,text)'::regprocedure) into strict src;
 if position('  execute format($value$' in src)=0 or position('  $value$,s) into msg using bid;' in src)=0
 then raise exception 'FRONTDESK_EDIT_SHARED_NOTICE_TEXT_DRIFT';end if;
 a:=position('  execute format($value$' in src);b:=position('  $value$,s) into msg using bid;' in src);
 execute left(src,a-1)||'  msg:=platform_private.frontdesk_edit_notice_message(s,bid);'||
  substring(src from b+length('  $value$,s) into msg using bid;'));
 select pg_get_functiondef('platform_private.frontdesk_edit_technician_cards(uuid,uuid,bigint)'::regprocedure) into strict src;
 if position('and exists(select 1 from current_positions p' in src)=0
  or position('and p.technician_id is distinct from a.technician_id)' in src)=0
 then raise exception 'FRONTDESK_EDIT_REMOVED_PARTICIPANT_DRIFT';end if;
 execute replace(replace(src,'and exists(select 1 from current_positions p','and not exists(select 1 from current_positions p'),
  'and p.technician_id is distinct from a.technician_id)','and p.technician_id=a.technician_id)');
end $migrate$;

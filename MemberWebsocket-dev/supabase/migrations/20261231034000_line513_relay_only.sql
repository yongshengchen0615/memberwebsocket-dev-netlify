-- #513 TEST. No new timer, no schedule activation and no replay of historical jobs.
-- Bind a reader to a specific policy and physical cycle, never to the mere
-- presence of another eligible booking on a forwarded or externally opened phone.
alter table platform_private.mobilerun_llm_hourly_policy
 add column reader_cycle uuid, add column reader_revision uuid,
 add column deferred_slot timestamptz, add column deferred_until timestamptz,
 add column deferred_tenant uuid, add column deferred_revision uuid;

create function platform_private.mobilerun_llm_reader_live(p_tenant uuid,p_device uuid)
returns boolean language sql volatile set search_path='' as $$
 select exists(
  select 1 from platform_private.mobilerun_llm_hourly_policy p
  join platform_private.mobilerun_reply_runtime u on u.singleton and u.cycle_managed
   and u.phone_cycle=p.reader_cycle and u.cycle_tenant=p.cycle_tenant
  where p.singleton and p.enabled and p.revision=p.reader_revision
   and p.cycle_tenant=p_tenant and (p_device is null or p.cycle_device=p_device)
 )
$$;
revoke all on function platform_private.mobilerun_llm_reader_live(uuid,uuid)
 from public,anon,authenticated,service_role;

create or replace function platform_private.mobilerun_llm_scan_lane_live(p_tenant uuid,p_lease uuid)
returns boolean language sql volatile set search_path='' as $$
 select platform_private.mobilerun_llm_reader_live(p_tenant,null)
 and exists(select 1 from platform_private.mobilerun_booking_relay_lanes l
  where l.tenant_id=p_tenant and l.lease_id=p_lease and l.lease_until>clock_timestamp()
   and l.enabled and l.phase='owned' for share nowait)
 and not exists(select 1 from platform_private.mobilerun_booking_relay_jobs
  where status in ('queued','submitting','running'))
$$;
revoke all on function platform_private.mobilerun_llm_scan_lane_live(uuid,uuid)
 from public,anon,authenticated,service_role;

-- Custom windows never overlap. End the hold at the earlier of the next
-- tick and this exact window's exclusive end (including midnight crossings).
create function platform_private.mobilerun_llm_slot_end(p_windows jsonb,p_slot timestamptz)
returns timestamptz language plpgsql immutable strict set search_path='' as $$
declare w jsonb; local_slot timestamp:=p_slot at time zone 'Asia/Taipei';
 start_time time; end_time time; closing timestamp;
begin
 if platform_private.mobilerun_llm_window_next(p_windows,p_slot) is distinct from p_slot then return null;end if;
 for w in select value from jsonb_array_elements(p_windows) loop
  start_time:=(w->>'start')::time; end_time:=(w->>'end')::time;
  if (case when start_time<end_time then local_slot::time>=start_time and local_slot::time<end_time
          else local_slot::time>=start_time or local_slot::time<end_time end) then
   closing:=local_slot::date+end_time;
   if closing<=local_slot then closing:=closing+interval '1 day';end if;
   return least(closing at time zone 'Asia/Taipei',p_slot+make_interval(hours=>(w->>'intervalHours')::int));
  end if;
 end loop;
 return null;
end $$;
revoke all on function platform_private.mobilerun_llm_slot_end(jsonb,timestamptz)
 from public,anon,authenticated,service_role;

-- Called only by the existing independent signed scheduler, before its
-- normal short circuit for relay work. Never create a slot on a receipt.
create function platform_private.mobilerun_llm_note_busy_slot(p_now timestamptz)
returns void language plpgsql set search_path='' as $$
declare p platform_private.mobilerun_llm_hourly_policy; tenant uuid;
 slot_at timestamptz:=date_trunc('minute',p_now,'UTC');
begin
 select * into p from platform_private.mobilerun_llm_hourly_policy
 where singleton and enabled and schedule_windows is not null and next_due_at<=p_now;
 if not found or (p.deferred_revision=p.revision and p.deferred_slot=slot_at)
  or not platform_private.mobilerun_llm_window_due(p.schedule_windows,p.next_due_at,p.last_slot_at,p_now)
  then return;end if;
 if not exists(select 1 from platform_private.mobilerun_booking_relay_lanes
    where phase<>'off' or lease_until>clock_timestamp())
  and not exists(select 1 from platform_private.mobilerun_booking_relay_jobs
    where status in ('queued','submitting','running')) then return;end if;
 tenant:=platform_private.mobilerun_llm_boot_candidate(null,null);
 if tenant is null then return;end if;
 update platform_private.mobilerun_llm_hourly_policy
 set deferred_slot=slot_at,deferred_revision=p.revision,deferred_tenant=tenant,
  deferred_until=platform_private.mobilerun_llm_slot_end(p.schedule_windows,slot_at)
 where singleton and enabled and revision=p.revision and next_due_at<=p_now
  and (last_slot_at is null or last_slot_at<slot_at)
  and (deferred_revision is distinct from p.revision or deferred_slot is null or deferred_slot<slot_at);
end $$;
revoke all on function platform_private.mobilerun_llm_note_busy_slot(timestamptz)
 from public,anon,authenticated,service_role;

create function platform_private.mobilerun_llm_waiting_slot(p_device uuid,p_tenant uuid,p_at timestamptz)
returns timestamptz language sql volatile set search_path='' as $$
 select p.deferred_slot from platform_private.mobilerun_llm_hourly_policy p
 where p.singleton and p.enabled and p.schedule_windows is not null
 and p.deferred_revision=p.revision and p.deferred_slot<=p_at and p_at<p.deferred_until
 and p.next_due_at<=p.deferred_slot and (p.last_slot_at is null or p.last_slot_at<p.deferred_slot)
 and (p_tenant is null or p_tenant=p.deferred_tenant)
 and platform_private.mobilerun_llm_boot_candidate(p_device,p.deferred_tenant)=p.deferred_tenant
$$;
revoke all on function platform_private.mobilerun_llm_waiting_slot(uuid,uuid,timestamptz)
 from public,anon,authenticated,service_role;

create or replace function platform_private.mobilerun_llm_hourly_due(p_device uuid,p_external boolean)
returns uuid language plpgsql set search_path='' as $$
begin
 if p_external is not false or exists(select 1 from platform_private.mobilerun_booking_relay_lanes
  where phase<>'off' or lease_until>clock_timestamp())
 or exists(select 1 from platform_private.mobilerun_booking_relay_jobs where status in ('queued','submitting','running')) then return null;end if;
 if exists(select 1 from platform_private.mobilerun_llm_hourly_policy
  where singleton and enabled and next_due_at<=clock_timestamp()
  and platform_private.mobilerun_llm_window_due(schedule_windows,next_due_at,last_slot_at,clock_timestamp())) then
  return platform_private.mobilerun_llm_boot_candidate(p_device,null);
 end if;
 if platform_private.mobilerun_llm_waiting_slot(p_device,null,clock_timestamp()) is not null then
  return (select deferred_tenant from platform_private.mobilerun_llm_hourly_policy where singleton);
 end if;
 return (select tenant_id from platform_private.mobilerun_llm_backend_scans
    where id=platform_private.mobilerun_llm_requested_room(p_device,null));
end $$;
revoke all on function platform_private.mobilerun_llm_hourly_due(uuid,boolean)
 from public,anon,authenticated,service_role;

-- Preserve the original guarded reservations, one-shot grant, visit fairness
-- and desk bookkeeping. Abort on drift rather than silently losing a fence.
do $update$
declare d text; anchor text;
begin
 d:=pg_get_functiondef('platform_private.mobilerun_relay_tick_when_needed()'::regprocedure);
 anchor:='if public.mobilerun_relay_next_tenant() is null and platform_private.mobilerun_llm_hourly_due(null,false) is null';
 if strpos(d,anchor)=0 then raise exception 'LINE513_TICK_DRIFT';end if;
 execute replace(d,anchor,'perform platform_private.mobilerun_llm_note_busy_slot(clock_timestamp()); '||anchor);

 d:=pg_get_functiondef('public.mobilerun_llm_hourly_worker(uuid,uuid,uuid,text)'::regprocedure);
 anchor:='if p_action is null or p_action not in';
 if strpos(d,anchor)=0 then raise exception 'LINE513_ACTION_DRIFT';end if;
 d:=replace(d,anchor,$gate$if p_action='authorized' then
  return p_device is not null and platform_private.mobilerun_llm_reader_live(p_tenant,p_device)
   and platform_private.mobilerun_llm_scan_lane_live(p_tenant,p_lease);
 end if;
 if p_action='adopt' then return false;end if;
 $gate$||anchor);
 anchor:='if p_action=''handoff'' then';
 if strpos(d,anchor)=0 then raise exception 'LINE513_HANDOFF_DRIFT';end if;
 d:=replace(d,anchor,$gate$if p_action in ('ready','handoff') and not platform_private.mobilerun_llm_reader_live(p_tenant,p_device)
 then return false;end if;
 $gate$||anchor);
 anchor:='if due_now then';
 if strpos(d,'requested uuid;')=0 or strpos(d,anchor)=0 or strpos(d,'last_slot_at=case when due_now then date_trunc(''minute'',at_time,''UTC'')')=0
 then raise exception 'LINE513_RESERVE_DRIFT';end if;
 d:=replace(d,'requested uuid;','requested uuid; delayed timestamptz;');
 d:=replace(d,'policy.schedule_windows,policy.next_due_at,policy.last_slot_at,at_time);',
 $gate$policy.schedule_windows,policy.next_due_at,policy.last_slot_at,at_time);
 if not due_now then
  delayed:=platform_private.mobilerun_llm_waiting_slot(p_device,p_tenant,at_time);
  due_now:=delayed is not null;
 end if;$gate$);
 if strpos(d,'delayed:=')=0 then raise exception 'LINE513_WAIT_DRIFT';end if;
 d:=replace(d,'last_slot_at=case when due_now then date_trunc(''minute'',at_time,''UTC'')',
   'last_slot_at=case when due_now then coalesce(delayed,date_trunc(''minute'',at_time,''UTC''))');
 anchor:='if due_now and requested is null then';
 if strpos(d,anchor)=0 then raise exception 'LINE513_BIND_DRIFT';end if;
 execute replace(d,anchor,$bind$
  update platform_private.mobilerun_llm_hourly_policy p
   set reader_cycle=u.phone_cycle,reader_revision=p.revision,
    deferred_slot=null,deferred_revision=null,deferred_tenant=null,deferred_until=null
   from platform_private.mobilerun_reply_runtime u
   where p.singleton and p.enabled and u.singleton and u.cycle_managed and u.phone_cycle is not null
   and u.cycle_tenant=p_tenant and u.cycle_started_at>=at_time;
  if not found then raise no_data_found;end if;
  $bind$||anchor);
end $update$;

-- Search is not a delivery receipt. For a booking with no assigned LINE
-- reference use its own opaque UUID prefix, without fabricating relay events.
-- Existing ten-character references remain the only code for their booking.
do $projection$
declare d text; anchor text:='and e.reply_reference is not null),''{}''::jsonb);';
begin
 d:=pg_get_functiondef('platform_private.frontdesk_booking_json(text,uuid)'::regprocedure);
 if length(d)-length(replace(d,anchor,''))<>length(anchor) then raise exception 'LINE513_PROJECTION_DRIFT';end if;
 execute replace(d,anchor,$fallback$and e.reply_reference is not null),
   jsonb_build_object('bookingCode',left(replace(p_id::text,'-',''),10)));$fallback$);
end $projection$;

-- Both UUID range scans use existing indexes. Return no match on ambiguity
-- across either source; shared frontdesks still enter the target store ACL.
create function platform_private.mobilerun_desk_lookup_id(p_tenant uuid,p_code text)
returns uuid language plpgsql set search_path='' as $$
declare store text; result uuid;
begin
 if p_code is null or p_code!~'^[0-9a-f]{10}$' then return null;end if;
 select runtime_schema into store from platform_private.tenants where id=p_tenant
  and runtime_schema='business_'||replace(p_tenant::text,'-','');
 if store is null then return null;end if;
 execute format($lookup$
  select case when count(*)=1 then (array_agg(id))[1] end from (
   select e.booking_id as id from platform_private.mobilerun_dispatch_events e
   where e.tenant_id=$1 and e.event_kind='created' and e.reply_reference between $2 and $3
   union all
   select b.id from %I.bookings b where b.id between $2 and $3 and not exists(
    select 1 from platform_private.mobilerun_dispatch_events e where e.tenant_id=$1
     and e.booking_id=b.id and e.event_kind='created' and e.reply_reference is not null)
   limit 2
  ) candidates
 $lookup$,store) into result using p_tenant,(p_code||repeat('0',22))::uuid,(p_code||repeat('f',22))::uuid;
 return result;
end $$;
revoke all on function platform_private.mobilerun_desk_lookup_id(uuid,text)
 from public,anon,authenticated,service_role;

create or replace function public.platform_frontdesk_code_request(p_source uuid,p_actor text,p_channel_id text,p_issued_at timestamptz,
 p_slug text,p_action text,p_codes text[],p_scan uuid,p_body jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare tenant uuid:=p_source; lim integer; code text; bid uuid; v jsonb; row_data jsonb; hit uuid;
 rows jsonb:='[]'; visit uuid; ver timestamptz; merchant text; seen_batch uuid;
begin
 if p_slug is not null then select id into tenant from platform_private.tenants where slug=p_slug;end if;
 if tenant is null then raise exception 'FRONTDESK_UNAVAILABLE';end if;
 if p_action is null or p_action not in ('bookings','booking.update')
  or coalesce(cardinality(p_codes),0)=0 or array_ndims(p_codes)<>1
  or exists(select 1 from unnest(p_codes) u where coalesce(u,'')!~'^[0-9a-f]{10}$')
  or (select count(distinct u) from unnest(p_codes) u)<>cardinality(p_codes)
  or (p_action='booking.update' and (cardinality(p_codes)<>1 or p_body->>'status' is distinct from 'confirmed'))
  or (p_action='bookings' and p_scan is not null) then raise exception 'PLATFORM_INVALID_INPUT';end if;
 select t.name,coalesce(c.batch_limit,3) into strict merchant,lim from platform_private.tenants t
 left join platform_private.mobilerun_desk_settings c on c.tenant_id=t.id where t.id=tenant;
 foreach code in array p_codes loop
  bid:=platform_private.mobilerun_desk_lookup_id(tenant,code);
  if p_slug is null then
   v:=public.platform_frontdesk_request(p_source,p_actor,p_channel_id,p_issued_at,'bookings',jsonb_build_object('bookingId',coalesce(bid,gen_random_uuid())));
  else
   v:=public.platform_merchant_source_frontdesk_request(p_source,p_actor,p_channel_id,p_issued_at,p_slug,'bookings',jsonb_build_object('bookingId',coalesce(bid,gen_random_uuid())));
  end if;
  row_data:=v#>'{bookings,0}';
  -- Only a human lookup may include view-only matches. Unchanged
  -- transaction guards below still reject every non-pending write.
  if p_action='bookings' and bid is not null and jsonb_array_length(v->'bookings')=1
    and row_data->>'id'=bid::text and row_data->>'bookingCode'=code
    and row_data->>'status' in ('confirmed','cancelled','rejected','completed','no_show') then
   rows:=rows||jsonb_build_array(row_data||jsonb_build_object('codeReadOnly',true));
   continue;
  end if;
  if bid is null or jsonb_array_length(v->'bookings') is distinct from 1 or row_data->>'id' is distinct from bid::text
   or row_data->>'bookingCode' is distinct from code or row_data->>'status' is distinct from 'pending'
   or row_data->>'reviewKind' is distinct from 'new' or row_data->>'cancellationPending' is distinct from 'false'
   or row_data->>'editUnavailableReason' in ('started','cancellation') then
   if p_action='booking.update' then raise exception 'BOOKING_CONFLICT';end if;
   continue;
  end if;
  select i.scan_id,i.batch_id,j.booking_version into hit,visit,ver
  from platform_private.mobilerun_booking_relay_jobs j
  join platform_private.mobilerun_desk_items i on i.job_id=j.id and i.status='pending'
  join platform_private.mobilerun_desk_batches b on b.id=i.batch_id and b.tenant_id=j.tenant_id
  join platform_private.mobilerun_desk_runtime r on r.singleton and r.active=b.id and r.phase='owned'
  where j.tenant_id=tenant and j.booking_id=bid and b.status='running' and b.task_id is not null
    and b.submitted_at>clock_timestamp()-interval '5 minutes'
  for update of i,b nowait;
  if hit is not null and platform_private.mobilerun_desk_current(hit) then
   row_data:=row_data||jsonb_build_object('deskScan',visit);
   seen_batch:=visit;
  elsif p_scan is not null then raise exception 'BOOKING_CONFLICT';
  elsif hit is not null and p_action='bookings' then continue;
  end if;
  if p_action='bookings' then
   rows:=rows||jsonb_build_array(row_data);
   continue;
  end if;
  if p_body->>'bookingId' is distinct from bid::text or (hit is not null and p_scan is null) or
    (p_scan is not null and (p_scan is distinct from visit or ver is distinct from (p_body->>'expectedUpdatedAt')::timestamptz))
   then raise exception 'BOOKING_CONFLICT';end if;
  if p_slug is null then
   v:=public.platform_frontdesk_request(p_source,p_actor,p_channel_id,p_issued_at,'booking.update',p_body);
  else
   v:=public.platform_merchant_source_frontdesk_request(p_source,p_actor,p_channel_id,p_issued_at,p_slug,'booking.update',p_body);
  end if;
  if v#>>'{booking,id}' is distinct from bid::text or v#>>'{booking,status}' is distinct from 'confirmed' or v->>'alreadyApplied'='true'
   then raise exception 'BOOKING_CONFLICT';end if;
  if p_scan is not null then
   update platform_private.mobilerun_desk_items set status='confirmed',confirmed_at=clock_timestamp()
   where scan_id=hit and batch_id=p_scan and status='pending';
   if not found then raise exception 'BOOKING_CONFLICT';end if;
  end if;
  return v||jsonb_build_object('dispatchTenantId',tenant);
 end loop;
 if p_action<>'bookings' then raise exception 'BOOKING_CONFLICT';end if;
 -- Keep search distinct from list views and suppress unrelated entries
 -- when the input is part of an active automation batch.
 if seen_batch is not null then
  select coalesce(jsonb_agg(x),'[]') into rows from jsonb_array_elements(rows) x where x->>'deskScan'=seen_batch::text;
 end if;
 if jsonb_array_length(rows)>lim then raise exception 'FRONTDESK_CODE_LIMIT';end if;
 return jsonb_build_object('bookings',rows,'limit',lim,'merchant',merchant);
end $$;
revoke all on function public.platform_frontdesk_code_request(uuid,text,text,timestamptz,text,text,text[],uuid,jsonb)
 from public,anon,authenticated,service_role;
grant execute on function public.platform_frontdesk_code_request(uuid,text,text,timestamptz,text,text,text[],uuid,jsonb) to service_role;

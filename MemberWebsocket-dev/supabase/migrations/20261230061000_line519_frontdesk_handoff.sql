-- TEST only. A witnessed LINE reply schedules a frontdesk visit. Only
-- the authenticated frontdesk transaction writes bookings and notices.
create table platform_private.mobilerun_desk_settings(
 tenant_id uuid primary key references platform_private.tenants(id) on delete cascade,
 chat_name text, menu_label text, revision uuid not null default gen_random_uuid(),
 batch_limit integer not null default 3 check(batch_limit>0),
 check ((chat_name is null)=(menu_label is null))
);
create table platform_private.mobilerun_desk_batches(
 id uuid primary key default gen_random_uuid(), cycle uuid not null,
 tenant_id uuid not null references platform_private.tenants(id) on delete cascade,
 revision uuid, status text not null check(status in ('queued','submitting','running','closed')),
 task_id text unique, outcome text, created_at timestamptz not null default clock_timestamp(),
 expires_at timestamptz not null default clock_timestamp()+interval '20 minutes',
 submitted_at timestamptz, finished_at timestamptz,
 unique(tenant_id,cycle)
);
create index mobilerun_desk_queue on platform_private.mobilerun_desk_batches(created_at,id) where status='queued';
create table platform_private.mobilerun_desk_items(
 scan_id uuid primary key references platform_private.mobilerun_llm_backend_scans(id) on delete cascade,
 batch_id uuid not null references platform_private.mobilerun_desk_batches(id) on delete cascade,
 job_id uuid not null references platform_private.mobilerun_booking_relay_jobs(id) on delete cascade,
 status text not null check(status in ('pending','confirmed','skipped')),
 confirmed_at timestamptz, reason text
);
create unique index mobilerun_desk_once on platform_private.mobilerun_desk_items(job_id) where status in ('pending','confirmed');
create index mobilerun_desk_by_batch on platform_private.mobilerun_desk_items(batch_id);
create table platform_private.mobilerun_desk_runtime(
 singleton boolean primary key default true check(singleton), phase text not null default 'off'
 check(phase in ('off','starting','owned','stopping')),
 lease_id uuid, lease_until timestamptz, phase_at timestamptz not null default clock_timestamp(),
 active uuid references platform_private.mobilerun_desk_batches(id) on delete set null
);
insert into platform_private.mobilerun_desk_runtime default values;
alter table platform_private.mobilerun_desk_settings enable row level security;
alter table platform_private.mobilerun_desk_batches enable row level security;
alter table platform_private.mobilerun_desk_items enable row level security;
alter table platform_private.mobilerun_desk_runtime enable row level security;
revoke all on platform_private.mobilerun_desk_settings,platform_private.mobilerun_desk_batches,
 platform_private.mobilerun_desk_items,platform_private.mobilerun_desk_runtime from public,anon,authenticated,service_role;

create function platform_private.mobilerun_desk_view(p_tenant uuid) returns jsonb language sql stable set search_path='' as $$
 select jsonb_build_object('chat',s.chat_name,'menu',s.menu_label,'revision',s.revision,'limit',coalesce(s.batch_limit,3))
 from platform_private.tenants t left join platform_private.mobilerun_desk_settings s on s.tenant_id=t.id
 where t.id=p_tenant and t.features->'booking'='true'::jsonb
$$;
create function platform_private.mobilerun_save_desk(p_tenant uuid,p_chat text,p_menu text,p_revision uuid,p_limit integer)
returns jsonb language plpgsql set search_path='' as $$
declare old_revision uuid;
begin
 if coalesce(p_limit,0)<1 or (p_chat is null)<>(p_menu is null) or exists(
  select 1 from unnest(array[p_chat,p_menu]) x where length(x) not between 1 and 120
   or btrim(x)<>x or x~'[[:cntrl:]]|://|[\u2028\u2029\u202a-\u202e\u2066-\u2069]') then raise exception 'PLATFORM_INVALID_INPUT';end if;
 perform 1 from platform_private.tenants where id=p_tenant and features->'booking'='true'::jsonb for update;
 if not found then raise exception 'PLATFORM_INVALID_INPUT';end if;
 select revision into old_revision from platform_private.mobilerun_desk_settings where tenant_id=p_tenant for update;
 if old_revision is distinct from p_revision then raise exception 'RELAY_SETTINGS_CONFLICT';end if;
 insert into platform_private.mobilerun_desk_settings(tenant_id,chat_name,menu_label,batch_limit) values(p_tenant,p_chat,p_menu,p_limit)
 on conflict(tenant_id) do update set chat_name=excluded.chat_name,menu_label=excluded.menu_label,batch_limit=p_limit,revision=gen_random_uuid();
 return platform_private.mobilerun_desk_view(p_tenant);
end $$;
create function public.platform_mobilerun_desk_settings(p_actor text,p_tenant uuid,p_chat text,p_menu text,p_revision uuid,p_limit integer)
returns jsonb language plpgsql security definer set search_path='' as $$
begin
 perform platform_private.mobilerun_require_platform_root(p_actor);
 return platform_private.mobilerun_save_desk(p_tenant,p_chat,p_menu,p_revision,p_limit);
end $$;
revoke all on function platform_private.mobilerun_desk_view(uuid),platform_private.mobilerun_save_desk(uuid,text,text,uuid,integer),
 public.platform_mobilerun_desk_settings(text,uuid,text,text,uuid,integer) from public,anon,authenticated,service_role;
grant execute on function public.platform_mobilerun_desk_settings(text,uuid,text,text,uuid,integer) to service_role;

CREATE OR REPLACE FUNCTION public.platform_mobilerun_delivery_controls(p_actor text, p_tenant uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare quota jsonb;
begin
 quota:=public.platform_mobilerun_quota_settings(p_actor,p_tenant,'read',null,null);
 return jsonb_build_object('quota',quota,'forceAllRooms',platform_private.mobilerun_force_room_view(p_tenant),
 'desk',platform_private.mobilerun_desk_view(p_tenant),'llmHourly',public.platform_mobilerun_llm_hourly_settings(p_actor,'read',null,null));
end $function$;
revoke all on function public.platform_mobilerun_delivery_controls(text,uuid) from public,anon,authenticated;
grant execute on function public.platform_mobilerun_delivery_controls(text,uuid) to service_role;

-- Preserve the task, receipt, route and pending-version checks. Accumulate
-- independent three-quote reads from the same managed cycle up to the
-- merchant's limit. A later cycle may revisit skipped pending bookings.
CREATE OR REPLACE FUNCTION platform_private.mobilerun_llm_scan_finish(p_tenant uuid, p_lease uuid, p_device uuid, p_scan uuid, p_task text, p_intent text, p_reply_digest text, p_message_digest text, p_conversation_digest text DEFAULT NULL::text)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare s platform_private.mobilerun_llm_backend_scans; j platform_private.mobilerun_booking_relay_jobs;
 identity platform_private.mobilerun_llm_backend_route_identity; shop text; expected timestamptz; recipient text;
 cfg platform_private.mobilerun_desk_settings; enabled boolean; cycle_id uuid; batch uuid;
begin
 if coalesce(p_intent,'') not in ('confirmed','not_confirmed','uncertain') or
 coalesce(p_reply_digest,'')!~'^[a-f0-9]{64}$' or coalesce(p_task,'')!~'^[A-Za-z0-9-]{1,100}$' then return false;end if;
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 select * into strict s from platform_private.mobilerun_llm_backend_scans where id=p_scan and tenant_id=p_tenant
 and device_id=p_device and model_task_id=p_task and status='running' for update nowait;
 if s.reply_fingerprint<>sha256(convert_to(jsonb_build_array(s.id,p_reply_digest)::text,'UTF8'))
 or not coalesce(platform_private.mobilerun_llm_scan_current(s,p_lease),false) then return false;end if;
 if p_intent<>'confirmed' then
  update platform_private.mobilerun_llm_backend_scans set status='discarded' where id=s.id;
  return false;
 end if;
 select * into strict j from platform_private.mobilerun_booking_relay_jobs where id=s.job_id and tenant_id=p_tenant for share nowait;
 select * into strict identity from platform_private.mobilerun_llm_backend_route_identity where id=s.route_identity_id for share nowait;
 if not coalesce(platform_private.mobilerun_llm_source_verified(p_tenant,j.id,p_device,s.reference,identity.official_account_id,p_message_digest,p_conversation_digest),false)
 then return false;end if;
 select runtime_schema into strict shop from platform_private.tenants where id=p_tenant for share nowait;
 if shop is distinct from ('business_'||replace(p_tenant::text,'-','')) then return false;end if;
 execute format($sql$
  select b.updated_at,m.line_user_id from %1$I.bookings b join %1$I.members m on m.id=b.member_id
  where b.id=$1 and b.updated_at=$2 and b.status='pending' and b.confirmed_at is null and m.status='active'
  and b.contact_source='member' and left(b.request_id,5)='BOOK-' and b.receipt_submission_id is null
  and b.start_at>timezone('Asia/Taipei',clock_timestamp())
  for update of b for share of m nowait
 $sql$,shop) into expected,recipient using j.booking_id,j.booking_version;
 if expected is null or nullif(recipient,'') is null or s.expires_at<=clock_timestamp() then return false;end if;
 if s.room_scan_id is null or s.device_id<>'aa76b478-5d29-4ef0-81da-f5a2ec2f5dc2' or not exists(
  select 1 from platform_private.mobilerun_llm_backend_scans lead where lead.id=s.room_scan_id
   and lead.tenant_id=p_tenant and lead.device_id=s.device_id and lead.navigation_task_id is not null
 ) then return false;end if;
 select phone_cycle into strict cycle_id from platform_private.mobilerun_reply_runtime
 where singleton and cycle_managed and cycle_tenant=p_tenant and phone_cycle is not null for share nowait;
 select * into cfg from platform_private.mobilerun_desk_settings where tenant_id=p_tenant for share nowait;
 enabled:=cfg.chat_name is not null;
 insert into platform_private.mobilerun_desk_batches(cycle,tenant_id,revision,status,outcome,finished_at)
 values(cycle_id,p_tenant,cfg.revision,case when enabled then 'queued' else 'closed' end,
   case when not enabled then 'unconfigured' end,case when not enabled then clock_timestamp() end)
 on conflict(tenant_id,cycle) do nothing;
 select id into strict batch from platform_private.mobilerun_desk_batches
 where cycle=cycle_id and tenant_id=p_tenant and revision is not distinct from cfg.revision and (not enabled or status='queued')
 for update nowait;
 if enabled and (select count(*) from platform_private.mobilerun_desk_items where batch_id=batch and status='pending')>=cfg.batch_limit then
  enabled:=false;
 end if;
 insert into platform_private.mobilerun_desk_items(scan_id,batch_id,job_id,status,reason)
 values(s.id,batch,j.id,case when enabled then 'pending' else 'skipped' end,
   case when cfg.chat_name is null then 'unconfigured' when not enabled then 'limit' end)
 on conflict do nothing;
 if not found then return false;end if;
 update platform_private.mobilerun_llm_backend_scans set status=case when enabled then 'completed' else 'discarded' end where id=s.id;
 return enabled;
exception when no_data_found or too_many_rows or lock_not_available then return false;
end $function$;

create function platform_private.mobilerun_desk_pending() returns boolean language sql stable set search_path='' as $$
 select exists(select 1 from platform_private.mobilerun_desk_runtime where phase<>'off')
 or exists(select 1 from platform_private.mobilerun_desk_batches where status='queued')
$$;
revoke all on function platform_private.mobilerun_desk_pending() from public,anon,authenticated,service_role;

-- Keep the existing signed scheduler and projections. Abort on drift.
do $patch$
declare d text;needle text;
begin
 d:=pg_get_functiondef('platform_private.mobilerun_relay_tick_when_needed()'::regprocedure);
 needle:='and platform_private.mobilerun_llm_hourly_due(null,false) is null then';
 if strpos(d,needle)=0 then raise exception 'LINE519_TICK_DRIFT';end if;
 execute replace(d,needle,'and platform_private.mobilerun_llm_hourly_due(null,false) is null and not platform_private.mobilerun_desk_pending() then');
 d:=pg_get_functiondef('public.mobilerun_llm_room_worker(uuid,uuid,uuid,text,uuid,text,jsonb)'::regprocedure);
 needle:='return to_jsonb(platform_private.mobilerun_llm_finish_room(lead,p_lease,p_results));';
 if strpos(d,needle)=0 then raise exception 'LINE519_ROOM_DRIFT';end if;
 execute replace(d,needle,'return jsonb_build_object(''queued'',platform_private.mobilerun_llm_finish_room(lead,p_lease,p_results));');
 d:=pg_get_functiondef('platform_private.frontdesk_booking_json(text,uuid)'::regprocedure);
 needle:='return v;';
 if strpos(d,needle)=0 then raise exception 'LINE519_PROJECTION_DRIFT';end if;
 execute replace(d,needle,$projection$
  return v||coalesce((select jsonb_build_object('bookingCode',left(replace(e.reply_reference::text,'-',''),10))
   from platform_private.mobilerun_dispatch_events e join platform_private.tenants t on t.id=e.tenant_id
   where t.runtime_schema=p_schema and e.booking_id=p_id and e.event_kind='created' and e.reply_reference is not null),'{}'::jsonb);
 $projection$);
end $patch$;

-- Re-check original, current permission, route and version both before
-- waking Phone2 and immediately before the frontdesk transaction.
create function platform_private.mobilerun_desk_current(p_scan uuid) returns boolean language sql volatile set search_path='' as $$
 select exists(
  select 1 from platform_private.mobilerun_desk_items i
  join platform_private.mobilerun_desk_batches b on b.id=i.batch_id
  join platform_private.mobilerun_desk_settings c on c.tenant_id=b.tenant_id and c.revision=b.revision and c.chat_name is not null
  join platform_private.mobilerun_llm_backend_scans s on s.id=i.scan_id and s.tenant_id=b.tenant_id and s.job_id=i.job_id
  join platform_private.mobilerun_booking_relay_jobs j on j.id=i.job_id and j.tenant_id=b.tenant_id
  join platform_private.mobilerun_llm_backend_original_receipts r on r.job_id=j.id and r.reference=s.reference and r.route_identity_id=s.route_identity_id
  where i.scan_id=p_scan and s.device_id='aa76b478-5d29-4ef0-81da-f5a2ec2f5dc2' and s.status='completed' and s.model_task_id is not null
   and b.status<>'closed' and b.expires_at>clock_timestamp() and i.status='pending'
   and exists(select 1 from platform_private.tenants t join platform_private.frontdesk_staff f on f.tenant_id=t.id
    where t.id=b.tenant_id and t.module_line#>>'{booking,frontdesk,enabled}'='true'
     and f.login_channel_id=t.module_line#>>'{booking,frontdesk,loginChannelId}'
     and f.status='approved' and f.permission_mode='review' and f.oa_verified_at is not null)
   and r.sealed_at is not null and r.provider_task_id=j.provider_task_id and r.terminal_task_id=j.provider_task_id and r.expires_at>clock_timestamp()
   and platform_private.mobilerun_llm_source_current_route(j,s.device_id,null)=s.route_identity_id
   and platform_private.mobilerun_llm_configured_source_matches(s.reference,j.tenant_id,j.booking_id,j.destination_id,j.route_epoch,j.chat_name,j.booking_version)
   for share of c,s,j,r nowait)
$$;
create function platform_private.mobilerun_desk_close(p_batch uuid,p_reason text) returns void language plpgsql set search_path='' as $$
begin
 update platform_private.mobilerun_desk_batches set status='closed',outcome=p_reason,finished_at=clock_timestamp()
 where id=p_batch and status<>'closed';
 update platform_private.mobilerun_desk_items set status='skipped',reason=case when p_reason='confirmed' then 'unverified' else p_reason end
 where batch_id=p_batch and status='pending';
 update platform_private.mobilerun_desk_runtime set active=null where singleton and active=p_batch;
end $$;
revoke all on function platform_private.mobilerun_desk_current(uuid),platform_private.mobilerun_desk_close(uuid,text)
 from public,anon,authenticated,service_role;

-- The code is a search key only. Re-enter the local or shared frontdesk
-- ACL even for zero matches. A stale version, cancellation, collision or
-- revoked source can never be converted into a different booking.
create function public.platform_frontdesk_code_request(p_source uuid,p_actor text,p_channel_id text,p_issued_at timestamptz,
 p_slug text,p_action text,p_codes text[],p_scan uuid,p_body jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare tenant uuid:=p_source; lim integer; code text; bid uuid; v jsonb; row_data jsonb; hit uuid;
 rows jsonb:='[]'; visit uuid; ver timestamptz; merchant text; cnt int; seen_batch uuid;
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
  select count(*),(array_agg(e.booking_id))[1] into cnt,bid from platform_private.mobilerun_dispatch_events e
  where e.tenant_id=tenant and e.event_kind='created'
   and e.reply_reference between (code||repeat('0',22))::uuid and (code||repeat('f',22))::uuid;
  if cnt<>1 then bid:=null;end if;
  if p_slug is null then
   v:=public.platform_frontdesk_request(p_source,p_actor,p_channel_id,p_issued_at,'bookings',jsonb_build_object('bookingId',coalesce(bid,gen_random_uuid())));
  else
   v:=public.platform_merchant_source_frontdesk_request(p_source,p_actor,p_channel_id,p_issued_at,p_slug,'bookings',jsonb_build_object('bookingId',coalesce(bid,gen_random_uuid())));
  end if;
  row_data:=v#>'{bookings,0}';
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

-- A short renewable worker lease is separate from the managed boot.
-- Persist submission intent before POST. Never infer a booking's success
-- from a model status or submit again after an ambiguous transport result.
create function public.mobilerun_desk_worker(p_device uuid,p_action text,p_lease uuid default null,p_scan uuid default null,
 p_task text default null,p_reason text default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare r platform_private.mobilerun_desk_runtime; b platform_private.mobilerun_desk_batches;
 leased uuid; payload jsonb; entry uuid; elapsed integer;
begin
 if p_device is distinct from '5866182a-5645-41e3-b7c8-2f00391cfc25'::uuid then return null;end if;
 if p_action='acquire' and not platform_private.mobilerun_desk_pending() then return null;end if;
 select * into strict r from platform_private.mobilerun_desk_runtime where singleton for update nowait;
 if p_action='acquire' then
  if r.lease_until>clock_timestamp() then return null;end if;
  if r.phase='off' then
   -- A null first-device work result may just mean another tick holds
   -- its lease. Finish accumulating every group in the current boot.
   if exists(select 1 from platform_private.mobilerun_booking_relay_lanes l
    where l.phase in ('starting','owned','stopping') or l.lease_until>clock_timestamp()) then return null;end if;
   for entry in select id from platform_private.mobilerun_desk_batches where status='queued' for update nowait loop
    if not exists(select 1 from platform_private.mobilerun_desk_items i where i.batch_id=entry and i.status='pending'
     and platform_private.mobilerun_desk_current(i.scan_id)) then
     perform platform_private.mobilerun_desk_close(entry,'inactive');
    end if;
   end loop;
   if not platform_private.mobilerun_desk_pending() then return null;end if;
  end if;
  leased:=gen_random_uuid();
  update platform_private.mobilerun_desk_runtime set lease_id=leased,lease_until=clock_timestamp()+interval '45 seconds' where singleton;
  if r.active is not null then
   select * into strict b from platform_private.mobilerun_desk_batches where id=r.active;
   payload:=jsonb_build_object('scanId',b.id,'taskId',b.task_id,'expired',b.submitted_at<clock_timestamp()-interval '5 minutes');
  end if;
  elapsed:=floor(extract(epoch from clock_timestamp()-r.phase_at));
  return jsonb_build_object('lease',leased,'phase',r.phase,'seconds',elapsed,'active',payload);
 end if;
 if p_lease is null or p_lease is distinct from r.lease_id or r.lease_until<=clock_timestamp() then return null;end if;
 if p_action='release' then
  update platform_private.mobilerun_desk_runtime set lease_id=null,lease_until=null where singleton;
 elsif p_action='start' and r.phase='off' and exists(
   select 1 from platform_private.mobilerun_desk_batches b1 join platform_private.mobilerun_desk_items i on b1.id=i.batch_id
   where b1.status='queued' and platform_private.mobilerun_desk_current(i.scan_id)) then
  update platform_private.mobilerun_desk_runtime set phase='starting',phase_at=clock_timestamp() where singleton;
 elsif p_action='ready' and r.phase='starting' then
  update platform_private.mobilerun_desk_runtime set phase='owned',phase_at=clock_timestamp() where singleton;
 elsif p_action='next' and r.phase='owned' and r.active is null then
  for b in select * from platform_private.mobilerun_desk_batches where status='queued' order by created_at,id for update nowait loop
   update platform_private.mobilerun_desk_items i set status='skipped',reason='inactive'
    where i.batch_id=b.id and i.status='pending' and not platform_private.mobilerun_desk_current(i.scan_id);
   select jsonb_build_object('scanId',b.id,'merchant',t.name,'chat',c.chat_name,'menu',c.menu_label,
     'limit',c.batch_limit,'codes',jsonb_agg(left(replace(s.reference::text,'-',''),10) order by s.created_at,s.id))
   into payload from platform_private.mobilerun_desk_items i
   join platform_private.mobilerun_llm_backend_scans s on s.id=i.scan_id and s.tenant_id=b.tenant_id
   join platform_private.tenants t on t.id=s.tenant_id
   join platform_private.mobilerun_desk_settings c on c.tenant_id=t.id and c.revision=b.revision
   where i.batch_id=b.id and i.status='pending' group by t.name,c.chat_name,c.menu_label,c.batch_limit
   having count(*) between 1 and c.batch_limit;
   if payload is not null then return payload;end if;
   perform platform_private.mobilerun_desk_close(b.id,'inactive');
  end loop;
  return null;
 elsif p_action='submit' and r.phase='owned' and r.active is null and r.lease_until>clock_timestamp()+interval '20 seconds' then
  update platform_private.mobilerun_desk_batches x set status='submitting',submitted_at=clock_timestamp()
   where x.id=p_scan and x.status='queued' and x.expires_at>clock_timestamp()
    and (select bool_and(platform_private.mobilerun_desk_current(i.scan_id))
     from platform_private.mobilerun_desk_items i where i.batch_id=x.id and i.status='pending') is true;
  if not found then return 'false'::jsonb;end if;
  update platform_private.mobilerun_desk_runtime set active=p_scan where singleton;
 elsif p_action='bind' and r.active=p_scan and p_task~'^[A-Za-z0-9-]{1,100}$' then
  update platform_private.mobilerun_desk_batches set task_id=p_task,status='running'
   where id=p_scan and status='submitting' and task_id is null;
  return to_jsonb(found);
 elsif p_action='finish' and r.active=p_scan and p_reason in
   ('confirmed','partial','not_found','unavailable','login','menu','failed','unverified','timeout','missing_task','stopped') then
  select * into strict b from platform_private.mobilerun_desk_batches where id=p_scan for update nowait;
  if p_task is distinct from b.task_id then return 'false'::jsonb;end if;
  perform platform_private.mobilerun_desk_close(p_scan,case when p_reason='confirmed' and exists(
   select 1 from platform_private.mobilerun_desk_items where batch_id=p_scan and status='pending') then 'unverified' else p_reason end);
 elsif p_action='cancel' and r.active is null and p_reason in ('external_busy','startup','stopped','unavailable') then
  for entry in select id from platform_private.mobilerun_desk_batches where status='queued' for update nowait loop
   perform platform_private.mobilerun_desk_close(entry,p_reason);
  end loop;
 elsif p_action='stop' and r.active is null and r.phase in ('owned','starting','stopping')
  and (r.phase='stopping' or not exists(select 1 from platform_private.mobilerun_desk_batches where status='queued')) then
  update platform_private.mobilerun_desk_runtime set phase='stopping',phase_at=clock_timestamp() where singleton;
 elsif p_action='stopped' and r.active is null then
  update platform_private.mobilerun_desk_runtime set phase='off',phase_at=clock_timestamp() where singleton;
 else return 'false'::jsonb;
 end if;
 return 'true'::jsonb;
exception when lock_not_available then return null;
end $$;
revoke all on function public.mobilerun_desk_worker(uuid,text,uuid,uuid,text,text) from public,anon,authenticated,service_role;
grant execute on function public.mobilerun_desk_worker(uuid,text,uuid,uuid,text,text) to service_role;
create function public.platform_frontdesk_visit_pending(p_source uuid) returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from platform_private.mobilerun_desk_batches
  where tenant_id=p_source and status in ('submitting','running') and expires_at>now())
$$;
revoke all on function public.platform_frontdesk_visit_pending(uuid) from public,anon,authenticated,service_role;
grant execute on function public.platform_frontdesk_visit_pending(uuid) to service_role;
notify pgrst, 'reload schema';

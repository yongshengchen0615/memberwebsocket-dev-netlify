-- TEST only. Manual review crops are not native identities or confirmation
-- evidence. No automatic enablement, enqueue, message or booking mutation.
create table platform_private.mobilerun_manual_reply_evidence (
 operation_id uuid primary key,
 tenant_id uuid not null references platform_private.tenants(id) on delete cascade,
 job_id uuid not null,
 lease_id uuid not null unique,
 binding_sha256 bytea not null check(octet_length(binding_sha256)=32),
 observation_sha256 bytea check(octet_length(observation_sha256)=32),
 expires_ms bigint not null,
 frames jsonb check(frames is null or observation_sha256 is not null),
 unique(job_id,observation_sha256)
);
alter table platform_private.mobilerun_manual_reply_evidence enable row level security;
revoke all on platform_private.mobilerun_manual_reply_evidence from public,anon,authenticated,service_role;
create index mobilerun_manual_by_tenant on platform_private.mobilerun_manual_reply_evidence(tenant_id,expires_ms desc);
create index mobilerun_manual_expiry on platform_private.mobilerun_manual_reply_evidence(expires_ms) where frames is not null;

-- Expiry is enforced independently on each read. A bounded cleanup only
-- removes pixels. Expired operation and observation keys cannot be recycled.
create function platform_private.mobilerun_manual_reply_purge()
returns integer language sql set search_path='' as $$
 with expired as (
  select operation_id from platform_private.mobilerun_manual_reply_evidence
  where frames is not null and expires_ms<=floor(extract(epoch from statement_timestamp())*1000)::bigint
  order by expires_ms limit 100 for update skip locked
 ), cleaned as (
  update platform_private.mobilerun_manual_reply_evidence e set frames=null
  from expired x where e.operation_id=x.operation_id returning 1
 ) select count(*)::int from cleaned
$$;

-- No free-form text, metadata, URLs or partial frames. RGB24 uses exactly
-- four unpadded base64 characters per pixel. The trusted worker masks first.
create function platform_private.mobilerun_manual_reply_crop(p jsonb)
returns boolean language plpgsql immutable set search_path='' as $$
declare w integer; h integer;
begin
 if jsonb_typeof(p) is distinct from 'object' or jsonb_typeof(p->'width') is distinct from 'number'
  or jsonb_typeof(p->'height') is distinct from 'number' or jsonb_typeof(p->'rgb') is distinct from 'string'
  or p->>'width' !~ '^[1-9][0-9]{0,3}$' or p->>'height' !~ '^[1-9][0-9]{0,3}$'
 then return false;end if;
 w:=(p->>'width')::integer;h:=(p->>'height')::integer;
 return w<=8192 and h<=8192 and w*h<=160000 and octet_length(p->>'rgb')=w*h*4
  and p->>'rgb' ~ '^[A-Za-z0-9+/]+$' and p-'width'-'height'-'rgb'='{}'::jsonb;
end $$;

-- Return a transient delivery projection only to the trusted worker. Reuse
-- the private pending-booking fence without claiming native events. Historical
-- sent tasks, a displayed prefix alone or a recreated grant cannot authorize.
create function platform_private.mobilerun_manual_reply_scope(p_tenant uuid,p_job uuid,p_lease uuid)
returns jsonb language plpgsql set search_path='' as $$
declare
 item platform_private.mobilerun_reply_progress;
 j platform_private.mobilerun_booking_relay_jobs;
 room integer; shop text; low uuid; high uuid; locked boolean;
begin
 select * into j from platform_private.mobilerun_booking_relay_jobs
 where tenant_id=p_tenant and id=p_job and submission_reference is not null
  and provider_task_id is not null and pending_room_cancel is null for share nowait;
 if not found then return null;end if;
 select b.position,t.runtime_schema into room,shop
 from platform_private.mobilerun_destination_lists l
 join platform_private.mobilerun_destination_bindings b on b.list_id=l.id and b.active
 join platform_private.mobilerun_contact_grants g on g.tenant_id=l.tenant_id and g.destination_id=b.id
 join platform_private.tenants t on t.id=l.tenant_id
 join platform_private.mobilerun_booking_relay_lanes lane on lane.tenant_id=t.id
 join platform_private.mobilerun_route_modes m on m.tenant_id=t.id and m.mode='dedicated'
 where t.id=p_tenant and t.features->'booking'='true'::jsonb and b.id=j.destination_id
  and g.route_epoch=m.epoch and m.epoch=j.route_epoch and g.confirmed_revision=l.revision
  and g.confirmed_by is not null and g.booking_id is null
 for share of l,b,g,t,lane,m nowait;
 if not found then return null;end if;
 low:=rpad(replace(j.submission_code,'-',''),32,'0')::uuid;
 high:=rpad(replace(j.submission_code,'-',''),32,'f')::uuid;
 if (select count(*) from (select 1 from platform_private.mobilerun_dispatch_events
  where event_kind='created' and reply_reference is not null and reply_reference between low and high limit 2) matches)<>1
 then return null;end if;
 item.tenant_id:=p_tenant;item.booking_id:=j.booking_id;item.job_id:=j.id;item.lease_id:=p_lease;
 item.route_epoch:=j.route_epoch;item.destination_id:=j.destination_id;item.booking_version:=j.booking_version;
 item.provider_task_id:=j.provider_task_id;item.reply_reference:=j.submission_reference;item.status:='review';
 if not platform_private.mobilerun_reply_progress_valid(item,p_lease is not null) then return null;end if;
 -- The worker path has locked the booking already. Pin reads as well.
 if p_lease is null then
  execute format('select true from %I.bookings where id=$1 and updated_at=$2 and status=''pending'' for share nowait',shop)
   into locked using j.booking_id,j.booking_version;
  if locked is not true then return null;end if;
 end if;
 return jsonb_build_object('roomNumber',room,'scope',jsonb_build_object(
  'tenantId',p_tenant,'jobId',j.id,'bookingId',j.booking_id,'bookingVersion',j.booking_version,
  'routeEpoch',j.route_epoch,'destinationId',j.destination_id,'providerTaskId',j.provider_task_id,
  'chat',j.chat_name,'replyReference',j.submission_reference,'displayCode',j.submission_code,
  'bookingDate',j.submission_date,'startTime',j.submission_time,'messageSha256',j.submission_sha256));
end $$;

revoke all on function platform_private.mobilerun_manual_reply_purge(),
 platform_private.mobilerun_manual_reply_crop(jsonb),
 platform_private.mobilerun_manual_reply_scope(uuid,uuid,uuid) from public,anon,authenticated,service_role;

-- One service call per committed checkpoint. Never hold a transaction during
-- device I/O. An unacknowledged begin, claim or store cannot be replayed.
create function public.mobilerun_private_reply_evidence(
 p_action text,p_tenant uuid,p_actor text default null,p_job uuid default null,
 p_lease uuid default null,p_operation uuid default null,p_pair jsonb default null
) returns jsonb language plpgsql security definer set search_path='' set timezone='UTC' as $$
declare
 denied jsonb:=case when p_action in ('claim','store') then 'false'::jsonb end;
 context jsonb; projection jsonb; header jsonb; items jsonb:='[]'; current_row record;
 binding bytea; observation bytea; stamp bigint; acquired jsonb; token uuid;
begin
 if p_action='purge' and num_nonnulls(p_tenant,p_actor,p_job,p_lease,p_operation,p_pair)=0 then
  return to_jsonb(platform_private.mobilerun_manual_reply_purge());
 end if;
 if p_tenant is null or p_action is null or p_action not in ('begin','inspect','claim','store','read')
 then return denied;end if;
 if p_action='read' then
  if num_nonnulls(p_job,p_lease,p_pair)<>0 then return null;end if;
  begin perform platform_private.mobilerun_require_platform_root(p_actor);
  exception when raise_exception then return null;end;
 else
  if p_actor is not null or p_job is null or (p_action='inspect')<>(p_operation is null)
    or (p_action='begin')<>(p_lease is null) or (p_action in ('inspect','begin'))<>(p_pair is null)
  then return denied;end if;
  if p_pair is not null then
   if jsonb_typeof(p_pair->'observationSha256') is distinct from 'string'
    or p_pair->>'observationSha256' !~ '^[0-9a-f]{64}$' then return denied;end if;
   observation:=decode(p_pair->>'observationSha256','hex');
   if p_action='store' then
    if not platform_private.mobilerun_manual_reply_crop(p_pair->'first')
     or not platform_private.mobilerun_manual_reply_crop(p_pair->'second')
     or p_pair->'first'->>'rgb'=p_pair->'second'->>'rgb' then return denied;end if;
    if p_pair-'first'-'second'-'scope'-'observationSha256'<>'{}'::jsonb then return denied;end if;
   elsif p_pair-'scope'-'observationSha256'<>'{}'::jsonb then return denied;end if;
  end if;
 end if;
 if not pg_try_advisory_xact_lock(1936588913,1) then return denied;end if;
 -- One opaque list scope across current dedicated rooms. Bind every row
 -- to the exact consent set, including expiry, without persisting chat names.
 select jsonb_build_object('tenantId',p_tenant,
  'roomKey',encode(sha256(convert_to(epoch::text,'UTF8')),'hex'),
  'authorizationVersion',encode(sha256(convert_to(jsonb_agg(consent order by id)::text,'UTF8')),'hex'))
 into context from (
  select m.epoch,b.id,jsonb_build_array(l.revision,b.id,b.position,g.granted_at,g.expires_at,g.confirmed_by) consent
  from platform_private.mobilerun_route_modes m
  join platform_private.tenants t on t.id=m.tenant_id and t.status='active'
  join platform_private.mobilerun_booking_relay_lanes lane on lane.tenant_id=t.id and lane.enabled
  join platform_private.mobilerun_destination_lists l on l.tenant_id=t.id
  join platform_private.mobilerun_destination_bindings b on b.list_id=l.id and b.active
  join platform_private.mobilerun_contact_grants g on g.tenant_id=t.id and g.destination_id=b.id and g.route_epoch=m.epoch
  where t.id=p_tenant and m.mode='dedicated' and t.features->'booking'='true'::jsonb
   and (t.expires_at is null or t.expires_at>clock_timestamp()) and g.confirmed_revision=l.revision
   and g.confirmed_by is not null and g.booking_id is null and g.granted_at<=clock_timestamp() and g.expires_at>clock_timestamp()
  for share nowait
 ) grants group by epoch;
 if context is null then return denied;end if;
 stamp:=floor(extract(epoch from clock_timestamp())*1000)::bigint;
 if p_action='read' then
  for current_row in
   select e.operation_id,e.job_id,e.binding_sha256,e.expires_ms
   from platform_private.mobilerun_manual_reply_evidence e
   where e.tenant_id=p_tenant and e.expires_ms>stamp and e.frames is not null
    and (p_operation is null or e.operation_id=p_operation)
   order by e.expires_ms desc,e.operation_id limit 20 for share nowait
  loop
   projection:=platform_private.mobilerun_manual_reply_scope(p_tenant,current_row.job_id,null);
   if projection is null or sha256(convert_to((context||projection)::text,'UTF8'))<>current_row.binding_sha256
    or current_row.expires_ms<=extract(epoch from clock_timestamp())*1000 then continue;end if;
   header:=jsonb_build_object('operationId',current_row.operation_id,'roomNumber',projection->'roomNumber',
    'capturedAt',current_row.expires_ms-300000,'expiresAt',current_row.expires_ms,'missing',null);
   if p_operation is not null then
    return context||header||(select frames from platform_private.mobilerun_manual_reply_evidence
      where tenant_id=p_tenant and operation_id=p_operation);
   end if;
   items:=items||jsonb_build_array(header);
  end loop;
  if p_operation is not null then return null;end if;
  return context||jsonb_build_object('items',items);
 end if;

 -- Never transfer ownership or take priority over normal work. The regular
 -- stop fence also blocks unsettled reviews and active provider operations.
 if exists(select 1 from platform_private.mobilerun_booking_relay_jobs where status in ('queued','submitting','running'))
  or platform_private.mobilerun_relay_stop_blocked()
  or not exists(select 1 from platform_private.mobilerun_reply_runtime
    where singleton and phone_cycle is not null and cycle_managed and cycle_tenant=p_tenant)
  or not exists(select 1 from platform_private.mobilerun_booking_relay_lanes
    where tenant_id=p_tenant and enabled and phase='owned')
  or exists(select 1 from platform_private.mobilerun_booking_relay_lanes where tenant_id<>p_tenant
    and (phase<>'off' or lease_until>clock_timestamp())) then return denied;end if;
 projection:=platform_private.mobilerun_manual_reply_scope(p_tenant,p_job,p_lease);
 if projection is null then return denied;end if;
 binding:=sha256(convert_to((context||projection)::text,'UTF8'));
 if p_action='begin' then
  if exists(select 1 from platform_private.mobilerun_manual_reply_evidence where operation_id=p_operation)
    or (select count(*) from platform_private.mobilerun_manual_reply_evidence
        where tenant_id=p_tenant and expires_ms>stamp)>=20 then return null;end if;
  perform platform_private.mobilerun_manual_reply_purge();
  acquired:=public.mobilerun_relay_acquire_work(p_tenant);
  token:=(acquired->>'lease')::uuid;
  if token is null then return null;end if;
  if acquired->'replyRelevant' is distinct from 'false'::jsonb or
   platform_private.mobilerun_manual_reply_scope(p_tenant,p_job,token) is distinct from projection then
   raise sqlstate 'P0952'; -- roll back acquisition in this subtransaction
  end if;
  insert into platform_private.mobilerun_manual_reply_evidence(operation_id,tenant_id,job_id,lease_id,binding_sha256,expires_ms)
   values(p_operation,p_tenant,p_job,token,binding,stamp+45000);
  return to_jsonb(token);
 end if;
 select * into current_row from platform_private.mobilerun_manual_reply_evidence
  where lease_id=p_lease and tenant_id=p_tenant and job_id=p_job and binding_sha256=binding and expires_ms>stamp
  for update nowait;
 if not found then return denied;end if;
 if p_action='inspect' then return projection->'scope';end if;
 if p_operation<>current_row.operation_id or p_pair->'scope' is distinct from projection->'scope' then return denied;end if;
 if p_action='claim' then
  if current_row.observation_sha256 is not null then return denied;end if;
  if exists(select 1 from platform_private.mobilerun_manual_reply_evidence
   where job_id=p_job and observation_sha256=observation) then return to_jsonb('duplicate'::text);end if;
  update platform_private.mobilerun_manual_reply_evidence set observation_sha256=observation
   where operation_id=p_operation;
  return 'true'::jsonb;
 end if;
 if current_row.frames is not null or current_row.observation_sha256 is distinct from observation then return denied;end if;
 -- Only the first complete pair starts the five-minute review window.
 -- Never trust a device clock or refresh retention when a request is replayed.
 update platform_private.mobilerun_manual_reply_evidence set frames=p_pair-'scope'-'observationSha256',
  expires_ms=floor(extract(epoch from clock_timestamp())*1000)::bigint+300000
  where operation_id=p_operation;
 return 'true'::jsonb;
exception when sqlstate 'P0952' or unique_violation or lock_not_available then return denied;
end $$;
revoke all on function public.mobilerun_private_reply_evidence(text,uuid,text,uuid,uuid,uuid,jsonb)
 from public,anon,authenticated;
grant execute on function public.mobilerun_private_reply_evidence(text,uuid,text,uuid,uuid,uuid,jsonb) to service_role;
notify pgrst,'reload schema';

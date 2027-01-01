-- TEST #513. The two reads are separate, provider-bound tasks. Keep only
-- a room-scoped minute and digests, never message contents or contact data.
create table platform_private.mobilerun_line_messages(
 tenant_id uuid not null references platform_private.tenants(id) on delete cascade,
 room_key text not null, fingerprint text not null,
 message_at timestamp, observed_at timestamptz not null default clock_timestamp(),
 completed_at timestamptz, code_hashes text[], delivered text[] not null default '{}',
 primary key(tenant_id,room_key,fingerprint)
);
create index mobilerun_line_message_window on platform_private.mobilerun_line_messages(tenant_id,room_key,message_at);
create table platform_private.mobilerun_line_windows(
 batch_id uuid primary key references platform_private.mobilerun_llm_backend_scans(id) on delete cascade,
 tenant_id uuid not null references platform_private.tenants(id) on delete cascade,
 room_key text not null, cycle uuid not null, revision uuid not null,
 plan jsonb not null, discovery_task text unique, trace_task text unique,
 warm boolean not null default false
);
create index mobilerun_line_cycle on platform_private.mobilerun_line_windows(cycle) where warm;
alter table platform_private.mobilerun_line_messages enable row level security;
alter table platform_private.mobilerun_line_windows enable row level security;
revoke all on platform_private.mobilerun_line_messages,platform_private.mobilerun_line_windows
 from public,anon,authenticated,service_role;

-- Preserve every lease, grouping, split, original and receipt check.
do $copy$
declare d text:=pg_get_functiondef('public.mobilerun_llm_room_worker(uuid,uuid,uuid,text,uuid,text,jsonb)'::regprocedure);
begin
 if position('public.mobilerun_llm_room_worker(' in d)=0 or position('mobilerun_llm_finish_room' in d)=0 then
  raise exception 'LINE513_ROOM_DRIFT';end if;
 -- Page the existing ten-member proof format when the business limit is
 -- larger. A timed-out large page falls back to pairs, never an unbounded retry.
 if position('having count(*) in (2,3)' in d)=0 or position('select count(*)-1 into smaller' in d)=0
  then raise exception 'LINE513_TIMEOUT_DRIFT';end if;
 d:=replace(replace(d,'having count(*) in (2,3)','having count(*) between 2 and 10'),
  'select count(*)-1 into smaller','select least(2,count(*)-1) into smaller');
 execute replace(d,'public.mobilerun_llm_room_worker(','platform_private.mobilerun_llm_room_base(');
 d:=pg_get_functiondef('platform_private.mobilerun_llm_claim_room(uuid,uuid,uuid)'::regprocedure);
 if position('siblings integer:=2' in d)=0 then raise exception 'LINE513_GROUP_DRIFT';end if;
 execute replace(d,'siblings integer:=2',$page$siblings integer:=(
  select greatest(2,least(9,coalesce(max(batch_limit),3)-1))
   from platform_private.mobilerun_desk_settings where tenant_id=p_tenant)$page$);
end $copy$;
revoke all on function platform_private.mobilerun_llm_room_base(uuid,uuid,uuid,text,uuid,text,jsonb)
 from public,anon,authenticated,service_role;

create or replace function public.mobilerun_llm_room_worker(
 p_tenant uuid,p_lease uuid,p_device uuid,p_action text,p_batch uuid default null,
 p_task text default null,p_results jsonb default null
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
 w platform_private.mobilerun_line_windows; msg platform_private.mobilerun_line_messages;
 cfg platform_private.mobilerun_desk_settings;
 room jsonb; target uuid; active_cycle uuid; binding text; cutoff timestamp;
 oldest timestamp; since_at timestamp; stamp timestamp; cap integer; selection jsonb:='[]';
 entry jsonb; hits jsonb; proof jsonb; answer jsonb; approved jsonb:='[]';
 candidate text; fresh boolean:=false; accepted text[]; hashes text[];
begin
 if p_action is null or p_action not in ('take','scope','bind','discard','timeout','finish','detect','bind_trace','finish_trace') then
  return null;end if;
 if p_action in ('discard','timeout','bind','finish') then
  if p_action='finish' and exists(select 1 from platform_private.mobilerun_line_windows where batch_id=p_batch)
   then return null;end if;
  if p_action='bind' and exists(select 1 from platform_private.mobilerun_line_windows where discovery_task=p_task)
   then return null;end if;
  return platform_private.mobilerun_llm_room_base(p_tenant,p_lease,p_device,p_action,p_batch,p_task,p_results);
 end if;
 if p_action='take' and p_task is not null and p_task<>'signals-v1' then return null;end if;
 if p_action in ('take','scope') and p_results is not null or p_action='scope' and p_task is not null then return null;end if;
 room:=platform_private.mobilerun_llm_room_base(p_tenant,p_lease,p_device,
  case when p_action='take' then 'take' else 'scope' end,p_batch,null,null);
 if room is null or room->>'batchId' is null then return room;end if;
 target:=(room->>'batchId')::uuid;
 select phone_cycle into strict active_cycle from platform_private.mobilerun_reply_runtime
  where singleton and cycle_managed and cycle_tenant=p_tenant and phone_cycle is not null;
 select * into w from platform_private.mobilerun_line_windows where batch_id=target and tenant_id=p_tenant for update nowait;
 if not found and (p_action<>'take' or p_task is distinct from 'signals-v1' or room->>'navTaskId' is not null) then
  -- Tasks already bound under the previous version keep their exact prompt.
  if p_action in ('take','scope') then return room;end if;
  return null;
 end if;
 select * into cfg from platform_private.mobilerun_desk_settings where tenant_id=p_tenant and chat_name is not null
  and menu_label is not null for share nowait;
 if not found or (w.batch_id is not null and (w.revision<>cfg.revision or w.cycle<>active_cycle)) then
  perform platform_private.mobilerun_llm_room_base(p_tenant,p_lease,p_device,'discard',target,room->>'navTaskId',null);
  return null;
 end if;
 if w.batch_id is null then
  select encode(sha256(convert_to(jsonb_build_array(j.tenant_id,j.destination_id,j.route_epoch,j.chat_name,
   s.route_identity_id,s.device_id)::text,'UTF8')),'hex'),
   date_trunc('minute',s.created_at at time zone 'Asia/Taipei')
  into strict binding,cutoff from platform_private.mobilerun_llm_backend_scans s
   join platform_private.mobilerun_booking_relay_jobs j on j.id=s.job_id and j.tenant_id=s.tenant_id where s.id=target;
  -- Include the complete boundary minute and never advance over unresolved messages.
  select case when bool_or(m.completed_at is null and m.message_at is null) then null
    else coalesce(min(m.message_at) filter(where m.completed_at is null),max(m.message_at)) end
   into since_at from platform_private.mobilerun_line_messages m
   where m.tenant_id=p_tenant and m.room_key=binding and (m.message_at is null or m.message_at<=cutoff);
  select cfg.batch_limit-count(*)::int into cap from platform_private.mobilerun_desk_batches b
   join platform_private.mobilerun_desk_items i on i.batch_id=b.id and i.status in ('pending','confirmed')
   where b.tenant_id=p_tenant and b.cycle=active_cycle;
  if cap<1 then
   perform platform_private.mobilerun_llm_room_base(p_tenant,p_lease,p_device,'discard',target,null,null);
   return null;
  end if;
  insert into platform_private.mobilerun_line_windows(batch_id,tenant_id,room_key,cycle,revision,plan)
   values(target,p_tenant,binding,active_cycle,cfg.revision,
    jsonb_build_object('asOf',to_char(cutoff,'YYYY-MM-DD HH24:MI'),'since',to_char(since_at,'YYYY-MM-DD HH24:MI'),
     'limit',cfg.batch_limit,'available',cap,'targets','[]'::jsonb)) returning * into w;
 end if;
 if p_action in ('take','scope') then
  return room||jsonb_build_object('timeline',w.plan,'reserved',w.discovery_task is not null and w.trace_task is null);
 end if;
 if p_task is null or p_task is distinct from room->>'navTaskId' or
  not exists(select 1 from jsonb_array_elements(room->'items') item where item->>'source' is not null)
 then return null;end if;
 if p_action='detect' then
  if w.discovery_task is not null or jsonb_typeof(p_results) is distinct from 'array'
   or jsonb_array_length(p_results) not between 1 and 20 then return null;end if;
  select date_trunc('minute',min(j.created_at) at time zone 'Asia/Taipei') into oldest
   from platform_private.mobilerun_llm_backend_scans s join platform_private.mobilerun_booking_relay_jobs j on j.id=s.job_id
   where s.room_scan_id=target and s.tenant_id=p_tenant;
  for entry in select value from jsonb_array_elements(p_results) loop
   if jsonb_typeof(entry)<>'object' or not (entry ?& array['key','body','at','kind','ordinal'])
    or entry-array['key','body','at','kind','ordinal']<>'{}'::jsonb
    or coalesce(entry->>'key','')!~'^[0-9a-f]{64}$' or coalesce(entry->>'body','')!~'^[0-9a-f]{64}$'
    or coalesce(entry->>'kind','') not in ('quote','plain') or coalesce(entry->>'ordinal','')!~'^([1-9]|1[0-9]|20)$'
    or jsonb_typeof(entry->'at')<>'string' or entry->>'at'!~'^($|20[0-9]{2}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2})$'
    or entry->>'key'<>encode(sha256(convert_to(replace(jsonb_build_array('line-message-v1',entry->>'kind',
     entry->>'at',entry->'ordinal',entry->>'body')::text,', ',','),'UTF8')),'hex') then continue;end if;
   stamp:=nullif(entry->>'at','')::timestamp;
   if stamp<oldest or stamp>(w.plan->>'asOf')::timestamp or selection @> jsonb_build_array(entry) then continue;end if;
   insert into platform_private.mobilerun_line_messages(tenant_id,room_key,fingerprint,message_at)
    values(p_tenant,w.room_key,entry->>'key',stamp) on conflict do nothing;
   fresh:=fresh or found;
   if exists(select 1 from platform_private.mobilerun_line_messages m where m.tenant_id=p_tenant and m.room_key=w.room_key
     and m.fingerprint=entry->>'key' and m.completed_at is null) then selection:=selection||jsonb_build_array(entry);end if;
  end loop;
  update platform_private.mobilerun_line_windows set discovery_task=p_task,warm=fresh,
   plan=plan||jsonb_build_object('targets',selection) where batch_id=target returning * into w;
  return w.plan||jsonb_build_object('warm',fresh);
 end if;
 if p_action='bind_trace' then
  candidate:=p_results->>'task';
  if w.discovery_task is distinct from p_task or w.trace_task is not null or jsonb_array_length(w.plan->'targets')=0
   or candidate is null or candidate!~'^[A-Za-z0-9-]{1,100}$'
   or exists(select 1 from platform_private.mobilerun_llm_backend_scans where navigation_task_id=candidate or model_task_id=candidate)
   or exists(select 1 from platform_private.mobilerun_line_windows where discovery_task=candidate) then return null;end if;
  update platform_private.mobilerun_line_windows set trace_task=candidate where batch_id=target;
  -- A fresh, bounded navigation deadline, never beyond the original grant.
  update platform_private.mobilerun_llm_backend_scans s
   set navigation_task_id=case when s.id=target then candidate else s.navigation_task_id end,
    webhook_seen=false,expires_at=least(r.expires_at,clock_timestamp()+interval '3 minutes')
   from platform_private.mobilerun_llm_backend_original_receipts r
   where s.room_scan_id=target and s.tenant_id=p_tenant and s.device_id=p_device and s.job_id=r.job_id
    and s.status in ('claimed','navigating') and s.expires_at>clock_timestamp();
  if not exists(select 1 from platform_private.mobilerun_llm_backend_scans where id=target and navigation_task_id=candidate)
   then raise no_data_found;end if;
  return 'true'::jsonb;
 end if;
 -- A proof for one original cannot admit the adjacent booking. Freeze the
 -- first traced set per message, even if the next room group has other jobs.
 if w.trace_task is distinct from p_task or jsonb_typeof(p_results->'proofs') is distinct from 'array'
  or jsonb_typeof(p_results->'groups') is distinct from 'array'
  or jsonb_array_length(p_results->'groups') not between 1 and 20
  or jsonb_array_length(p_results->'proofs') not between 1 and least(10,(w.plan->>'available')::int)
 then return null;end if;
 for entry in select value from jsonb_array_elements(p_results->'groups') loop
  if jsonb_typeof(entry->'hashes') is distinct from 'array' or
   jsonb_array_length(entry->'hashes') not between 1 and (w.plan->>'limit')::int then continue;end if;
  select value into hits from jsonb_array_elements(w.plan->'targets') where value->>'key'=entry->>'key';
  if hits is null or (hits->>'kind'='quote' and jsonb_array_length(entry->'hashes')<>1) then continue;end if;
  select array_agg(distinct x) into hashes from jsonb_array_elements_text(entry->'hashes') x where x~'^[a-f0-9]{64}$';
  if coalesce(cardinality(hashes),0)<>jsonb_array_length(entry->'hashes') then continue;end if;
  update platform_private.mobilerun_line_messages m set code_hashes=coalesce(m.code_hashes,hashes)
   where m.tenant_id=p_tenant and m.room_key=w.room_key and m.fingerprint=entry->>'key'
   and m.completed_at is null returning * into msg;
  if not found then continue;end if;
  for proof in select value from jsonb_array_elements(p_results->'proofs')
   where value->>'signal'=msg.fingerprint and value->>'replySha256'=hits->>'body' and value->>'intent'='confirmed'
  loop
   select encode(sha256(convert_to(left(replace(s.reference::text,'-',''),10),'UTF8')),'hex')
    into candidate from platform_private.mobilerun_llm_backend_scans s
    join platform_private.mobilerun_booking_relay_jobs j on j.id=s.job_id and j.tenant_id=s.tenant_id
    where s.room_scan_id=target and s.id::text=proof->>'scanId' and s.tenant_id=p_tenant
    and (msg.message_at is null or msg.message_at>=date_trunc('minute',j.created_at at time zone 'Asia/Taipei'));
   if candidate=any(hashes) and candidate=any(msg.code_hashes) and not candidate=any(msg.delivered) then
    approved:=approved||jsonb_build_array(proof-'signal');
   end if;
  end loop;
 end loop;
 answer:=platform_private.mobilerun_llm_room_base(p_tenant,p_lease,p_device,'finish',target,p_task,approved);
 if answer is null then raise no_data_found;end if;
 -- Only durable, authenticated handoffs advance the message cursor. Partial
 -- reads retain the unmatched codes for other source groups or a later run.
  select array_agg(distinct encode(sha256(convert_to(left(replace(s.reference::text,'-',''),10),'UTF8')),'hex'))
   into accepted from platform_private.mobilerun_desk_items i
   join platform_private.mobilerun_llm_backend_scans s on s.id=i.scan_id
   where s.tenant_id=p_tenant and s.room_scan_id=target and i.status='pending';
 if accepted is null then return answer;end if;
 for entry in select value from jsonb_array_elements(w.plan->'targets') loop
  update platform_private.mobilerun_line_messages m
   set delivered=array(select distinct h from unnest(m.delivered||accepted) h where h=any(m.code_hashes)),
       completed_at=case when m.code_hashes<@(m.delivered||accepted) then clock_timestamp() end
   where m.tenant_id=p_tenant and m.room_key=w.room_key and m.fingerprint=entry->>'key'
    and m.completed_at is null and m.code_hashes is not null;
 end loop;
 return answer;
exception when no_data_found or too_many_rows or lock_not_available or unique_violation or invalid_datetime_format or datetime_field_overflow then return null;
end $$;
revoke all on function public.mobilerun_llm_room_worker(uuid,uuid,uuid,text,uuid,text,jsonb)
 from public,anon,authenticated,service_role;
grant execute on function public.mobilerun_llm_room_worker(uuid,uuid,uuid,text,uuid,text,jsonb) to service_role;

-- Standby is read-only and is granted only while an authenticated discovery
-- is actively looking for originals on the same managed reader cycle.
create function platform_private.mobilerun_desk_signal_live(p_reader uuid)
returns boolean language sql volatile set search_path='' as $$
 select exists(
  select 1 from platform_private.mobilerun_reply_runtime u
  join platform_private.mobilerun_line_windows w on w.cycle=u.phone_cycle and w.tenant_id=u.cycle_tenant and w.warm
  join platform_private.mobilerun_llm_backend_scans s on s.id=w.batch_id and s.tenant_id=w.tenant_id
   and s.device_id='aa76b478-5d29-4ef0-81da-f5a2ec2f5dc2' and s.status='navigating'
   and s.navigation_task_id=coalesce(w.trace_task,w.discovery_task) and s.expires_at>clock_timestamp()
  join platform_private.mobilerun_booking_relay_lanes l on l.tenant_id=w.tenant_id and l.enabled and l.phase='owned'
  join platform_private.mobilerun_desk_settings c on c.tenant_id=l.tenant_id and c.revision=w.revision
   and c.chat_name is not null and c.menu_label is not null
  join platform_private.tenants t on t.id=l.tenant_id and t.status='active' and t.features->>'booking'='true'
   and (t.expires_at is null or t.expires_at>clock_timestamp())
  where u.singleton and u.cycle_managed and t.module_line#>>'{booking,frontdesk,enabled}'='true'
   and exists(select 1 from platform_private.frontdesk_staff f where f.tenant_id=t.id
    and f.login_channel_id=t.module_line#>>'{booking,frontdesk,loginChannelId}'
    and f.status='approved' and f.permission_mode='review' and f.oa_verified_at is not null)
   and (p_reader is null or (l.lease_id=p_reader and l.lease_until>clock_timestamp()))
   and exists(select 1 from platform_private.mobilerun_llm_backend_scans a
    join platform_private.mobilerun_booking_relay_jobs j on j.id=a.job_id and j.tenant_id=a.tenant_id
    where a.room_scan_id=w.batch_id and a.tenant_id=w.tenant_id and a.device_id=s.device_id
    and a.expires_at>clock_timestamp() and a.status in ('claimed','navigating')
    and platform_private.mobilerun_llm_source_current_route(j,a.device_id,null)=a.route_identity_id
    and platform_private.mobilerun_llm_configured_source_matches(a.reference,a.tenant_id,j.booking_id,
     j.destination_id,j.route_epoch,j.chat_name,j.booking_version))
 )
$$;
revoke all on function platform_private.mobilerun_desk_signal_live(uuid) from public,anon,authenticated,service_role;

alter table platform_private.mobilerun_desk_runtime
 add column standby_at timestamptz, add column standby_task text, add column standby_done boolean not null default false;
do $desk$
declare d text; needle text;
begin
 d:=pg_get_functiondef('public.mobilerun_desk_worker(uuid,text,uuid,uuid,text,text)'::regprocedure);
 if position('scheduled_acquire' in d)=0 or position('mobilerun_desk_timer_live' in d)=0 then
  raise exception 'LINE513_DESK_SIGNAL_DRIFT';end if;
 d:=replace(replace(replace(d,'scheduled_acquire','signal_acquire'),'scheduled_start','signal_start'),
  'mobilerun_desk_timer_live','mobilerun_desk_signal_live');
 needle:='''seconds'',elapsed,''active'',payload';
 if position(needle in d)=0 then raise exception 'LINE513_DESK_STATE_DRIFT';end if;
 d:=replace(d,needle,needle||$fields$,
   'prewarm',r.standby_at is null and r.phase in ('starting','owned') and platform_private.mobilerun_desk_signal_live(null),
   'standby',case when r.standby_at is not null and not r.standby_done then jsonb_build_object(
     'taskId',r.standby_task,'expired',r.standby_at<clock_timestamp()-interval '150 seconds') end$fields$);
 needle:='if p_action=''signal_start'' then';
 if position(needle in d)=0 then raise exception 'LINE513_DESK_ACTION_DRIFT';end if;
 d:=replace(d,needle,$standby$
 if p_action='standby' then
  if r.active is not null or r.phase<>'owned' or r.standby_at is not null
    or r.lease_until<=clock_timestamp()+interval '20 seconds'
    or not platform_private.mobilerun_desk_signal_live(null) then return null;end if;
  select jsonb_build_object('merchant',t.name,'chat',c.chat_name,'menu',c.menu_label) into strict payload
    from platform_private.mobilerun_reply_runtime u
    join platform_private.tenants t on t.id=u.cycle_tenant
    join platform_private.mobilerun_desk_settings c on c.tenant_id=t.id
    where u.singleton and u.cycle_managed;
  update platform_private.mobilerun_desk_runtime set standby_at=clock_timestamp() where singleton;
  return payload;
 elsif p_action='bind_standby' then
  if r.phase<>'owned' or r.active is not null or r.standby_at is null or r.standby_task is not null
    or r.standby_done or coalesce(p_task,'')!~'^[0-9A-Za-z-]{1,100}$' then return null;end if;
  update platform_private.mobilerun_desk_runtime set standby_task=p_task where singleton;
  return 'true'::jsonb;
 elsif p_action='clear_standby' then
  if r.phase<>'owned' or r.standby_at is null or r.standby_done or p_task is distinct from r.standby_task
    or (p_task is null and r.standby_at>clock_timestamp()-interval '150 seconds') then return null;end if;
  update platform_private.mobilerun_desk_runtime set standby_done=true where singleton;
  return 'true'::jsonb;
 end if;
 if p_action in ('next','submit') and r.standby_at is not null and not r.standby_done then return null;end if;
 $standby$||needle);
 needle:='set phase=''off'',phase_at=clock_timestamp() where singleton';
 if position(needle in d)=0 then raise exception 'LINE513_DESK_OFF_DRIFT';end if;
 execute replace(d,needle,'set phase=''off'',phase_at=clock_timestamp(),standby_at=null,standby_task=null,standby_done=false where singleton');
end $desk$;
notify pgrst,'reload schema';

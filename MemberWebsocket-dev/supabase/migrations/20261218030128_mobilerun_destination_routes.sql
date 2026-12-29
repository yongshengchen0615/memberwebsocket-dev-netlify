-- TEST only. Keep configuration private until a platform-root-authorized
-- endpoint and the leased dispatch check are installed.
create table platform_private.mobilerun_destination_lists (
 id uuid primary key default gen_random_uuid(),
 tenant_id uuid references platform_private.tenants(id) on delete cascade,
 revision uuid,
 unique nulls not distinct(tenant_id)
);
create table platform_private.mobilerun_destination_bindings (
 id uuid primary key default gen_random_uuid(),
 list_id uuid not null references platform_private.mobilerun_destination_lists(id) on delete cascade,
 chat_name text collate "C" not null,
 position smallint not null check(position between 1 and 20),
 active boolean not null default true,
 check (char_length(chat_name) between 1 and 120)
);
create unique index mobilerun_destination_active_title
 on platform_private.mobilerun_destination_bindings(list_id,chat_name) where active;
create table platform_private.mobilerun_route_modes (
 tenant_id uuid primary key references platform_private.tenants(id) on delete cascade,
 mode text not null default 'off' check(mode in ('off','dedicated','shared')),
 epoch uuid
);
alter table platform_private.mobilerun_destination_lists enable row level security;
alter table platform_private.mobilerun_destination_bindings enable row level security;
alter table platform_private.mobilerun_route_modes enable row level security;
revoke all on platform_private.mobilerun_destination_lists,platform_private.mobilerun_destination_bindings,
 platform_private.mobilerun_route_modes from public,anon,authenticated,service_role;

create function platform_private.mobilerun_save_destination_list(p_tenant uuid,p_expected uuid,p_names text[])
returns uuid language plpgsql set search_path='' as $$
declare list platform_private.mobilerun_destination_lists%rowtype; next_revision uuid;
begin
 if p_names is null or coalesce(array_ndims(p_names),1)<>1 or cardinality(p_names)>20
   or exists(select 1 from unnest(p_names) n
      where n is null or char_length(n) not between 1 and 120 or n<>btrim(n)
        or n ~ '^[[:space:]]|[[:space:]]$|[[:cntrl:]]'
        or translate(n,U&'\2028\2029\202A\202B\202C\202D\202E\2066\2067\2068\2069','')<>n)
   or (select count(distinct n collate "C") from unnest(p_names) n)<>cardinality(p_names) then
  raise exception 'RELAY_DESTINATIONS_INVALID';
 end if;

 insert into platform_private.mobilerun_destination_lists(tenant_id) values(p_tenant)
 on conflict(tenant_id) do nothing;
 select * into strict list from platform_private.mobilerun_destination_lists
 where tenant_id is not distinct from p_tenant for update;
 if list.revision is distinct from p_expected then raise exception 'RELAY_CONFIG_CONFLICT';end if;

 -- A re-added exact name receives a new binding ID; it cannot inherit
 -- any earlier queued event. Keep IDs and order for unchanged audiences.
 update platform_private.mobilerun_destination_bindings
 set active=false where list_id=list.id and active and not(chat_name=any(p_names));
 insert into platform_private.mobilerun_destination_bindings(list_id,chat_name,position)
 select list.id, n.name, n.pos::smallint from unnest(p_names) with ordinality n(name,pos)
 on conflict(list_id,chat_name) where active do update set position=excluded.position
 where platform_private.mobilerun_destination_bindings.position<>excluded.position;
 update platform_private.mobilerun_destination_lists set revision=gen_random_uuid()
 where id=list.id returning revision into next_revision;
 return next_revision;
end $$;

create function platform_private.mobilerun_save_route_mode(p_tenant uuid,p_expected uuid,p_mode text)
returns uuid language plpgsql set search_path='' as $$
declare existing platform_private.mobilerun_route_modes%rowtype; next_epoch uuid;
begin
 if p_tenant is null or p_mode is null or p_mode not in ('off','dedicated','shared') then
  raise exception 'RELAY_ROUTE_INVALID';
 end if;
 insert into platform_private.mobilerun_route_modes(tenant_id) values(p_tenant)
 on conflict(tenant_id) do nothing;
 select * into strict existing from platform_private.mobilerun_route_modes
 where tenant_id=p_tenant for update;
 if existing.epoch is distinct from p_expected then raise exception 'RELAY_CONFIG_CONFLICT';end if;
 if existing.epoch is not null and existing.mode=p_mode then return existing.epoch;end if;
 update platform_private.mobilerun_route_modes set mode=p_mode,epoch=gen_random_uuid()
 where tenant_id=p_tenant returning epoch into next_epoch;
 return next_epoch;
end $$;

create function platform_private.mobilerun_destination_targets(p_tenant uuid)
returns table(destination_id uuid,chat_name text,route_epoch uuid,route_mode text)
language sql stable set search_path='' as $$
 select d.id,d.chat_name,m.epoch,m.mode
 from platform_private.mobilerun_route_modes m
 join platform_private.mobilerun_destination_lists l
   on (m.mode='dedicated' and l.tenant_id=m.tenant_id)
   or (m.mode='shared' and l.tenant_id is null)
 join platform_private.mobilerun_destination_bindings d on d.list_id=l.id and d.active
 where m.tenant_id=p_tenant and m.epoch is not null
 order by d.position,d.id
$$;

create function platform_private.mobilerun_destination_is_current(p_tenant uuid,p_epoch uuid,p_destination uuid)
returns boolean language sql stable set search_path='' as $$
 select exists(select 1 from platform_private.mobilerun_destination_targets(p_tenant) d
  where d.route_epoch=p_epoch and d.destination_id=p_destination)
$$;

revoke all on function platform_private.mobilerun_save_destination_list(uuid,uuid,text[]),
 platform_private.mobilerun_save_route_mode(uuid,uuid,text),
 platform_private.mobilerun_destination_targets(uuid),
 platform_private.mobilerun_destination_is_current(uuid,uuid,uuid)
 from public,anon,authenticated,service_role;

-- A small event receipt makes duplicate audit delivery harmless even when
-- there were zero eligible rooms at commit. It contains no message data.
create table platform_private.mobilerun_dispatch_events (
 tenant_id uuid not null references platform_private.mobilerun_booking_relay_lanes(tenant_id) on delete cascade,
 booking_id uuid not null,
 event_kind text not null check(event_kind in ('created','cancelled')),
 recorded_at timestamptz not null default clock_timestamp(),
 primary key(tenant_id,booking_id,event_kind)
);
alter table platform_private.mobilerun_dispatch_events enable row level security;
revoke all on platform_private.mobilerun_dispatch_events from public,anon,authenticated,service_role;

alter table platform_private.mobilerun_booking_relay_jobs
 add column destination_id uuid references platform_private.mobilerun_destination_bindings(id),
 add column chat_name text collate "C",
 add column route_epoch uuid,
 add column route_mode text check(route_mode in ('dedicated','shared')),
 add column failure_reason text check(failure_reason in ('chat_not_found','chat_ambiguous','login_required','uncertain','route_revoked')),
 add constraint mobilerun_job_destination_snapshot check(
  (destination_id is null and chat_name is null and route_epoch is null and route_mode is null) or
  (destination_id is not null and chat_name is not null and route_epoch is not null and route_mode is not null and not acceptance_only)
 );
do $constraint$
declare legacy_name name;
begin
 select conname into strict legacy_name from pg_catalog.pg_constraint
 where conrelid='platform_private.mobilerun_booking_relay_jobs'::regclass and contype='u'
 and pg_catalog.pg_get_constraintdef(oid)='UNIQUE (tenant_id, booking_id, event_kind)';
 execute format('alter table platform_private.mobilerun_booking_relay_jobs drop constraint %I',legacy_name);
end
$constraint$;
alter table platform_private.mobilerun_booking_relay_jobs
 add constraint mobilerun_event_destination_once unique nulls not distinct(tenant_id,booking_id,event_kind,destination_id);

create or replace function platform_private.mobilerun_relay_enqueue(p_tenant uuid,p_booking uuid,p_version timestamptz,p_kind text default 'created')
returns boolean language plpgsql set search_path='' as $$
declare v_count integer;
begin
 perform 1 from platform_private.mobilerun_booking_relay_lanes
 where tenant_id=p_tenant and enabled for update;
 if not found then return false;end if;
 -- This compatibility helper is for an unmigrated legacy route only.
 if exists(select 1 from platform_private.mobilerun_route_modes where tenant_id=p_tenant)
 or exists(select 1 from platform_private.mobilerun_dispatch_events
  where tenant_id=p_tenant and booking_id=p_booking and event_kind=p_kind) then return false;end if;
 insert into platform_private.mobilerun_booking_relay_jobs(tenant_id,booking_id,booking_version,event_kind)
 values(p_tenant,p_booking,p_version,p_kind) on conflict do nothing;
 get diagnostics v_count=row_count;
 if v_count=1 then
  update platform_private.mobilerun_booking_relay_lanes set idle_since=null where tenant_id=p_tenant;
 end if;
 return v_count=1;
end $$;

create function platform_private.mobilerun_relay_enqueue_snapshot(
 p_tenant uuid,p_booking uuid,p_version timestamptz,p_kind text,p_payload jsonb,p_acceptance boolean
) returns boolean language plpgsql set search_path='' as $$
declare configured boolean; v_count integer;
begin
 if p_kind is null or p_kind not in ('created','cancelled') or p_payload is null
  or jsonb_typeof(p_payload)<>'object' or p_acceptance is null then return false;end if;

 -- One lane lock fences enqueue/stop and prevents racing event duplicates.
 perform 1 from platform_private.mobilerun_booking_relay_lanes
 where tenant_id=p_tenant and enabled for update;
 if not found then return false;end if;
 select exists(select 1 from platform_private.mobilerun_route_modes where tenant_id=p_tenant) into configured;
 if configured and p_acceptance then return false;end if;
 if exists(select 1 from platform_private.mobilerun_booking_relay_jobs
  where tenant_id=p_tenant and booking_id=p_booking and event_kind=p_kind) then return false;end if;
 insert into platform_private.mobilerun_dispatch_events(tenant_id,booking_id,event_kind)
 values(p_tenant,p_booking,p_kind) on conflict do nothing;
 if not found then return false;end if;

 if configured then
  insert into platform_private.mobilerun_booking_relay_jobs(tenant_id,booking_id,booking_version,event_kind,
   event_payload,destination_id,chat_name,route_epoch,route_mode)
  select p_tenant,p_booking,p_version,p_kind,p_payload,d.destination_id,d.chat_name,d.route_epoch,d.route_mode
  from platform_private.mobilerun_destination_targets(p_tenant) d;
 else
  insert into platform_private.mobilerun_booking_relay_jobs(tenant_id,booking_id,booking_version,event_kind,event_payload,acceptance_only)
  values(p_tenant,p_booking,p_version,p_kind,p_payload,p_acceptance);
 end if;
 get diagnostics v_count=row_count;
 if v_count>0 then
  update platform_private.mobilerun_booking_relay_lanes set idle_since=null where tenant_id=p_tenant;
 end if;
 return v_count>0;
end $$;
revoke all on function platform_private.mobilerun_relay_enqueue_snapshot(uuid,uuid,timestamptz,text,jsonb,boolean)
 from public,anon,authenticated,service_role;

-- Both member event types capture a destination snapshot; admin approval is not a new relay event.
create or replace function platform_private.mobilerun_relay_member_create()
returns trigger language plpgsql security definer set search_path='' as $$
declare
 lane_tenant uuid;
 booking_version timestamptz;
 kind text;
 allowed_status text[];
 payload jsonb;
 owner_id uuid;
 acceptance platform_private.mobilerun_relay_acceptance%rowtype;
 scoped boolean;
begin
 if new.result<>'success' or new.target_type<>'booking'
  or new.target_id !~ '^[0-9a-f-]{36}$' then return new;end if;
 case
  when new.actor_role='member' and new.action in ('BOOKING_REQUESTED','BOOKING_GROUP_REQUESTED') then
   kind:='created'; allowed_status:=array['pending','confirmed'];
  when new.actor_role='member' and new.action='BOOKING_CANCELLATION_REQUESTED' then
   kind:='cancelled'; allowed_status:=array['pending','confirmed','cancelled'];
  when new.actor_role='member' and new.action='BOOKING_CANCELLED_DIRECT' then
   kind:='cancelled'; allowed_status:=array['cancelled'];
  else return new;
 end case;
 select t.id into lane_tenant from platform_private.tenants t
 join platform_private.mobilerun_booking_relay_lanes l on l.tenant_id=t.id and l.enabled
 where t.runtime_schema=tg_table_schema and t.runtime_schema='business_0870f970075f444dba5388374ffc2706'
 and t.slug='m-ff3d6e0d817f4cb2adb813d01b798e61';
 if not found then return new;end if;
 select * into acceptance from platform_private.mobilerun_relay_acceptance
 where tenant_id=lane_tenant for update;
 scoped:=found;
 if scoped and (acceptance.expires_at<=clock_timestamp()
   or (acceptance.booking_id is null and kind<>'created')
   or (acceptance.booking_id is not null and acceptance.booking_id<>new.target_id::uuid)) then return new;end if;
 if exists(select 1 from platform_private.mobilerun_booking_relay_jobs
   where tenant_id=lane_tenant and booking_id=new.target_id::uuid and event_kind=kind) then return new;end if;
 execute format($query$
 select b.updated_at,b.member_id,jsonb_build_object(
  'bookingDate',to_char(b.start_at,'YYYY-MM-DD'),'startTime',to_char(b.start_at,'HH24:MI'),
  'partySize',b.party_size,'participants',coalesce((
    select jsonb_agg(jsonb_build_object('position',p.position,'gender',p.gender,
      'technicianName',coalesce(t.name,'現場安排'),'items',(
       select jsonb_agg(jsonb_build_object('serviceTitle',i.service_title,'quantity',i.quantity) order by i.created_at,i.id)
       from %1$I.booking_participant_items i where i.participant_id=p.id)) order by p.position)
    from %1$I.booking_participants p left join %1$I.booking_technicians t on t.id=p.technician_id
    where p.booking_id=b.id
   ),case when b.party_size=1 then jsonb_build_array(jsonb_build_object('position',1,'gender',case m.salutation when 'mr' then 'male' when 'ms' then 'female' else '' end,
      'technicianName',coalesce(bt.name,'現場安排'),'items',(
       select jsonb_agg(jsonb_build_object('serviceTitle',i.service_title,'quantity',i.quantity) order by i.created_at,i.id)
       from %1$I.booking_items i where i.booking_id=b.id))) end))
 from %1$I.bookings b
 left join %1$I.booking_technicians bt on bt.id=b.technician_id
 left join %1$I.members m on m.id=b.member_id
 where b.id=$1 and b.contact_source='member'
  and b.status=any($2) and ($3::uuid is null or (b.member_id=$3 and b.service_recipient_member_id is null))
 $query$,tg_table_schema) into booking_version,owner_id,payload using new.target_id::uuid,allowed_status,acceptance.member_id;

 if payload is not null
  and platform_private.mobilerun_relay_enqueue_snapshot(lane_tenant,new.target_id::uuid,booking_version,kind,payload,scoped) then
  if scoped and acceptance.booking_id is null then
   update platform_private.mobilerun_relay_acceptance set booking_id=new.target_id::uuid
   where tenant_id=lane_tenant and member_id=owner_id;
  end if;
 end if;
 return new;
exception when others then
 raise warning 'Mobilerun relay enqueue failed (%).',sqlstate;
 return new;
end $$;


-- Fail closed on custom jobs if an older Edge worker is still running.
create or replace function public.mobilerun_relay_payload(p_tenant uuid,p_lease uuid,p_job uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
 job platform_private.mobilerun_booking_relay_jobs%rowtype;
 acceptance platform_private.mobilerun_relay_acceptance%rowtype;
 contact jsonb;
begin
 select j.* into job from platform_private.mobilerun_booking_relay_jobs j
 join platform_private.mobilerun_booking_relay_lanes l using(tenant_id)
 where j.id=p_job and j.tenant_id=p_tenant and p_tenant=public.mobilerun_relay_test_tenant()
 and j.destination_id is null
 and not exists(select 1 from platform_private.mobilerun_route_modes m where m.tenant_id=p_tenant)
 and j.status='submitting' and l.enabled and l.phase='owned'
 and l.lease_id=p_lease and l.lease_until>clock_timestamp();
 if not found or job.event_payload is null then return null;end if;
 select * into acceptance from platform_private.mobilerun_relay_acceptance where tenant_id=p_tenant for share;
 if not job.acceptance_only then
  if found then return null;end if;
  return job.event_payload;
 end if;
 if not found or acceptance.expires_at<=clock_timestamp()
  or acceptance.booking_id is distinct from job.booking_id then return null;end if;
 select jsonb_build_object('name',btrim(m.surname) || case m.salutation when 'mr' then '先生' when 'ms' then '小姐' else '' end,
    'phone',btrim(m.phone)) into contact
 from business_0870f970075f444dba5388374ffc2706.bookings b
 join business_0870f970075f444dba5388374ffc2706.members m on m.id=b.member_id
 where b.id=job.booking_id and b.member_id=acceptance.member_id and b.contact_source='member'
 and b.service_recipient_member_id is null
 and char_length(btrim(m.surname)) between 1 and 40 and m.surname !~ '[[:cntrl:]]'
 and btrim(m.phone) ~ '^[+0-9][0-9 ()-]{6,19}$';
 if contact is null then return null;end if;
 return job.event_payload||jsonb_build_object('contact',contact);
end $$;

create or replace function public.mobilerun_relay_worker(p_tenant uuid,p_action text,p_lease uuid default null,
 p_job uuid default null,p_value text default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
 lane platform_private.mobilerun_booking_relay_lanes%rowtype;
 active platform_private.mobilerun_booking_relay_jobs%rowtype;
 matched boolean;
 queued integer;
 new_id uuid;
begin
 if p_tenant is distinct from public.mobilerun_relay_test_tenant() or p_tenant is null then return null;end if;
 if p_action='acquire' then return to_jsonb(platform_private.mobilerun_relay_acquire(p_tenant));end if;
 if p_lease is null then return null;end if;
 select * into lane from platform_private.mobilerun_booking_relay_lanes
 where tenant_id=p_tenant and lease_id=p_lease and lease_until>clock_timestamp() for update;
 if not found then return null;end if;
 case p_action
 when 'snapshot' then
   select count(*)::int into queued from platform_private.mobilerun_booking_relay_jobs
   where tenant_id=p_tenant and status='queued';
   select * into active from platform_private.mobilerun_booking_relay_jobs
   where tenant_id=p_tenant and status in ('submitting','running');
   return jsonb_build_object('phase',lane.phase,'enabled',lane.enabled,'queued',queued,
    'idleGraceElapsed',coalesce(lane.idle_since<=clock_timestamp()-interval '12 seconds',false),
    'active',case when active.id is not null then jsonb_build_object('id',active.id,'state',active.status,
     'destination',coalesce(active.chat_name,'櫃檯通知(測試)'),
     'taskId',active.provider_task_id,'expired',active.updated_at<clock_timestamp()-interval '3 minutes',
     'checkDue',active.webhook_seen or active.updated_at<clock_timestamp()-interval '3 minutes') end);
 when 'resume' then
   return to_jsonb(platform_private.mobilerun_relay_reserve_start(p_tenant,p_lease));
 when 'claim' then
   new_id:=platform_private.mobilerun_relay_claim(p_tenant,p_lease);
   select * into active from platform_private.mobilerun_booking_relay_jobs where id=new_id and tenant_id=p_tenant;
   if not found then return null;end if;
   return jsonb_build_object('id',active.id,'bookingId',active.booking_id,'bookingVersion',active.booking_version,'eventKind',active.event_kind,
    'destination',coalesce(active.chat_name,'櫃檯通知(測試)'));
 when 'record_task' then
   update platform_private.mobilerun_booking_relay_jobs set status='running',provider_task_id=p_value,updated_at=clock_timestamp()
   where tenant_id=p_tenant and id=p_job and status='submitting' and p_value ~ '^[a-zA-Z0-9-]{1,100}$';
   matched:=found;
 when 'finish' then
   update platform_private.mobilerun_booking_relay_jobs set status=p_value,updated_at=clock_timestamp()
   where tenant_id=p_tenant and id=p_job and ((status='running' and p_value in ('sent','review')) or
      (status='submitting' and p_value in ('review','cancelled')));
   matched:=found;
 when 'mark_idle' then
   return to_jsonb(platform_private.mobilerun_relay_mark_idle(p_tenant,p_lease));
 when 'reserve_stop' then
   return to_jsonb(platform_private.mobilerun_relay_reserve_stop(p_tenant,p_lease));
 when 'reconcile' then
   return to_jsonb(platform_private.mobilerun_relay_reconcile_device(p_tenant,p_lease,p_value));
 when 'release' then
   update platform_private.mobilerun_booking_relay_lanes set lease_id=null,lease_until=null where tenant_id=p_tenant;
   matched:=found;
 else
   return null;
 end case;
 return to_jsonb(matched);
end $$;


create function public.mobilerun_relay_authorize_destination(p_tenant uuid,p_lease uuid,p_job uuid,p_chat text)
returns boolean language plpgsql security definer set search_path='' as $$
declare job platform_private.mobilerun_booking_relay_jobs%rowtype;
begin
 if p_tenant is null or p_tenant is distinct from public.mobilerun_relay_test_tenant() then return false;end if;
 select j.* into job from platform_private.mobilerun_booking_relay_jobs j
 join platform_private.mobilerun_booking_relay_lanes l using(tenant_id)
 where j.tenant_id=p_tenant and j.id=p_job and j.status='submitting'
 and l.enabled and l.phase='owned' and l.lease_id=p_lease and l.lease_until>clock_timestamp();
 if not found or p_chat is distinct from coalesce(job.chat_name,'櫃檯通知(測試)') then return false;end if;
 if job.destination_id is null then
  return public.mobilerun_relay_payload(p_tenant,p_lease,p_job) is not null;
 end if;
 return job.event_payload is not null and not job.acceptance_only and
  not exists(select 1 from platform_private.mobilerun_relay_acceptance a where a.tenant_id=p_tenant)
  and platform_private.mobilerun_destination_is_current(p_tenant,job.route_epoch,job.destination_id);
end $$;

create function public.mobilerun_relay_claimed_payload(p_tenant uuid,p_lease uuid,p_job uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare job platform_private.mobilerun_booking_relay_jobs%rowtype;
begin
 if p_tenant is null or p_tenant is distinct from public.mobilerun_relay_test_tenant() then return null;end if;
 select * into job from platform_private.mobilerun_booking_relay_jobs
 where tenant_id=p_tenant and id=p_job and status='submitting';
 if not found then return null;end if;
 if job.destination_id is null then return public.mobilerun_relay_payload(p_tenant,p_lease,p_job);end if;
 if not public.mobilerun_relay_authorize_destination(p_tenant,p_lease,p_job,job.chat_name) then return null;end if;
 -- Configured routes are synthetic-only even if upstream facts accidentally
 -- contain contact attributes. The worker must not receive them.
 return job.event_payload - 'contact' - 'name' - 'phone' - 'adminNote' - 'memberNote';
end $$;

create function public.mobilerun_relay_record_outcome(
 p_tenant uuid,p_lease uuid,p_job uuid,p_status text,p_reason text
) returns boolean language plpgsql security definer set search_path='' as $$
begin
 if p_tenant is null or p_tenant is distinct from public.mobilerun_relay_test_tenant() then return false;end if;
 if p_status is null or not (
   (p_status='sent' and p_reason is null) or
   (p_status='cancelled' and coalesce(p_reason='route_revoked',false)) or
   (p_status='review' and coalesce(p_reason in ('chat_not_found','chat_ambiguous','login_required','uncertain'),false))
 ) then return false;end if;

 perform 1 from platform_private.mobilerun_booking_relay_lanes
 where tenant_id=p_tenant and lease_id=p_lease and lease_until>clock_timestamp()
 and phase='owned' for update;
 if not found then return false;end if;
 update platform_private.mobilerun_booking_relay_jobs set status=p_status,failure_reason=p_reason,updated_at=clock_timestamp()
 where tenant_id=p_tenant and id=p_job and
 ((status='running' and p_status in ('sent','review')) or
  (status='submitting' and (p_status='cancelled' or (p_status='review' and p_reason='uncertain'))));
 return found;
end $$;

revoke all on function public.mobilerun_relay_authorize_destination(uuid,uuid,uuid,text),
 public.mobilerun_relay_claimed_payload(uuid,uuid,uuid),
 public.mobilerun_relay_record_outcome(uuid,uuid,uuid,text,text) from public,anon,authenticated;
grant execute on function public.mobilerun_relay_authorize_destination(uuid,uuid,uuid,text),
 public.mobilerun_relay_claimed_payload(uuid,uuid,uuid),
 public.mobilerun_relay_record_outcome(uuid,uuid,uuid,text,text) to service_role;

create function platform_private.mobilerun_require_platform_root(p_actor text)
returns void language plpgsql set search_path='' as $$
begin
 if p_actor is null or p_actor !~ '^U[0-9a-f]{32}$' then raise exception 'PLATFORM_ADMIN_REQUIRED';end if;
 perform 1 from platform_private.super_admins s join public.admins a on a.id=s.admin_id
 where s.line_user_id=p_actor and a.line_user_id=p_actor and s.singleton is true and s.enabled is true
  and a.role='admin' and a.status='active' for share of s,a;
 if not found then raise exception 'PLATFORM_ADMIN_REQUIRED';end if;
end $$;
revoke all on function platform_private.mobilerun_require_platform_root(text) from public,anon,authenticated,service_role;

create function public.platform_mobilerun_route_settings(
 p_actor text,p_tenant uuid,p_action text,p_mode text,p_epoch uuid,p_revision uuid,p_names text[]
) returns jsonb language plpgsql security definer set search_path='' as $$
declare current_mode text; current_epoch uuid; current_revision uuid; current_names jsonb;
begin
 perform platform_private.mobilerun_require_platform_root(p_actor);
 if p_tenant is not null and not exists(select 1 from platform_private.tenants t where t.id=p_tenant) then
  raise exception 'PLATFORM_TENANT_NOT_FOUND';
 end if;
 if p_action='save' then
  if p_names is null or (p_tenant is null and p_mode is not null) or (p_tenant is not null and p_mode is null) then
   raise exception 'RELAY_ROUTE_INVALID';
  end if;
  perform platform_private.mobilerun_save_destination_list(p_tenant,p_revision,p_names);
  if p_tenant is not null then
   perform platform_private.mobilerun_save_route_mode(p_tenant,p_epoch,p_mode);
  end if;
 elsif p_action is distinct from 'read' then
  raise exception 'RELAY_ROUTE_INVALID';
 end if;

 select l.revision,coalesce(jsonb_agg(d.chat_name order by d.position,d.id) filter(where d.id is not null),'[]'::jsonb)
 into current_revision,current_names from platform_private.mobilerun_destination_lists l
 left join platform_private.mobilerun_destination_bindings d on d.list_id=l.id and d.active
 where l.tenant_id is not distinct from p_tenant group by l.revision;
 if p_tenant is not null then
  select mode,epoch into current_mode,current_epoch from platform_private.mobilerun_route_modes where tenant_id=p_tenant;
 end if;
 return jsonb_build_object('mode',case when p_tenant is not null then coalesce(current_mode,'off') end,
  'configured',current_epoch is not null,'epoch',current_epoch,'revision',current_revision,
  'names',coalesce(current_names,'[]'::jsonb),
  'testDispatchAvailable',coalesce(p_tenant=public.mobilerun_relay_test_tenant(),false));
end $$;
revoke all on function public.platform_mobilerun_route_settings(text,uuid,text,text,uuid,uuid,text[]) from public,anon,authenticated;
grant execute on function public.platform_mobilerun_route_settings(text,uuid,text,text,uuid,uuid,text[]) to service_role;

create index mobilerun_relay_jobs_report_order
 on platform_private.mobilerun_booking_relay_jobs(tenant_id,created_at desc,id desc);

create function public.platform_mobilerun_route_reports(
 p_actor text,p_tenant uuid,p_chat text,p_before timestamptz,p_before_id uuid
) returns jsonb language plpgsql security definer set search_path='' as $$
declare results jsonb;
begin
 perform platform_private.mobilerun_require_platform_root(p_actor);
 if p_tenant is null or not exists(select 1 from platform_private.tenants t where t.id=p_tenant) then
  raise exception 'PLATFORM_TENANT_NOT_FOUND';
 end if;
 if (p_before is null)<>(p_before_id is null) or
    (p_before is not null and not isfinite(p_before)) or
    (p_chat is not null and char_length(p_chat) not between 1 and 120) then
  raise exception 'RELAY_ROUTE_INVALID';
 end if;
 with page as materialized (
  select j.id,j.created_at,j.updated_at,j.booking_id,j.event_kind,j.status,j.failure_reason,
   coalesce(j.chat_name,'櫃檯通知(測試)') as chat,j.route_mode,
   row_number() over (order by j.created_at desc,j.id desc) as pos
  from platform_private.mobilerun_booking_relay_jobs j
  where j.tenant_id=p_tenant
   and (p_before is null or (j.created_at,j.id)<(p_before,p_before_id))
   and (p_chat is null or coalesce(j.chat_name,'櫃檯通知(測試)')=p_chat)
  order by j.created_at desc,j.id desc limit 51
 ), progress as (
  select j.booking_id,j.event_kind,count(*) as total,
   count(*) filter(where j.status='sent') as sent,
   count(*) filter(where j.status in ('queued','submitting','running')) as pending
  from (select distinct booking_id,event_kind from page) selected
  join platform_private.mobilerun_booking_relay_jobs j using(booking_id,event_kind)
  where j.tenant_id=p_tenant group by j.booking_id,j.event_kind
 )
 select jsonb_build_object('rows',coalesce(jsonb_agg(jsonb_build_object(
   'id',id,'createdAt',created_at,'updatedAt',updated_at,'bookingId',booking_id,
   'eventKind',event_kind,'status',status,'reason',failure_reason,'destination',chat,
   'mode',coalesce(route_mode,'legacy'),'eventProgress',jsonb_build_object(
    'total',total,'sent',sent,'pending',pending,'complete',sent=total
   )) order by pos) filter(where pos<=50),'[]'::jsonb),
   'hasMore',count(*)>50) into results from page join progress using(booking_id,event_kind);
 return results;
end $$;
revoke all on function public.platform_mobilerun_route_reports(text,uuid,text,timestamptz,uuid) from public,anon,authenticated;
grant execute on function public.platform_mobilerun_route_reports(text,uuid,text,timestamptz,uuid) to service_role;

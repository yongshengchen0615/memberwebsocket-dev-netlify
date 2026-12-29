-- Opt-in relay. No schedule, external contact or default enabled tenant.
create table platform_private.mobilerun_booking_relay_lanes (
 tenant_id uuid primary key references platform_private.tenants(id) on delete cascade,
 enabled boolean not null default false,
 phase text not null default 'off' check (phase in ('off','starting','owned','stopping','review')),
 lease_id uuid,
 lease_until timestamptz,
 idle_since timestamptz,
 check ((lease_until is null) = (lease_id is null))
);
create table platform_private.mobilerun_booking_relay_jobs (
 id uuid primary key default gen_random_uuid(),
 tenant_id uuid not null references platform_private.mobilerun_booking_relay_lanes(tenant_id) on delete cascade,
 booking_id uuid not null,
 booking_version timestamptz not null,
 event_kind text not null default 'created' check (event_kind in ('created','cancelled')),
 status text not null default 'queued' check(status in ('queued','submitting','running','sent','review','cancelled')),
 provider_task_id text,
 created_at timestamptz not null default clock_timestamp(),
 updated_at timestamptz not null default clock_timestamp(),
 unique(tenant_id,booking_id,event_kind),
 check(provider_task_id is null or provider_task_id ~ '^[a-zA-Z0-9-]{1,100}$'),
 check(status <> 'running' or provider_task_id is not null)
);
create index mobilerun_relay_jobs_pending
on platform_private.mobilerun_booking_relay_jobs(tenant_id,created_at,id)
where status in ('queued','submitting','running');
create unique index mobilerun_relay_jobs_one_active
on platform_private.mobilerun_booking_relay_jobs(tenant_id)
where status in ('submitting','running');
alter table platform_private.mobilerun_booking_relay_lanes enable row level security;
alter table platform_private.mobilerun_booking_relay_jobs enable row level security;
revoke all on platform_private.mobilerun_booking_relay_lanes,platform_private.mobilerun_booking_relay_jobs from public,anon,authenticated;

create function platform_private.mobilerun_relay_enqueue(p_tenant uuid,p_booking uuid,p_version timestamptz,p_kind text default 'created')
returns boolean language plpgsql set search_path='' as $$
declare v_count integer;
begin
 -- The lane lock serializes enqueue and the empty-queue stop reservation.
 perform 1 from platform_private.mobilerun_booking_relay_lanes
 where tenant_id=p_tenant and enabled for update;
 if not found then return false;end if;
 insert into platform_private.mobilerun_booking_relay_jobs(tenant_id,booking_id,booking_version,event_kind)
 values(p_tenant,p_booking,p_version,p_kind) on conflict(tenant_id,booking_id,event_kind) do nothing;
 get diagnostics v_count=row_count;
 if v_count=1 then
  update platform_private.mobilerun_booking_relay_lanes set idle_since=null where tenant_id=p_tenant;
 end if;
 return v_count=1;
end $$;

create function platform_private.mobilerun_relay_acquire(p_tenant uuid)
returns uuid language sql set search_path='' as $$
 update platform_private.mobilerun_booking_relay_lanes
 set lease_id=gen_random_uuid(),lease_until=clock_timestamp()+interval '45 seconds'
 where tenant_id=p_tenant and (enabled or phase<>'off') and
       (lease_until is null or lease_until<=clock_timestamp())
 returning lease_id
$$;

create function platform_private.mobilerun_relay_claim(p_tenant uuid,p_lease uuid)
returns uuid language plpgsql set search_path='' as $$
declare claimed uuid;
begin
 perform 1 from platform_private.mobilerun_booking_relay_lanes
 where tenant_id=p_tenant and enabled and phase='owned'
   and lease_id=p_lease and lease_until>clock_timestamp() for update;
 if not found then return null;end if;
 if exists(select 1 from platform_private.mobilerun_booking_relay_jobs j
   where j.tenant_id=p_tenant and j.status in ('submitting','running'))then return null;end if;
 update platform_private.mobilerun_booking_relay_jobs j
 set status='submitting',updated_at=clock_timestamp()
 where j.id=(select q.id from platform_private.mobilerun_booking_relay_jobs q
  where q.tenant_id=p_tenant and q.status='queued' order by q.created_at,q.id limit 1 for update)
 returning j.id into claimed;
 return claimed;
end $$;

create function platform_private.mobilerun_relay_reserve_stop(p_tenant uuid,p_lease uuid)
returns boolean language plpgsql set search_path='' as $$
begin
 perform 1 from platform_private.mobilerun_booking_relay_lanes
 where tenant_id=p_tenant and phase='owned' and lease_id=p_lease
   and lease_until>clock_timestamp() and idle_since<=clock_timestamp()-interval '12 seconds' for update;
 if not found then return false;end if;
 if exists(select 1 from platform_private.mobilerun_booking_relay_jobs j
  where j.tenant_id=p_tenant and j.status in ('queued','submitting','running'))then return false;end if;
 update platform_private.mobilerun_booking_relay_lanes set phase='stopping' where tenant_id=p_tenant;
 return true;
end $$;

revoke execute on function platform_private.mobilerun_relay_enqueue(uuid,uuid,timestamptz,text),
 platform_private.mobilerun_relay_acquire(uuid),platform_private.mobilerun_relay_claim(uuid,uuid),
 platform_private.mobilerun_relay_reserve_stop(uuid,uuid) from public,anon,authenticated;

create function platform_private.mobilerun_relay_reserve_start(p_tenant uuid,p_lease uuid)
returns boolean language plpgsql set search_path='' as $$
begin
 perform 1 from platform_private.mobilerun_booking_relay_lanes
 where tenant_id=p_tenant and enabled and phase='off' and lease_id=p_lease
  and lease_until>clock_timestamp() for update;
 if not found then return false;end if;
 if not exists(select 1 from platform_private.mobilerun_booking_relay_jobs
  where tenant_id=p_tenant and status='queued') then return false;end if;
 update platform_private.mobilerun_booking_relay_lanes
 set phase='starting',idle_since=null where tenant_id=p_tenant;
 return true;
end $$;

create function platform_private.mobilerun_relay_mark_idle(p_tenant uuid,p_lease uuid)
returns boolean language plpgsql set search_path='' as $$
begin
 perform 1 from platform_private.mobilerun_booking_relay_lanes
 where tenant_id=p_tenant and phase='owned' and lease_id=p_lease
  and lease_until>clock_timestamp() for update;
 if not found then return false;end if;
 if exists(select 1 from platform_private.mobilerun_booking_relay_jobs
  where tenant_id=p_tenant and status in ('queued','submitting','running')) then return false;end if;
 update platform_private.mobilerun_booking_relay_lanes
 set idle_since=coalesce(idle_since,clock_timestamp()) where tenant_id=p_tenant;
 return true;
end $$;

-- A ready device while stopping is not evidence of a failed or finished stop.
create function platform_private.mobilerun_relay_reconcile_device(p_tenant uuid,p_lease uuid,p_observed text)
returns boolean language plpgsql set search_path='' as $$
begin
 update platform_private.mobilerun_booking_relay_lanes
 set phase=case when p_observed='ready' then 'owned' else 'off' end,idle_since=null
 where tenant_id=p_tenant and lease_id=p_lease and lease_until>clock_timestamp()
 and ((phase='starting' and p_observed='ready') or
      (phase in ('stopping','owned') and p_observed='stopped'));
 return found;
end $$;

revoke execute on function platform_private.mobilerun_relay_reserve_start(uuid,uuid),
 platform_private.mobilerun_relay_mark_idle(uuid,uuid),
 platform_private.mobilerun_relay_reconcile_device(uuid,uuid,text) from public,anon,authenticated;

-- Webhooks accelerate reconciliation; they cannot mark a LINE message as sent.
alter table platform_private.mobilerun_booking_relay_jobs add column webhook_seen boolean not null default false;
create unique index mobilerun_relay_jobs_provider_task on platform_private.mobilerun_booking_relay_jobs(provider_task_id)
where provider_task_id is not null;

create function public.mobilerun_relay_webhook_wake(p_tenant uuid,p_task text)
returns boolean language plpgsql security definer set search_path='' as $$
begin
 update platform_private.mobilerun_booking_relay_jobs
 set webhook_seen=true
 where tenant_id=p_tenant and provider_task_id=p_task and status='running' and not webhook_seen;
 return found;
end $$;

create function public.mobilerun_relay_worker(p_tenant uuid,p_action text,p_lease uuid default null,
 p_job uuid default null,p_value text default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
 lane platform_private.mobilerun_booking_relay_lanes%rowtype;
 active platform_private.mobilerun_booking_relay_jobs%rowtype;
 matched boolean;
 queued integer;
 new_id uuid;
begin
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
     'taskId',active.provider_task_id,'expired',active.updated_at<clock_timestamp()-interval '3 minutes',
     'checkDue',active.webhook_seen or active.updated_at<clock_timestamp()-interval '3 minutes') end);
 when 'resume' then
   return to_jsonb(platform_private.mobilerun_relay_reserve_start(p_tenant,p_lease));
 when 'claim' then
   new_id:=platform_private.mobilerun_relay_claim(p_tenant,p_lease);
   select * into active from platform_private.mobilerun_booking_relay_jobs where id=new_id and tenant_id=p_tenant;
   if not found then return null;end if;
   return jsonb_build_object('id',active.id,'bookingId',active.booking_id,'bookingVersion',active.booking_version,'eventKind',active.event_kind);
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

revoke all on function public.mobilerun_relay_webhook_wake(uuid,text),
 public.mobilerun_relay_worker(uuid,text,uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.mobilerun_relay_webhook_wake(uuid,text),
 public.mobilerun_relay_worker(uuid,text,uuid,uuid,text) to service_role;

-- The TEST tenant's authoritative member-create audit occurs after the grouped booking commits.
-- No shared notification/outbox paths, and no hook on edits or management registration.
create function platform_private.mobilerun_relay_member_create()
returns trigger language plpgsql security definer set search_path='' as $$
declare
 lane_tenant uuid;
 booking_version timestamptz;
 kind text;
begin
 if new.result<>'success' or new.target_type<>'booking'
  or new.target_id !~ '^[0-9a-f-]{36}$' then return new;end if;
 if new.actor_role='member' and new.action in ('BOOKING_REQUESTED','BOOKING_GROUP_REQUESTED') then
  kind:='created';
 elsif (new.actor_role='member' and new.action='BOOKING_CANCELLED_DIRECT')
    or (new.actor_role='admin' and new.action='BOOKING_CANCELLATION_APPROVED') then
  kind:='cancelled';
 else
  return new;
 end if;
 select t.id into lane_tenant from platform_private.tenants t
 join platform_private.mobilerun_booking_relay_lanes l on l.tenant_id=t.id and l.enabled
 where t.runtime_schema=tg_table_schema and t.slug='m-ff3d6e0d817f4cb2adb813d01b798e61';
 if not found then return new;end if;
 execute format($query$select updated_at from %I.bookings where id=$1 and contact_source='member'
 and (($2='created' and status in ('pending','confirmed')) or ($2='cancelled' and status='cancelled'))$query$,tg_table_schema)
 into booking_version using new.target_id::uuid,kind;
 if booking_version is not null then
  perform platform_private.mobilerun_relay_enqueue(lane_tenant,new.target_id::uuid,booking_version,kind);
 end if;
 return new;
exception when others then
 -- Never abort the pre-existing audit path; no booking details in the warning.
 raise warning 'Mobilerun relay enqueue failed (%).',sqlstate;
 return new;
end $$;
revoke all on function platform_private.mobilerun_relay_member_create() from public,anon,authenticated;

do $$
declare selected_schema text;
begin
 select runtime_schema into selected_schema from platform_private.tenants
 where slug='m-ff3d6e0d817f4cb2adb813d01b798e61';
 if selected_schema is distinct from 'business_0870f970075f444dba5388374ffc2706' then return;end if;
 -- Direct member cancellation writes the audit before updating the booking in the same transaction.
 if to_regclass(format('%I.booking_audit_events',selected_schema)) is not null then
  execute format('create constraint trigger mobilerun_relay_member_creation after insert on %I.booking_audit_events deferrable initially deferred for each row execute function platform_private.mobilerun_relay_member_create()',selected_schema);
 end if;
end $$;

-- Only booking facts leave the database. No customer contact fields or free-text notes are queried.
create function public.mobilerun_relay_payload(p_tenant uuid,p_lease uuid,p_job uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
 schema_name text;
 candidate platform_private.mobilerun_booking_relay_jobs%rowtype;
 payload jsonb;
begin
 select runtime_schema into schema_name from platform_private.tenants
 where id=p_tenant and slug='m-ff3d6e0d817f4cb2adb813d01b798e61';
 if schema_name is distinct from 'business_0870f970075f444dba5388374ffc2706' then return null;end if;
 select j.* into candidate from platform_private.mobilerun_booking_relay_jobs j
 join platform_private.mobilerun_booking_relay_lanes l using(tenant_id)
 where j.id=p_job and j.tenant_id=p_tenant and j.status='submitting' and l.enabled and l.phase='owned'
 and l.lease_id=p_lease and l.lease_until>clock_timestamp();
 if not found then return null;end if;
 execute format($query$
 select jsonb_build_object(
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
 where b.id=$1 and b.updated_at=$2 and b.contact_source='member'
  and (($3='created' and b.status in ('pending','confirmed')) or ($3='cancelled' and b.status='cancelled'))
 $query$,schema_name) into payload using candidate.booking_id,candidate.booking_version,candidate.event_kind;
 return payload;
end $$;
revoke all on function public.mobilerun_relay_payload(uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.mobilerun_relay_payload(uuid,uuid,uuid) to service_role;

create function public.mobilerun_relay_test_tenant()
returns uuid language sql stable security definer set search_path='' as $$
 select id from platform_private.tenants
 where slug='m-ff3d6e0d817f4cb2adb813d01b798e61' and runtime_schema='business_0870f970075f444dba5388374ffc2706'
$$;
revoke all on function public.mobilerun_relay_test_tenant() from public,anon,authenticated;
grant execute on function public.mobilerun_relay_test_tenant() to service_role;

create function platform_private.mobilerun_relay_tick_when_needed()
returns void language plpgsql security definer set search_path='' as $$
declare worker_secret text;
begin
 if not exists(
  select 1 from platform_private.mobilerun_booking_relay_lanes l
  join platform_private.tenants t on t.id=l.tenant_id
  where t.slug='m-ff3d6e0d817f4cb2adb813d01b798e61'
  and (l.lease_until is null or l.lease_until<=clock_timestamp())
  and (l.phase in ('starting','owned','stopping') or (l.enabled and exists(
   select 1 from platform_private.mobilerun_booking_relay_jobs j
   where j.tenant_id=l.tenant_id and j.status in ('queued','submitting','running'))))
 ) then return;end if;
 select decrypted_secret into worker_secret from vault.decrypted_secrets where name='mobilerun_relay_worker_secret';
 if worker_secret is null then return;end if;
 perform net.http_post(
  url:='https://bmwhojszsnxliekkhrka.supabase.co/functions/v1/mobilerun-booking-relay',
  body:='{}'::jsonb,
  headers:=jsonb_build_object('content-type','application/json','x-relay-worker',worker_secret),
  timeout_milliseconds:=35000
 );
end $$;
revoke all on function platform_private.mobilerun_relay_tick_when_needed() from public,anon,authenticated;

-- Scheduler installation is a separate TEST-only operational step; never schedule during migration.

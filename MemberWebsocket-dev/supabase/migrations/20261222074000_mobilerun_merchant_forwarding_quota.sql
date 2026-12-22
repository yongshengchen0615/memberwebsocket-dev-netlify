-- TEST-only merchant forwarding credits; unrelated to provider billing or membership points.
-- Missing configuration preserves existing unlimited dispatch. Finite available balance
-- is remaining minus reservations, including unconfirmed provider outcomes.
create table platform_private.mobilerun_merchant_quotas (
 tenant_id uuid primary key references platform_private.tenants(id) on delete cascade,
 unlimited boolean not null default true,
 remaining integer not null default 0 check(remaining>=0),
 reserved integer not null default 0 check(reserved>=0),
 revision uuid,
 check(unlimited or remaining>=reserved),
 check(not unlimited or remaining=0)
);
create table platform_private.mobilerun_merchant_quota_changes (
 id uuid primary key default gen_random_uuid(),
 tenant_id uuid not null references platform_private.tenants(id) on delete cascade,
 actor text not null, action text not null check(action in ('set','topup')),
 amount integer not null check(amount>=0), before_value jsonb not null, after_value jsonb not null,
 changed_at timestamptz not null default clock_timestamp()
);
alter table platform_private.mobilerun_merchant_quotas enable row level security;
alter table platform_private.mobilerun_merchant_quota_changes enable row level security;
revoke all on platform_private.mobilerun_merchant_quotas,platform_private.mobilerun_merchant_quota_changes
 from public,anon,authenticated,service_role;

alter table platform_private.mobilerun_booking_relay_jobs
 add column quota_state text check(quota_state in ('reserved','charged','released')),
 drop constraint mobilerun_booking_relay_jobs_failure_reason_check,
 add constraint mobilerun_booking_relay_jobs_failure_reason_check
 check(failure_reason in ('chat_not_found','chat_ambiguous','login_required','uncertain','route_revoked','contact_authorization_missing','quota_exhausted','booking_cancelled'));

create function platform_private.mobilerun_quota_view(p_tenant uuid)
returns jsonb language sql stable set search_path='' as $$
 select coalesce((select jsonb_build_object('unlimited',q.unlimited,
  'remaining',case when not q.unlimited then q.remaining end,
  'reserved',q.reserved,'available',case when not q.unlimited then q.remaining-q.reserved end,
  'revision',q.revision) from platform_private.mobilerun_merchant_quotas q where q.tenant_id=p_tenant),
  jsonb_build_object('unlimited',true,'remaining',null,'reserved',0,'available',null,'revision',null))
$$;
revoke all on function platform_private.mobilerun_quota_view(uuid) from public,anon,authenticated,service_role;

-- The lane is locked by enqueue/setting/worker. All credit transitions lock the
-- quota row after the lane and never make an external call inside the transaction.
create function platform_private.mobilerun_quota_reserve(p_tenant uuid,p_jobs uuid[])
returns void language plpgsql set search_path='' as $$
declare q platform_private.mobilerun_merchant_quotas%rowtype; j record; added integer:=0;
begin
 if p_jobs is null or cardinality(p_jobs)=0 then return;end if;
 select * into q from platform_private.mobilerun_merchant_quotas where tenant_id=p_tenant for update;
 if not found or q.unlimited then return;end if;
 for j in select job.id,job.status from unnest(p_jobs) with ordinality wanted(id,position)
  join platform_private.mobilerun_booking_relay_jobs job on job.id=wanted.id
  where job.tenant_id=p_tenant and job.quota_state is null
   and job.status in ('queued','submitting','running')
  order by wanted.position for update of job
 loop
  if q.remaining-q.reserved-added>0 then
   update platform_private.mobilerun_booking_relay_jobs set quota_state='reserved' where id=j.id;
   added:=added+1;
  elsif j.status='queued' then
   update platform_private.mobilerun_booking_relay_jobs
    set status='cancelled',failure_reason='quota_exhausted',event_payload=null,updated_at=clock_timestamp() where id=j.id;
  else
   -- A newly configured limit cannot pretend an already submitted message did not happen.
   raise exception 'RELAY_QUOTA_BELOW_RESERVED';
  end if;
 end loop;
 if added>0 then
  update platform_private.mobilerun_merchant_quotas set reserved=reserved+added,revision=gen_random_uuid() where tenant_id=p_tenant;
 end if;
end $$;
revoke all on function platform_private.mobilerun_quota_reserve(uuid,uuid[]) from public,anon,authenticated,service_role;

-- Transition rows contain only actually inserted jobs (not ON CONFLICT skips).
-- Rank rooms explicitly by saved position, not queue order or phone affinity.
create function platform_private.mobilerun_quota_reserve_inserted()
returns trigger language plpgsql set search_path='' as $$
declare shop record;
begin
 for shop in select n.tenant_id,array_agg(n.id order by n.booking_version,n.booking_id,n.event_kind,
  coalesce(d.position,1),n.id) as ids
  from quota_inserted_jobs n left join platform_private.mobilerun_destination_bindings d on d.id=n.destination_id
  where n.status='queued' group by n.tenant_id order by n.tenant_id
 loop
  perform platform_private.mobilerun_quota_reserve(shop.tenant_id,shop.ids);
 end loop;
 return null;
end $$;
revoke all on function platform_private.mobilerun_quota_reserve_inserted() from public,anon,authenticated,service_role;
create trigger mobilerun_quota_reserve_inserted after insert on platform_private.mobilerun_booking_relay_jobs
 referencing new table as quota_inserted_jobs for each statement execute function platform_private.mobilerun_quota_reserve_inserted();

-- Reservation state is attached to the individual job. Uncertain outcomes hold
-- the credit for reconciliation; repeated outcome updates cannot double charge.
create function platform_private.mobilerun_quota_settle()
returns trigger language plpgsql set search_path='' as $$
declare charge boolean;
begin
 if old.quota_state is distinct from 'reserved' then return new;end if;
 if new.status='sent' then charge:=true;
 elsif new.status='cancelled' or (new.status='review' and new.failure_reason in
   ('chat_not_found','chat_ambiguous','login_required','contact_authorization_missing','route_revoked')) then charge:=false;
 else return new;end if;
 update platform_private.mobilerun_merchant_quotas q
  set reserved=q.reserved-1,remaining=q.remaining-case when charge and not q.unlimited then 1 else 0 end,
   revision=gen_random_uuid()
  where q.tenant_id=old.tenant_id and q.reserved>0;
 if not found then raise exception 'RELAY_QUOTA_RESERVATION_MISSING';end if;
 new.quota_state:=case when charge then 'charged' else 'released' end;
 return new;
end $$;
revoke all on function platform_private.mobilerun_quota_settle() from public,anon,authenticated,service_role;
create trigger mobilerun_quota_settle before update of status,failure_reason on platform_private.mobilerun_booking_relay_jobs
 for each row execute function platform_private.mobilerun_quota_settle();

create function public.platform_mobilerun_quota_settings(
 p_actor text,p_tenant uuid,p_action text,p_value integer,p_expected_revision uuid
) returns jsonb language plpgsql security definer set search_path='' as $$
declare q platform_private.mobilerun_merchant_quotas%rowtype; old_value jsonb; new_value jsonb; pending uuid[];
begin
 perform platform_private.mobilerun_require_platform_root(p_actor);
 if p_tenant is null or not exists(select 1 from platform_private.tenants where id=p_tenant)
 then raise exception 'PLATFORM_TENANT_NOT_FOUND';end if;
 if p_action='read' then return platform_private.mobilerun_quota_view(p_tenant);end if;
 if p_action is null or p_action not in ('set','topup') or p_value is null or p_value<0
  or (p_action='topup' and p_value=0) then raise exception 'RELAY_QUOTA_INVALID';end if;
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 perform 1 from platform_private.mobilerun_booking_relay_lanes where tenant_id=p_tenant for update;
 insert into platform_private.mobilerun_merchant_quotas(tenant_id) values(p_tenant) on conflict do nothing;
 select * into strict q from platform_private.mobilerun_merchant_quotas where tenant_id=p_tenant for update;
 if q.revision is distinct from p_expected_revision then raise exception 'RELAY_CONFIG_CONFLICT';end if;
 old_value:=platform_private.mobilerun_quota_view(p_tenant);
 if p_action='topup' then
  if q.unlimited or q.remaining::bigint+p_value::bigint>2147483647 then raise exception 'RELAY_QUOTA_INVALID';end if;
  update platform_private.mobilerun_merchant_quotas set remaining=remaining+p_value,revision=gen_random_uuid() where tenant_id=p_tenant;
 else
  if p_value>0 and p_value<q.reserved then raise exception 'RELAY_QUOTA_BELOW_RESERVED';end if;
  update platform_private.mobilerun_merchant_quotas set unlimited=p_value=0,remaining=p_value,revision=gen_random_uuid() where tenant_id=p_tenant;
  if p_value>0 then
   -- Only current unfinished jobs ever qualify for an explicit newly finite limit.
   -- In-flight jobs take precedence; group queued jobs by event, then room position.
   select array_agg(id order by active desc,event_created,booking_id,event_kind,position,id) into pending from (
    select j.id,j.status in ('submitting','running') as active,j.booking_id,j.event_kind,
     min(j.created_at) over(partition by j.booking_id,j.event_kind) as event_created,coalesce(d.position,1) as position
    from platform_private.mobilerun_booking_relay_jobs j
    left join platform_private.mobilerun_destination_bindings d on d.id=j.destination_id
    where j.tenant_id=p_tenant and j.quota_state is null and j.status in ('queued','submitting','running')
   ) candidates;
   perform platform_private.mobilerun_quota_reserve(p_tenant,pending);
  end if;
 end if;
 new_value:=platform_private.mobilerun_quota_view(p_tenant);
 insert into platform_private.mobilerun_merchant_quota_changes(tenant_id,actor,action,amount,before_value,after_value)
 values(p_tenant,p_actor,p_action,p_value,old_value,new_value);
 return new_value;
end $$;
revoke all on function public.platform_mobilerun_quota_settings(text,uuid,text,integer,uuid)
 from public,anon,authenticated,service_role;
grant execute on function public.platform_mobilerun_quota_settings(text,uuid,text,integer,uuid) to service_role;

-- Minimal projection for a verified selected merchant admin (Edge service
-- role only); no names, route epoch, credentials, quota mutation revision, or audit.
create function public.platform_mobilerun_merchant_usage(p_tenant uuid)
returns jsonb language sql stable security definer set search_path='' as $$
 select jsonb_build_object('expiresAt',t.expires_at,'forwardingQuota',case when exists(
  select 1 from platform_private.mobilerun_destination_lists l
  join platform_private.mobilerun_destination_bindings d on d.list_id=l.id and d.active
  where l.tenant_id=t.id
 ) then platform_private.mobilerun_quota_view(t.id)-'revision'-'remaining' end)
 from platform_private.tenants t where t.id=p_tenant
$$;
revoke all on function public.platform_mobilerun_merchant_usage(uuid) from public,anon,authenticated,service_role;
grant execute on function public.platform_mobilerun_merchant_usage(uuid) to service_role;


-- Jasper: cancellation forwarding is no longer a member notification route.
create or replace function platform_private.mobilerun_relay_enqueue_snapshot(
 p_tenant uuid,p_booking uuid,p_version timestamptz,p_kind text,p_payload jsonb,p_acceptance boolean
) returns boolean language plpgsql set search_path='' as $$
declare configured boolean; v_count integer;
begin
 perform pg_catalog.pg_advisory_xact_lock(1936588913, 1);
 if p_kind is null or p_kind not in ('created','cancelled') or p_payload is null
  or jsonb_typeof(p_payload)<>'object' or p_acceptance is null then return false;end if;

 -- One lane lock fences enqueue/stop and prevents racing event duplicates.
 perform 1 from platform_private.mobilerun_booking_relay_lanes
 where tenant_id=p_tenant and enabled for update;
 if not found then return false;end if;
 -- Direct member cancellation only sends the original manager notification.
 -- Retract unclaimed creation jobs and release reserved credits; a running or
 -- uncertain provider submission must retain its actual outcome and is not replayed.
 if p_kind='cancelled' then
  insert into platform_private.mobilerun_dispatch_events(tenant_id,booking_id,event_kind)
   values(p_tenant,p_booking,'cancelled') on conflict do nothing;
  update platform_private.mobilerun_booking_relay_jobs
   set status='cancelled',failure_reason='booking_cancelled',event_payload=null,updated_at=clock_timestamp()
   where tenant_id=p_tenant and booking_id=p_booking and event_kind='created' and status='queued';
  return false;
 end if;
 if exists(select 1 from platform_private.mobilerun_dispatch_events where tenant_id=p_tenant and booking_id=p_booking and event_kind='cancelled') then return false;end if;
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
-- Stop old unclaimed cancellation work as part of the new behavior; retain all
-- historic job identities and any in-flight or completed provider outcome.
update platform_private.mobilerun_booking_relay_jobs
 set status='cancelled',failure_reason='booking_cancelled',event_payload=null,updated_at=clock_timestamp()
 where event_kind='cancelled' and status='queued';


create or replace function public.mobilerun_relay_authorize_destination(p_tenant uuid,p_lease uuid,p_job uuid,p_chat text)
returns boolean language plpgsql security definer set search_path='' as $$
declare job platform_private.mobilerun_booking_relay_jobs%rowtype;
begin
 if p_tenant is null then return false;end if;
 select j.* into job from platform_private.mobilerun_booking_relay_jobs j
 join platform_private.mobilerun_booking_relay_lanes l using(tenant_id)
 where j.tenant_id=p_tenant and j.id=p_job and j.status='submitting'
 and l.enabled and l.phase='owned' and l.lease_id=p_lease and l.lease_until>clock_timestamp();
 if not found or p_chat is distinct from coalesce(job.chat_name,'櫃檯通知(測試)') then return false;end if;
 -- A cancellation observed before the final provider checkpoint revokes the
 -- claimed creation, but never invents a provider result for an in-flight task.
 if job.event_kind='cancelled' or exists(select 1 from platform_private.mobilerun_dispatch_events
  where tenant_id=job.tenant_id and booking_id=job.booking_id and event_kind='cancelled') then return false;end if;
 if p_tenant is distinct from public.mobilerun_relay_test_tenant() and (
  job.destination_id is null or job.route_mode is distinct from 'dedicated' or not exists (
   select 1 from platform_private.tenants t where t.id=p_tenant
   and t.runtime_schema='business_'||replace(p_tenant::text,'-','')
   and platform_private.mobilerun_relay_event_tenant(t.runtime_schema::name)=p_tenant
  )
 ) then return false;end if;
 if job.destination_id is null then
  return public.mobilerun_relay_payload(p_tenant,p_lease,p_job) is not null;
 end if;
 return job.event_payload is not null and not job.acceptance_only and
  not exists(select 1 from platform_private.mobilerun_relay_acceptance a where a.tenant_id=p_tenant)
  and platform_private.mobilerun_destination_is_current(p_tenant,job.route_epoch,job.destination_id);
end $$;


-- Preserve the worker contract and classify a revoked pre-submit cancellation accurately.
create or replace function public.mobilerun_relay_record_outcome(
 p_tenant uuid,p_lease uuid,p_job uuid,p_status text,p_reason text
) returns boolean language plpgsql security definer set search_path='' as $$
begin
 if p_tenant is null then return false;end if;
 if p_status is null or not (
   (p_status='sent' and p_reason is null) or
   (p_status='cancelled' and coalesce(p_reason='route_revoked',false)) or
   (p_status='review' and coalesce(p_reason in ('chat_not_found','chat_ambiguous','login_required','uncertain'),false))
 ) then return false;end if;

 perform 1 from platform_private.mobilerun_booking_relay_lanes
 where tenant_id=p_tenant and lease_id=p_lease and lease_until>clock_timestamp()
 and phase in ('owned','off') for update;
 if not found then return false;end if;
 update platform_private.mobilerun_booking_relay_jobs j set status=p_status,
  failure_reason=case when p_status='cancelled' and exists(select 1 from platform_private.mobilerun_dispatch_events
    where tenant_id=j.tenant_id and booking_id=j.booking_id and event_kind='cancelled') then 'booking_cancelled' else p_reason end,
  updated_at=clock_timestamp()
 where tenant_id=p_tenant and id=p_job and
 ((status='running' and p_status in ('sent','review')) or
  (status='submitting' and (p_status='cancelled' or (p_status='review' and p_reason='uncertain'))));
 return found;
end $$;

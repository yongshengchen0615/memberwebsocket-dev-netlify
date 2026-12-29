-- TEST only. No permit is inserted, no device is scheduled, and the existing
-- native recognition capability remains untouched. A separately authorized
-- root may arm one short-lived diagnostic for the existing approved TEST shop.
create table platform_private.mobilerun_native_diagnostic_permits(
 id uuid primary key default pg_catalog.gen_random_uuid(),
 tenant_id uuid not null references platform_private.tenants(id) on delete cascade,
 destination_id uuid not null,
 route_epoch uuid not null,
 reference uuid not null,
 actor text not null,
 armed_at timestamptz not null default clock_timestamp(),
 expires_at timestamptz not null,
 dispatched_at timestamptz,
 consumed_at timestamptz,
 lease_id uuid,
 finished_at timestamptz,
 result jsonb,
 check(expires_at>armed_at and expires_at<=armed_at+interval '10 minutes')
);
alter table platform_private.mobilerun_native_diagnostic_permits enable row level security;
revoke all on platform_private.mobilerun_native_diagnostic_permits from public,anon,authenticated,service_role;
create unique index mobilerun_native_diagnostic_one_permit on platform_private.mobilerun_native_diagnostic_permits(tenant_id) where consumed_at is null;

-- Read-only eligibility, never an alternate path to confirmation. Exact
-- historical TEST tenant, exact existing inherited room/bind/epoch, current
-- actor and settings, one successfully sent original still pending. Returned
-- data is server-only and never contains the original booking or reply text.
create function platform_private.mobilerun_native_diagnostic_scope(p_tenant uuid,p_destination uuid,p_epoch uuid,p_reference uuid,p_actor text)
returns boolean language sql set search_path='' as $$
 select coalesce(p_tenant=public.mobilerun_relay_test_tenant(),false)
 and platform_private.mobilerun_reply_verified() is false
 and exists(select 1 from platform_private.super_admins s join public.admins a on a.id=s.admin_id
  where s.line_user_id=p_actor and a.line_user_id=p_actor and s.singleton is true and s.enabled is true and a.role='admin' and a.status='active')
 and exists(select 1 from platform_private.mobilerun_destination_targets(p_tenant) d
  where d.destination_id=p_destination and d.route_epoch=p_epoch and d.route_mode='dedicated' and d.chat_name='櫃檯通知(測試)')
 and (select count(*) from platform_private.mobilerun_reply_candidates_scoped(p_tenant,p_destination,2,null,array[p_reference]) c where c.reference=p_reference)=1;
$$;
revoke all on function platform_private.mobilerun_native_diagnostic_scope(uuid,uuid,uuid,uuid,text) from public,anon,authenticated,service_role;

-- Normal queued and active work is always ahead of this one-time test.
-- An external-ready device is not made owned by this grant. The existing
-- shared lease alone fences gateway concurrency (phase remains off).
create function platform_private.mobilerun_native_diagnostic_idle(p_lease uuid default null)
returns boolean language sql set search_path='' as $$
 select not exists(select 1 from platform_private.mobilerun_booking_relay_lanes where phase<>'off'
  or (lease_until>clock_timestamp() and (p_lease is null or lease_id is distinct from p_lease)))
 and not exists(select 1 from platform_private.mobilerun_reply_runtime where singleton and phone_cycle is not null and cycle_managed)
 and not exists(select 1 from platform_private.mobilerun_booking_relay_jobs j
  join platform_private.mobilerun_booking_relay_lanes l using(tenant_id)
  where j.status in('submitting','running') or (l.enabled and j.status='queued' and platform_private.mobilerun_queue_disposition(j) is null))
 and not exists(select 1 from platform_private.mobilerun_reply_scans where status in('submitting','running')
  or (status='queued' and platform_private.mobilerun_reply_scan_scope(id) is not null));
$$;
revoke all on function platform_private.mobilerun_native_diagnostic_idle(uuid) from public,anon,authenticated,service_role;

-- Not a browser endpoint. The trusted execution path must first obtain the
-- user's separately scoped permission; deployment itself creates no grant.
create function public.platform_mobilerun_native_diagnostic_arm(p_actor text,p_tenant uuid,p_destination uuid,p_epoch uuid,p_reference uuid)
returns uuid language plpgsql security definer set search_path='' as $$
declare stamp timestamptz; permit uuid;
begin
 perform platform_private.mobilerun_require_platform_root(p_actor);
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 if not platform_private.mobilerun_native_diagnostic_scope(p_tenant,p_destination,p_epoch,p_reference,p_actor) then return null;end if;
 stamp:=clock_timestamp();
 update platform_private.mobilerun_native_diagnostic_permits set consumed_at=stamp,finished_at=stamp
  where tenant_id=p_tenant and consumed_at is null and expires_at<=stamp;
 if exists(select 1 from platform_private.mobilerun_native_diagnostic_permits where tenant_id=p_tenant and consumed_at is null) then return null;end if;
 insert into platform_private.mobilerun_native_diagnostic_permits(tenant_id,destination_id,route_epoch,reference,actor,armed_at,expires_at)
 values(p_tenant,p_destination,p_epoch,p_reference,p_actor,stamp,stamp+interval '10 minutes') returning id into permit;
 return permit;
end $$;
revoke all on function public.platform_mobilerun_native_diagnostic_arm(text,uuid,uuid,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.platform_mobilerun_native_diagnostic_arm(text,uuid,uuid,uuid,uuid) to service_role;

-- Explicit, separately approved dispatch only. Use the original TEST worker
-- endpoint and its existing Vault secret entirely inside the database. No
-- credential, request body, room, reference or response is exposed; neither
-- cron nor webhook calls this entry point. All attempted authorized dispatches
-- are single-use, even when the protected service is unavailable.
create function public.platform_mobilerun_native_diagnostic_dispatch(p_actor text,p_tenant uuid,p_permit uuid)
returns boolean language plpgsql security definer set search_path='' as $$
declare p platform_private.mobilerun_native_diagnostic_permits; worker_secret text; internal_request bigint;
begin
 if p_actor is null or p_tenant is null or p_permit is null then return false;end if;
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 select * into p from platform_private.mobilerun_native_diagnostic_permits where id=p_permit and tenant_id=p_tenant
  and actor=p_actor and dispatched_at is null and consumed_at is null for update;
 if not found then return false;end if;
 if p.expires_at<=clock_timestamp()+interval '16 seconds' or not platform_private.mobilerun_native_diagnostic_scope(p.tenant_id,p.destination_id,p.route_epoch,p.reference,p.actor)
  or not platform_private.mobilerun_native_diagnostic_idle() then
  update platform_private.mobilerun_native_diagnostic_permits set consumed_at=clock_timestamp(),finished_at=clock_timestamp() where id=p_permit;
  return false;
 end if;
 update platform_private.mobilerun_native_diagnostic_permits set dispatched_at=clock_timestamp()
  where id=p_permit and dispatched_at is null and consumed_at is null;
 if not found then return false;end if;
 begin
  select decrypted_secret into worker_secret from vault.decrypted_secrets where name='mobilerun_relay_worker_secret';
  if coalesce(worker_secret,'')='' then raise exception 'RELAY_DIAGNOSTIC_UNAVAILABLE';end if;
  select net.http_post(
   url:='https://bmwhojszsnxliekkhrka.supabase.co/functions/v1/mobilerun-booking-relay',body:='{}'::jsonb,
   headers:=jsonb_build_object('content-type','application/json','x-relay-worker',worker_secret,'x-relay-native-proof',p_permit::text),timeout_milliseconds:=35000) into internal_request;
  if internal_request is null then raise exception 'RELAY_DIAGNOSTIC_UNAVAILABLE';end if;
  return true;
 exception when others then
  -- No raw provider/Vault failure or secret is returned or logged here; a
  -- fresh separately authorized permit is required after failure.
  update platform_private.mobilerun_native_diagnostic_permits set consumed_at=clock_timestamp(),finished_at=clock_timestamp() where id=p_permit;
  return false;
 end;
end $$;
revoke all on function public.platform_mobilerun_native_diagnostic_dispatch(text,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.platform_mobilerun_native_diagnostic_dispatch(text,uuid,uuid) to service_role;

-- This consumes a valid permit even when busy, expired, stale or denied.
-- A duplicate signed request can never get another read or tap.
create function public.mobilerun_native_diagnostic_claim(p_permit uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare p platform_private.mobilerun_native_diagnostic_permits; l uuid;
begin
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 select * into p from platform_private.mobilerun_native_diagnostic_permits where id=p_permit and dispatched_at is not null and consumed_at is null for update;
 if not found then return null;end if;
 update platform_private.mobilerun_native_diagnostic_permits set consumed_at=clock_timestamp() where id=p_permit;
 if p.expires_at<=clock_timestamp()+interval '16 seconds' or not platform_private.mobilerun_native_diagnostic_scope(p.tenant_id,p.destination_id,p.route_epoch,p.reference,p.actor)
  or not platform_private.mobilerun_native_diagnostic_idle() then
  update platform_private.mobilerun_native_diagnostic_permits set finished_at=clock_timestamp() where id=p_permit;return null;
 end if;
 l:=platform_private.mobilerun_relay_acquire(p.tenant_id);
 if l is null then update platform_private.mobilerun_native_diagnostic_permits set finished_at=clock_timestamp() where id=p_permit;return null;end if;
 update platform_private.mobilerun_native_diagnostic_permits set lease_id=l where id=p_permit;
 return jsonb_build_object('lease',l,'chat','櫃檯通知(測試)','reference',p.reference);
end $$;
revoke all on function public.mobilerun_native_diagnostic_claim(uuid) from public,anon,authenticated,service_role;
grant execute on function public.mobilerun_native_diagnostic_claim(uuid) to service_role;

-- Called before each authenticated provider operation and after the jump.
-- A 15s bounded provider request must not straddle expiry; leave one second
-- margin. A new ordinary job or revoked scope stops all further calls.
create function public.mobilerun_native_diagnostic_authorize(p_permit uuid,p_lease uuid)
returns boolean language plpgsql security definer set search_path='' as $$
declare p platform_private.mobilerun_native_diagnostic_permits;
begin
 if p_permit is null or p_lease is null then return false;end if;
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 select * into p from platform_private.mobilerun_native_diagnostic_permits where id=p_permit and lease_id=p_lease
  and consumed_at is not null and finished_at is null and expires_at>clock_timestamp()+interval '16 seconds';
 if not found then return false;end if;
 return platform_private.mobilerun_native_diagnostic_scope(p.tenant_id,p.destination_id,p.route_epoch,p.reference,p.actor)
  and platform_private.mobilerun_native_diagnostic_idle(p_lease)
  and exists(select 1 from platform_private.mobilerun_booking_relay_lanes where tenant_id=p.tenant_id and phase='off' and enabled
   and lease_id=p_lease and lease_until>clock_timestamp()+interval '16 seconds');
end $$;
revoke all on function public.mobilerun_native_diagnostic_authorize(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.mobilerun_native_diagnostic_authorize(uuid,uuid) to service_role;

-- No raw provider output can be recorded. Finish releases ONLY the exact
-- borrowed off-lane lease; never change its phase, cycle, booking or queues.
-- No successful boolean can open the native recognition capability gate.
create function public.mobilerun_native_diagnostic_finish(p_permit uuid,p_lease uuid,p_result jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare p platform_private.mobilerun_native_diagnostic_permits; proof jsonb; valid boolean; k text;
 empty_result constant jsonb:='{"sameCredentialAccess":false,"scopeOk":false,"rawStructureOk":false,"targetUnique":false,"jumpVerified":false}'::jsonb;
begin
 if p_permit is null or p_lease is null then return empty_result;end if;
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 select * into p from platform_private.mobilerun_native_diagnostic_permits where id=p_permit and lease_id=p_lease
  and consumed_at is not null and finished_at is null for update;
 if not found then return empty_result;end if;
 proof:=empty_result;
 if jsonb_typeof(p_result)='object' and (select count(*) from jsonb_object_keys(p_result))=5 then
  valid:=true;
  for k in select jsonb_object_keys(empty_result) loop
   if jsonb_typeof(p_result->k) is distinct from 'boolean' then valid:=false;end if;
  end loop;
  if valid then proof:=p_result;end if;
 end if;
 -- Last check does not renew the lease: late/revoked scopes must not be
 -- reported as a successful verification even if a raw read already ran.
 if p.expires_at<=clock_timestamp() or not platform_private.mobilerun_native_diagnostic_scope(p.tenant_id,p.destination_id,p.route_epoch,p.reference,p.actor)
  or not platform_private.mobilerun_native_diagnostic_idle(p_lease)
  or not exists(select 1 from platform_private.mobilerun_booking_relay_lanes where tenant_id=p.tenant_id and phase='off'
   and lease_id=p_lease and lease_until>clock_timestamp()) then
  proof:=proof||'{"scopeOk":false,"jumpVerified":false}'::jsonb;
 end if;
 if proof->'sameCredentialAccess'<>'true'::jsonb or proof->'scopeOk'<>'true'::jsonb or proof->'rawStructureOk'<>'true'::jsonb or proof->'targetUnique'<>'true'::jsonb then
  proof:=proof||'{"jumpVerified":false}'::jsonb;
 end if;
 update platform_private.mobilerun_native_diagnostic_permits set finished_at=clock_timestamp(),result=proof where id=p_permit;
 perform public.mobilerun_relay_worker(p.tenant_id,'release',p_lease);
 return proof;
end $$;
revoke all on function public.mobilerun_native_diagnostic_finish(uuid,uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.mobilerun_native_diagnostic_finish(uuid,uuid,jsonb) to service_role;
notify pgrst,'reload schema';

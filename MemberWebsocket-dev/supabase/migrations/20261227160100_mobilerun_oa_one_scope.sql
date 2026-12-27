-- TEST #952. Empty on install. A database owner can provision exactly one
-- attended experiment, not a tenant setting. The service cannot choose the
-- target, change its contents, extend it, or allocate a second experiment.
-- Same fixed TEST worker as supabase/functions/mobilerun-booking-relay/index.ts.
create function platform_private.mobilerun_oa_one_device()
returns uuid language sql immutable set search_path='' as $$
 select 'aa76b478-5d29-4ef0-81da-f5a2ec2f5dc2'::uuid
$$;
revoke all on function platform_private.mobilerun_oa_one_device()
 from public,anon,authenticated,service_role;

create table platform_private.mobilerun_oa_one_scope (
 singleton boolean primary key default true check(singleton),
 stage text not null check(stage in ('approved','armed','consuming','bound','observe','confirm','revoked')),
 created_at timestamptz not null, expires_at timestamptz not null,
 check(isfinite(created_at) and expires_at>created_at and expires_at<=created_at+interval '10 minutes'),
 actor text check(actor~'^U[0-9a-f]{32}$'), admin_id uuid, tenant_id uuid,
 recipient text check(recipient~'^U[0-9a-f]{32}$'), member_id uuid,
 device uuid check(device=platform_private.mobilerun_oa_one_device()),
 destination_id uuid, epoch uuid, oa text check(oa~'^@[a-z0-9._-]{4,18}$'),
 request_id text check(request_id~'^BOOK-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'),
 -- Keep only the one-way tombstone after revocation to fence stale clients.
 request_seal bytea not null check(octet_length(request_seal)=32),
 check(stage='revoked' or request_seal=sha256(convert_to(tenant_id::text||request_id,'UTF8'))),
 options_hash bytea check(octet_length(options_hash)=32),
 armed_at timestamptz, handle uuid, job_id uuid, booking_id uuid,
 check(num_nonnulls(actor,admin_id,tenant_id,recipient,member_id,device,destination_id,epoch,oa,request_id,options_hash)
       =case when stage='revoked' then 0 else 11 end),
 check(num_nonnulls(armed_at,handle)=case when stage in ('approved','revoked') then 0 else 2 end),
 check(num_nonnulls(job_id,booking_id)=case when stage in ('bound','observe','confirm') then 2 else 0 end)
);
alter table platform_private.mobilerun_oa_one_scope enable row level security;
revoke all on platform_private.mobilerun_oa_one_scope from public,anon,authenticated,service_role;

-- Call under the existing relay mutex. Bind original identities, not just
-- LINE display names, and reject replacement grants after provisioning.
create function platform_private.mobilerun_oa_one_live(s platform_private.mobilerun_oa_one_scope)
returns boolean language plpgsql set search_path='' as $fn$
declare shop text; ok boolean;
begin
 if s.stage is null or s.stage='revoked' or s.created_at>clock_timestamp()
  or s.expires_at<=clock_timestamp() then return false;end if;
 perform 1 from platform_private.super_admins r join public.admins a on a.id=r.admin_id
 where r.singleton and r.enabled and r.admin_id=s.admin_id and r.line_user_id=s.actor
  and a.line_user_id=s.actor and a.role='admin' and a.status='active' for share of r,a nowait;
 if not found then return false;end if;
 select t.runtime_schema into shop from platform_private.tenants t
 join platform_private.mobilerun_booking_relay_lanes l on l.tenant_id=t.id
 where t.id=s.tenant_id and t.runtime_schema='business_'||replace(t.id::text,'-','')
  and t.status='active' and t.features->'booking'='true'::jsonb and l.enabled
  and (t.access_revoked_before is null or t.access_revoked_before<s.created_at)
  and (t.expires_at is null or t.expires_at>clock_timestamp())
  and (select count(*) from platform_private.mobilerun_destination_targets(t.id))=1
  and exists(select 1 from platform_private.mobilerun_destination_targets(t.id) d
   where d.destination_id=s.destination_id and d.route_epoch=s.epoch and d.route_mode='dedicated'
    and not exists(select 1 from platform_private.mobilerun_destination_bindings other
      where other.active and other.id<>d.destination_id and other.chat_name=d.chat_name))
  and platform_private.mobilerun_current_contact_grant(t.id,s.destination_id,s.epoch,null,s.created_at)
 for share of t,l nowait;
 if not found then return false;end if;
 execute format($q$
  select true from %I.members m where m.id=$1 and m.line_user_id=$2
   and m.status='active' and m.is_test_account is false for share nowait
 $q$,shop) into ok using s.member_id,s.recipient;
 return ok is true and s.expires_at>clock_timestamp();
exception when lock_not_available then return false;
end $fn$;
revoke all on function platform_private.mobilerun_oa_one_live(platform_private.mobilerun_oa_one_scope)
 from public,anon,authenticated,service_role;

-- Private only. The TEST preparation migration supplies the required,
-- single-use independent approval. No caller with an application role
-- can invoke this directly or select its own digest instead of the inputs.
create function platform_private.mobilerun_oa_one_allow(
 p_actor text,p_tenant uuid,p_destination uuid,p_epoch uuid,p_recipient text,
 p_device uuid,p_oa text,p_request text,p_options_hash text
) returns boolean language plpgsql set search_path='' as $fn$
declare s platform_private.mobilerun_oa_one_scope; shop text; unused boolean;
begin
 if current_user<>pg_catalog.pg_get_userbyid(
  (select c.relowner from pg_catalog.pg_class c where c.oid='platform_private.mobilerun_oa_one_scope'::regclass))
  or p_device is distinct from platform_private.mobilerun_oa_one_device()
  or coalesce(p_options_hash,'')!~'^[0-9a-f]{64}$' or coalesce(p_oa,'')!~'^@[a-z0-9._-]{4,18}$'
  or coalesce(p_recipient,'')!~'^U[0-9a-f]{32}$'
  or coalesce(p_request,'')!~'^BOOK-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
 then return false;end if;
 if not pg_try_advisory_xact_lock(1936588913,1) then return false;end if;
 if exists(select 1 from platform_private.mobilerun_oa_one_scope)
  or exists(select 1 from platform_private.mobilerun_oa_capture)
  or exists(select 1 from platform_private.mobilerun_oa_trials)
 then return false;end if;
 perform platform_private.mobilerun_require_platform_root(p_actor);
 select r.admin_id into strict s.admin_id from platform_private.super_admins r
 where r.singleton and r.line_user_id=p_actor;
 select runtime_schema into shop from platform_private.tenants
 where id=p_tenant and runtime_schema='business_'||replace(p_tenant::text,'-','');
 if not found then return false;end if;
 execute format($q$
  select m.id from %1$I.members m where m.line_user_id=$1
   and not exists(select 1 from %1$I.bookings b where b.request_id=$2)
 $q$,shop) into strict s.member_id using p_recipient,p_request;
 s.singleton:=true; s.stage:='approved'; s.actor:=p_actor; s.tenant_id:=p_tenant;
 s.destination_id:=p_destination; s.epoch:=p_epoch; s.recipient:=p_recipient;
 s.device:=p_device; s.oa:=p_oa; s.request_id:=p_request; s.options_hash:=decode(p_options_hash,'hex');
 s.request_seal:=sha256(convert_to(s.tenant_id::text||s.request_id,'UTF8'));
 s.created_at:=clock_timestamp(); s.expires_at:=s.created_at+interval '10 minutes';
 if platform_private.mobilerun_oa_one_live(s) is not true then return false;end if;
 s.expires_at:=platform_private.mobilerun_oa_one_take_pin(s);
 if s.expires_at is null then return false;end if;
 -- No DDL lock before independent authorization. Recheck the original
 -- request after the lock, and roll the entire claim back on conflict.
 execute format('lock table %I.bookings in share row exclusive mode nowait',shop);
 execute format('select not exists(select 1 from %I.bookings where request_id=$1)',shop)
  into unused using p_request;
 if unused is not true then raise exception 'OA_ONE_STOPPED';end if;
 insert into platform_private.mobilerun_oa_one_scope select s.*;
 -- Installed only for this tenant, atomically with the one owner approval.
 perform platform_private.mobilerun_oa_one_guard(shop);
 return true;
exception when no_data_found or too_many_rows or lock_not_available or raise_exception then return false;
end $fn$;
revoke all on function platform_private.mobilerun_oa_one_allow(text,uuid,uuid,uuid,text,uuid,text,text,text)
 from public,anon,authenticated,service_role;

-- The owner can stop the one experiment even after a root, tenant or
-- contact revocation. Do not release an in-flight lease, cancel a normal
-- delivery, touch an unrelated permit, or remove the no-renewal marker.
create function platform_private.mobilerun_oa_one_revoke()
returns boolean language plpgsql set search_path='' as $fn$
declare s platform_private.mobilerun_oa_one_scope;
begin
 perform pg_advisory_xact_lock(1936588913,1);
 select * into s from platform_private.mobilerun_oa_one_scope where singleton for update;
 if not found then return false;end if;
 if s.stage='revoked' then return true;end if;
 delete from platform_private.mobilerun_oa_capture c
 where c.permit=s.handle and c.tenant_id=s.tenant_id and c.destination_id=s.destination_id
  and c.epoch=s.epoch and c.armed_at=s.armed_at;
 delete from platform_private.mobilerun_oa_trials t
 where t.permit=s.handle and t.device=s.device and t.tenant_id=s.tenant_id
  and t.destination_id=s.destination_id and t.epoch=s.epoch and t.jobs=array[s.job_id];
 if exists(select 1 from platform_private.mobilerun_oa_capture where permit=s.handle)
  or exists(select 1 from platform_private.mobilerun_oa_trials where permit=s.handle)
 then raise exception 'OA_ONE_RECONCILE';end if;
 update platform_private.mobilerun_oa_one_scope set stage='revoked',
  actor=null,admin_id=null,tenant_id=null,recipient=null,member_id=null,device=null,
  destination_id=null,epoch=null,oa=null,request_id=null,options_hash=null,
  armed_at=null,handle=null,job_id=null,booking_id=null where singleton;
 return true;
end $fn$;
revoke all on function platform_private.mobilerun_oa_one_revoke()
 from public,anon,authenticated,service_role;

-- Explicit owner cleanup if the attended session was interrupted.
-- No additional scheduler and no change to the normal 32-minute policy.
create function platform_private.mobilerun_oa_one_prune()
returns boolean language plpgsql set search_path='' as $fn$
begin
 perform pg_advisory_xact_lock(1936588913,1);
 if exists(select 1 from platform_private.mobilerun_oa_one_scope
  where singleton and expires_at<=clock_timestamp() for update)
 then return platform_private.mobilerun_oa_one_revoke();end if;
 return false;
end $fn$;
revoke all on function platform_private.mobilerun_oa_one_prune()
 from public,anon,authenticated,service_role;

-- The verified TEST backend supplies its authenticated root. Each call
-- selects an existing owner decision. No body, job, device, recipient or
-- room can be supplied here. The rotating trial permit is for the original
-- worker only. It is never returned to the operator or member.
create function public.platform_mobilerun_oa_step(
 p_actor text,p_tenant uuid,p_request text,p_step text
) returns jsonb language plpgsql security definer set search_path='' as $fn$
declare
 s platform_private.mobilerun_oa_one_scope;
 shop text; next_handle uuid; ok boolean; started timestamptz;
begin
 if p_step is null or p_step not in ('arm','observe','confirm','revoke') then return null;end if;
 perform pg_advisory_xact_lock(1936588913,1);
 select * into s from platform_private.mobilerun_oa_one_scope
 where singleton and actor=p_actor and tenant_id=p_tenant and request_id=p_request for update;
 if not found then return null;end if;
 perform platform_private.mobilerun_require_platform_root(p_actor);
 if not exists(select 1 from platform_private.super_admins
  where singleton and line_user_id=p_actor and admin_id=s.admin_id) then return null;end if;
 if p_step='revoke' then
  -- A consumed handle may already be gone. Still remove only this scope.
  if s.stage in ('armed','consuming','bound') then
   perform platform_private.mobilerun_oa_disarm_capture(p_actor,s.handle);
  elsif s.stage in ('observe','confirm') then
   perform platform_private.mobilerun_oa_revoke(p_actor,s.handle,s.device);
  end if;
  if platform_private.mobilerun_oa_one_revoke() then return jsonb_build_object('stage','revoked');end if;
  raise exception 'OA_ONE_RECONCILE';
 end if;
 if (p_step='arm' and s.stage<>'approved') or (p_step='observe' and s.stage<>'bound')
  or (p_step='confirm' and s.stage<>'observe')
  or platform_private.mobilerun_oa_one_live(s) is not true then return null;end if;
 -- No waiting for, waking, or taking over a busy device.
 if exists(select 1 from platform_private.mobilerun_booking_relay_lanes l
   where l.lease_until>clock_timestamp() or l.phase not in ('off','owned')
    or (l.tenant_id<>s.tenant_id and l.phase<>'off'))
  or exists(select 1 from platform_private.mobilerun_booking_relay_jobs
   where status in ('queued','submitting','running')) then return null;end if;
 if p_step='arm' then
  if s.expires_at<=clock_timestamp()+interval '120 seconds'
   or exists(select 1 from platform_private.mobilerun_oa_trials)
   or exists(select 1 from platform_private.mobilerun_oa_capture) then return null;end if;
  next_handle:=platform_private.mobilerun_oa_prepare_capture(
   s.actor,s.tenant_id,s.destination_id,s.epoch,s.request_id,s.recipient);
  if next_handle is null then return null;end if;
  select c.armed_at into started from platform_private.mobilerun_oa_capture c
  where c.permit=next_handle and c.expires_at<=s.expires_at and c.expires_at>clock_timestamp();
  if not found then raise exception 'OA_ONE_STOPPED';end if;
  update platform_private.mobilerun_oa_one_scope set stage='armed',handle=next_handle,armed_at=started
   where singleton;
  return jsonb_build_object('stage','armed');
 end if;

 -- Only the exact committed booking and its atomic, original submission.
 -- A historical job, a manually selected job or another member cannot fill in.
 shop:='business_'||replace(s.tenant_id::text,'-','');
 execute format($q$
  select true from %I.bookings b join platform_private.mobilerun_booking_relay_jobs j
   on j.booking_id=b.id and j.booking_version=b.updated_at
  where j.tenant_id=$1 and j.id=$2 and j.booking_id=$3 and j.destination_id=$4 and j.route_epoch=$5
   and j.event_kind='created' and j.route_mode='dedicated' and not j.acceptance_only
   and j.status='sent' and j.provider_task_id is not null and j.submission_binding is not null
   and b.member_id=$6 and b.request_id=$7 and b.created_at>=$8 and b.contact_source='member'
   and b.status='pending' and b.confirmed_at is null and b.party_size=1 and b.reminder_enabled is false
  for share of b,j nowait
 $q$,shop) into ok using s.tenant_id,s.job_id,s.booking_id,s.destination_id,s.epoch,
  s.member_id,s.request_id,s.armed_at;
 if ok is not true then return null;end if;
 if p_step='observe' then
  if exists(select 1 from platform_private.mobilerun_oa_capture)
   or exists(select 1 from platform_private.mobilerun_oa_trials) then return null;end if;
  next_handle:=platform_private.mobilerun_oa_witness(
   s.actor,s.device,s.tenant_id,s.destination_id,s.epoch,s.oa,array[s.job_id],s.recipient);
 else
  if not exists(select 1 from platform_private.mobilerun_oa_trials tr
   where tr.permit=s.handle and tr.device=s.device and tr.admin_id=s.admin_id
    and tr.tenant_id=s.tenant_id and tr.destination_id=s.destination_id and tr.epoch=s.epoch
    and tr.mode='observe' and tr.finished_at is not null and tr.expires_at>clock_timestamp()
    and tr.jump_permit is null and tr.jump_attempt is null and tr.jobs=array[s.job_id]
    and tr.matched=array[(tr.scope#>>'{entries,0,ref}')::uuid] for update)
  then return null;end if;
  next_handle:=platform_private.mobilerun_oa_approve(s.actor,s.handle,s.oa,s.recipient);
 end if;
 if next_handle is null then return null;end if;
 -- The private issuer may shorten this further. The outer permission can
 -- never lengthen an observation or a confirmation, even at the boundary.
 update platform_private.mobilerun_oa_trials tr set expires_at=least(tr.expires_at,s.expires_at)
 where tr.permit=next_handle and tr.device=s.device and tr.mode=p_step
  and tr.jobs=array[s.job_id] and tr.admin_id=s.admin_id and tr.expires_at>clock_timestamp()
  and (tr.scope#>>'{entries,0,member}')::uuid=s.member_id;
 if not found or s.expires_at<=clock_timestamp() then raise exception 'OA_ONE_STOPPED';end if;
 update platform_private.mobilerun_oa_one_scope set stage=p_step,handle=next_handle where singleton;
 return jsonb_build_object('stage',p_step,'permit',next_handle);
exception when raise_exception or lock_not_available then return null;
end $fn$;
revoke all on function public.platform_mobilerun_oa_step(text,uuid,text,text)
 from public,anon,authenticated,service_role;
grant execute on function public.platform_mobilerun_oa_step(text,uuid,text,text) to service_role;
notify pgrst,'reload schema';

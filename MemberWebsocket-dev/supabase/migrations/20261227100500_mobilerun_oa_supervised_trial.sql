-- TEST only. One supervised room on a device already in the operator's
-- custody. No scheduler, activation, user setting or legacy scan is created.
-- The owner issues a short observation AFTER independently witnessing the
-- device, official Basic ID, original sends and sole test recipient. Neither
-- the application nor a relay worker can issue or upgrade its own permit.
create table platform_private.mobilerun_oa_trials (
 device uuid primary key,
 permit uuid not null unique default gen_random_uuid(),
 tenant_id uuid not null, destination_id uuid not null, epoch uuid not null,
 admin_id uuid not null, salt uuid not null, principal bytea not null,
 account bytea not null, recipient bytea not null,
 witnessed_at timestamptz not null, expires_at timestamptz not null,
 jobs uuid[] not null check(cardinality(jobs) between 1 and 10),
 scope jsonb not null, mode text not null check(mode in ('observe','confirm')),
 lease uuid, finished_at timestamptz, matched uuid[] not null default '{}'
);
alter table platform_private.mobilerun_oa_trials enable row level security;
revoke all on platform_private.mobilerun_oa_trials from public,anon,authenticated,service_role;

-- Re-derive all facts under the shared forwarding lock, including the real
-- booking and member. No user, raw message or recipient is returned to Edge.
create function platform_private.mobilerun_oa_scope(tr platform_private.mobilerun_oa_trials)
returns jsonb language plpgsql set search_path='' as $fn$
declare
 shop text; item record; member uuid; rows jsonb:='[]'; title text;
begin
 if tr.expires_at<=clock_timestamp() then return null;end if;
 perform 1 from platform_private.super_admins s join public.admins a on a.id=s.admin_id
 where s.admin_id=tr.admin_id and s.singleton and s.enabled and s.line_user_id=a.line_user_id
  and a.role='admin' and a.status='active'
  and sha256(convert_to(tr.salt::text||a.line_user_id,'UTF8'))=tr.principal
 for share of s,a nowait;
 if not found then return null;end if;
 select t.runtime_schema into shop from platform_private.tenants t
 where t.id=tr.tenant_id and (t.access_revoked_before is null or t.access_revoked_before<tr.witnessed_at)
 for share nowait;
 if not found then return null;end if;
 for item in
  select j.*,e.reply_reference as ref from platform_private.mobilerun_booking_relay_jobs j
  join platform_private.mobilerun_dispatch_events e using(tenant_id,booking_id,event_kind)
  where j.tenant_id=tr.tenant_id and j.destination_id=tr.destination_id and j.route_epoch=tr.epoch
   and j.id=any(tr.jobs) and j.event_kind='created' and j.submission_binding is not null
   and j.updated_at>=tr.witnessed_at-interval '30 minutes'
  order by j.id for share of j,e nowait
 loop
  if platform_private.mobilerun_quote_source_matches(item.ref,tr.tenant_id,item.booking_id,
    tr.destination_id,tr.epoch,item.chat_name,item.booking_version) is not true then return null;end if;
  title:=item.chat_name;
  execute format($sql$
   select m.id from %1$I.bookings b join %1$I.members m on m.id=b.member_id
    where b.id=$1 and b.status='pending' and b.updated_at=$2 and m.status='active'
     and sha256(convert_to($3::text||m.line_user_id,'UTF8'))=$4
    for share of m,b nowait
  $sql$,shop) into member using item.booking_id,item.booking_version,tr.salt,tr.recipient;
  if member is null then return null;end if;
  rows:=rows||jsonb_build_object('job',item.id,'ref',item.ref,'booking',item.booking_id,
    'member',member,'binding',encode(item.submission_binding,'hex'));
 end loop;
 if jsonb_array_length(rows)<>cardinality(tr.jobs) then return null;end if;
 return jsonb_build_object('chat',title,'schema',shop,'entries',rows);
exception when lock_not_available then return null;
end $fn$;
revoke all on function platform_private.mobilerun_oa_scope(platform_private.mobilerun_oa_trials)
 from public,anon,authenticated,service_role;

create function platform_private.mobilerun_oa_witness(
 p_actor text,p_device uuid,p_tenant uuid,p_destination uuid,p_epoch uuid,p_oa text,p_jobs uuid[],p_recipient text
) returns uuid language plpgsql set search_path='' as $$
declare tr platform_private.mobilerun_oa_trials;
begin
 perform pg_advisory_xact_lock(1936588913,1);
 perform platform_private.mobilerun_require_platform_root(p_actor);
 if p_device is null or coalesce(p_oa,'')!~'^@[a-z0-9._-]{4,18}$'
  or coalesce(p_recipient,'')!~'^U[0-9a-f]{32}$' or coalesce(cardinality(p_jobs),0) not between 1 and 10
  or array_ndims(p_jobs)<>1 or array_position(p_jobs,null) is not null
  or cardinality(p_jobs)<>(select count(distinct j) from unnest(p_jobs) j) then return null;end if;
 delete from platform_private.mobilerun_oa_trials where expires_at<=clock_timestamp();
 if exists(select 1 from platform_private.mobilerun_oa_trials where device=p_device) then return null;end if;
 select admin_id into strict tr.admin_id from platform_private.super_admins where line_user_id=p_actor;
 tr.device:=p_device; tr.permit:=gen_random_uuid(); tr.salt:=gen_random_uuid();
 tr.tenant_id:=p_tenant; tr.destination_id:=p_destination; tr.epoch:=p_epoch; tr.jobs:=p_jobs;
 tr.principal:=sha256(convert_to(tr.salt::text||p_actor,'UTF8'));
 tr.account:=sha256(convert_to(tr.salt::text||p_oa,'UTF8'));
 tr.recipient:=sha256(convert_to(tr.salt::text||p_recipient,'UTF8'));
 tr.mode:='observe'; tr.matched:='{}'; tr.witnessed_at:=clock_timestamp();
 tr.expires_at:=tr.witnessed_at+interval '2 minutes';
 tr.scope:=platform_private.mobilerun_oa_scope(tr);
 if tr.scope is null then return null;end if;
 insert into platform_private.mobilerun_oa_trials select tr.*;
 return tr.permit;
end $$;
revoke all on function platform_private.mobilerun_oa_witness(text,uuid,uuid,uuid,uuid,text,uuid[],text)
 from public,anon,authenticated,service_role;

-- A separate, owner-only decision after independent physical verification.
-- Only references observed in the same supervised window are eligible.
-- Rotate the permit, never convert an already issued worker capability.
create function platform_private.mobilerun_oa_approve(p_actor text,p_observed uuid,p_oa text,p_recipient text)
returns uuid language plpgsql set search_path='' as $$
declare tr platform_private.mobilerun_oa_trials; next_id uuid:=gen_random_uuid();
begin
 perform pg_advisory_xact_lock(1936588913,1);
 perform platform_private.mobilerun_require_platform_root(p_actor);
 select * into tr from platform_private.mobilerun_oa_trials
 where permit=p_observed and mode='observe' and finished_at is not null and cardinality(matched)>0
  and principal=sha256(convert_to(salt::text||p_actor,'UTF8'))
  and account=sha256(convert_to(salt::text||p_oa,'UTF8'))
  and recipient=sha256(convert_to(salt::text||p_recipient,'UTF8'))
 for update;
 if not found or platform_private.mobilerun_oa_scope(tr) is distinct from tr.scope then return null;end if;
 update platform_private.mobilerun_oa_trials set permit=next_id,mode='confirm',lease=null,finished_at=null,
  expires_at=least(tr.expires_at,clock_timestamp()+interval '45 seconds') where device=tr.device;
 return next_id;
end $$;
revoke all on function platform_private.mobilerun_oa_approve(text,uuid,text,text)
 from public,anon,authenticated,service_role;

-- No wakeup, device ownership transfer, competing send or fabricated lease.
-- The phone must already be ready. Reading an inactive lane changes no phase.
create function platform_private.mobilerun_oa_available(tr platform_private.mobilerun_oa_trials)
returns boolean language sql volatile set search_path='' as $$
 select tr.finished_at is null and tr.expires_at>clock_timestamp()
  and exists(select 1 from platform_private.mobilerun_booking_relay_lanes
    where tenant_id=tr.tenant_id and enabled and phase in ('off','owned')
     and (tr.lease is null or (lease_id=tr.lease and lease_until>clock_timestamp())))
  and not exists(select 1 from platform_private.mobilerun_booking_relay_lanes
    where tenant_id<>tr.tenant_id and (phase<>'off' or lease_until>clock_timestamp()))
  and not exists(select 1 from platform_private.mobilerun_booking_relay_jobs
    where status in ('queued','submitting','running'))
  and platform_private.mobilerun_oa_scope(tr)=tr.scope
$$;
revoke all on function platform_private.mobilerun_oa_available(platform_private.mobilerun_oa_trials)
 from public,anon,authenticated,service_role;

create function public.mobilerun_oa_trial_begin(p_permit uuid,p_device uuid,p_allow_confirm boolean)
returns jsonb language plpgsql security definer set search_path='' as $$
declare tr platform_private.mobilerun_oa_trials; refs uuid[];
begin
 perform pg_advisory_xact_lock(1936588913,1);
 select * into tr from platform_private.mobilerun_oa_trials
  where permit=p_permit and device=p_device and lease is null
   and (mode='observe' or p_allow_confirm is true) for update;
 if not found or platform_private.mobilerun_oa_available(tr) is not true then return null;end if;
 tr.lease:=platform_private.mobilerun_relay_acquire(tr.tenant_id);
 if tr.lease is null then return null;end if;
 update platform_private.mobilerun_oa_trials set lease=tr.lease where permit=p_permit;
 select array_agg((e->>'ref')::uuid) into refs from jsonb_array_elements(tr.scope->'entries') e;
 return jsonb_build_object('lease',tr.lease,'mode',tr.mode,'chat',tr.scope->>'chat','references',refs);
end $$;

create function public.mobilerun_oa_trial_live(p_permit uuid,p_device uuid,p_lease uuid)
returns boolean language plpgsql security definer set search_path='' as $$
begin
 perform pg_advisory_xact_lock(1936588913,1);
 return exists(select 1 from platform_private.mobilerun_oa_trials tr
  where permit=p_permit and device=p_device and lease=p_lease
   and platform_private.mobilerun_oa_available(tr));
end $$;

-- Use the canonical function and the existing deferred outbox. A missing,
-- redirected or second member notice rolls the whole batch back.
create function platform_private.mobilerun_oa_confirm(tr platform_private.mobilerun_oa_trials,entry jsonb)
returns void language plpgsql set search_path='' as $fn$
declare
 shop text:=tr.scope->>'schema'; bid uuid:=(entry->>'booking')::uuid;
 note text; expected timestamptz; ok boolean;
begin
 execute format('select b.updated_at,coalesce(b.admin_note,'''') from %I.bookings b
    where b.id=$1 and b.status=''pending'' for update nowait',shop)
  into expected,note using bid;
 if expected is null or platform_private.confirm_authorized_merchant_booking(
   shop,'system:line-quoted-reply',bid,expected,note,null) is distinct from bid then
  raise exception 'OA_CONFIRM_CONFLICT';end if;
 execute format('set constraints %I.bookings_enqueue_line_notification immediate',shop);
 execute format('set constraints %I.bookings_enqueue_line_notification deferred',shop);
 execute format($sql$
  select count(*)=1 and bool_and(n.event_key like $1::text||':confirmed:%%'
   and n.status='pending' and n.attempt_count=0 and n.accepted_at is null
   and sha256(convert_to($2::text||n.recipient,'UTF8'))=$3)
   and exists(select 1 from %1$I.booking_audit_events a where a.target_id=$1::text
    and a.action='BOOKING_CONFIRMED' and a.result='success' and a.actor_role='system'
    and a.metadata->>'source'='line-quoted-reply')
  from %1$I.notice_outbox n where n.booking_id=$1 and n.channel='member'
   and (n.event_key like $1::text||':confirmed:%%' or n.event_key like $1::text||':reminder:%%')
 $sql$,shop) into ok using bid,tr.salt,tr.recipient;
 if ok is not true then raise exception 'OA_NOTICE_CONFLICT';end if;
end $fn$;
revoke all on function platform_private.mobilerun_oa_confirm(platform_private.mobilerun_oa_trials,jsonb)
 from public,anon,authenticated,service_role;

create function public.mobilerun_oa_trial_finish(p_permit uuid,p_device uuid,p_lease uuid,p_observed jsonb)
returns jsonb language plpgsql security definer set search_path='' as $fn$
declare
 tr platform_private.mobilerun_oa_trials; proof jsonb; entry jsonb;
 refs uuid[]:='{}'; ref uuid; n integer:=0;
begin
 perform pg_advisory_xact_lock(1936588913,1);
 select * into tr from platform_private.mobilerun_oa_trials where permit=p_permit and device=p_device
  and lease=p_lease and finished_at is null for update;
 if not found then return null;end if;
 begin
  if jsonb_typeof(p_observed) is distinct from 'array' or jsonb_array_length(p_observed) not between 1 and 10
   or platform_private.mobilerun_oa_available(tr) is not true then raise exception 'OA_UNAVAILABLE';end if;
  for proof in select value from jsonb_array_elements(p_observed) loop
   ref:=(proof->>'reference')::uuid;
   select value into entry from jsonb_array_elements(tr.scope->'entries') where value->>'ref'=ref::text;
   if not found or ref=any(refs)
    or proof<>jsonb_build_object('reference',ref,'messageSha256',proof->>'messageSha256')
    or platform_private.mobilerun_quote_submission_matches(tr.tenant_id,(entry->>'job')::uuid,
        tr.destination_id,tr.epoch,ref,proof->>'messageSha256') is not true
   then raise exception 'OA_SOURCE_CONFLICT';end if;
   refs:=array_append(refs,ref);
  end loop;
  if tr.mode='confirm' then
   if cardinality(refs)<>cardinality(tr.matched) or not refs<@tr.matched then raise exception 'OA_CHANGED';end if;
   for entry in select value from jsonb_array_elements(tr.scope->'entries')
     where (value->>'ref')::uuid=any(refs) loop
    perform platform_private.mobilerun_oa_confirm(tr,entry);
    n:=n+1;
   end loop;
  end if;
  if tr.expires_at<=clock_timestamp() or not exists(
   select 1 from platform_private.mobilerun_booking_relay_lanes where tenant_id=tr.tenant_id
    and enabled and lease_id=p_lease and lease_until>clock_timestamp() for update)
  then raise exception 'OA_WINDOW_CLOSED';end if;
 exception when raise_exception or invalid_text_representation or invalid_parameter_value or lock_not_available
   or integrity_constraint_violation then
  refs:='{}'; n:=0;
 end;
 -- Retain only a successful, short-lived dry receipt for the operator.
 if tr.mode='observe' and cardinality(refs)>0 then
  update platform_private.mobilerun_oa_trials set finished_at=clock_timestamp(),matched=refs where permit=p_permit;
 else
  delete from platform_private.mobilerun_oa_trials where permit=p_permit;
 end if;
 perform public.mobilerun_relay_worker(tr.tenant_id,'release',p_lease);
 return jsonb_build_object('matched',cardinality(refs),'confirmed',n);
end $fn$;
revoke all on function public.mobilerun_oa_trial_begin(uuid,uuid,boolean),
 public.mobilerun_oa_trial_live(uuid,uuid,uuid),public.mobilerun_oa_trial_finish(uuid,uuid,uuid,jsonb)
 from public,anon,authenticated,service_role;
grant execute on function public.mobilerun_oa_trial_begin(uuid,uuid,boolean),
 public.mobilerun_oa_trial_live(uuid,uuid,uuid),public.mobilerun_oa_trial_finish(uuid,uuid,uuid,jsonb)
 to service_role;
notify pgrst,'reload schema';

-- TEST-only capability fence. It is not a merchant setting and has no public
-- mutation path. Remains off until native quote evidence is verified.
create table platform_private.mobilerun_reply_runtime(
 singleton boolean primary key default true check(singleton),
 native_quote_verified boolean not null default false
);
insert into platform_private.mobilerun_reply_runtime(singleton) values(true);
alter table platform_private.mobilerun_reply_runtime enable row level security;
revoke all on platform_private.mobilerun_reply_runtime from public,anon,authenticated,service_role;
create function platform_private.mobilerun_reply_verified()
returns boolean language sql stable set search_path='' as $$
 select native_quote_verified from platform_private.mobilerun_reply_runtime where singleton
$$;
revoke all on function platform_private.mobilerun_reply_verified() from public,anon,authenticated,service_role;

-- Keep the exact original priority implementation, including ownership.
do $patch$
declare d text; marker constant text:='FUNCTION public.mobilerun_relay_next_tenant()';
begin
 select pg_get_functiondef('public.mobilerun_relay_next_tenant()'::regprocedure) into strict d;
 if length(d)-length(replace(d,marker,''))<>length(marker) then raise exception 'RELAY_REPLY_SELECTOR_DRIFT';end if;
 execute replace(d,marker,'FUNCTION platform_private.mobilerun_relay_next_tenant_normal()');
end $patch$;
revoke all on function platform_private.mobilerun_relay_next_tenant_normal() from public,anon,authenticated,service_role;
create or replace function public.mobilerun_relay_next_tenant()
returns uuid language plpgsql security definer set search_path='' as $$
declare active uuid; due uuid;
begin
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 if exists(select 1 from platform_private.mobilerun_booking_relay_lanes where lease_until>clock_timestamp()) then return null;end if;
 select tenant_id into active from platform_private.mobilerun_reply_scans where status in('submitting','running');
 -- Once submitted, reconcile the task before allowing another phone user,
 -- even when the merchant or capability has since been disabled.
 if active is not null then return active;end if;
 if platform_private.mobilerun_reply_verified() then
  due:=platform_private.mobilerun_reply_next_due_tenant();
  if due is not null then return due;end if;
 end if;
 return platform_private.mobilerun_relay_next_tenant_normal();
end $$;

-- One live shared lease, no access to contacts, settings or booking mutations.
-- Explicit reply actions never override a normal queued send.
alter table platform_private.mobilerun_reply_scans add column webhook_seen boolean not null default false;
create function public.mobilerun_reply_worker(
 p_tenant uuid,p_lease uuid,p_action text,p_scan uuid default null,p_task text default null,
 p_outcome text default null,p_chat text default null,p_refs uuid[] default null
) returns jsonb language plpgsql security definer set search_path='' as $$
declare lane platform_private.mobilerun_booking_relay_lanes; scan platform_private.mobilerun_reply_scans;
 scope jsonb; eligible boolean; verified boolean; normal_work boolean;
begin
 if p_tenant is null or p_lease is null then return null;end if;
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 select * into lane from platform_private.mobilerun_booking_relay_lanes where tenant_id=p_tenant
 and lease_id=p_lease and lease_until>clock_timestamp() for update;
 if not found then return null;end if;
 verified:=coalesce(platform_private.mobilerun_reply_verified(),false);
 select * into scan from platform_private.mobilerun_reply_scans where tenant_id=p_tenant and status in('submitting','running');
 if scan.id is not null and verified then scope:=platform_private.mobilerun_reply_scan_scope(scan.id);end if;
 normal_work:=exists(select 1 from platform_private.mobilerun_booking_relay_jobs j
 join platform_private.mobilerun_booking_relay_lanes l using(tenant_id)
 where j.status in('submitting','running') or (l.enabled and j.status='queued' and platform_private.mobilerun_queue_disposition(j) is null));
 eligible:=verified and lane.enabled and not normal_work
  and not exists(select 1 from platform_private.mobilerun_reply_scans where status in('submitting','running'))
  and exists(select 1 from platform_private.mobilerun_reply_scans s where s.tenant_id=p_tenant and s.status='queued'
   and platform_private.mobilerun_reply_scan_scope(s.id) is not null);
 case p_action
 when 'snapshot' then
  return jsonb_build_object('eligible',eligible,'active',case when scan.id is null then null else
   jsonb_build_object('id',scan.id,'status',scan.status,'taskId',scan.provider_task_id,
     'expired',scan.updated_at<clock_timestamp()-interval '3 minutes',
     'checkDue',scan.webhook_seen or scan.updated_at<clock_timestamp()-interval '3 minutes','scope',scope) end);
 when 'resume' then
  if not eligible or lane.phase<>'off' then return 'false'::jsonb;end if;
  update platform_private.mobilerun_booking_relay_lanes set phase='starting',idle_since=null where tenant_id=p_tenant;
  return 'true'::jsonb;
 when 'ready' then
  if not eligible or lane.phase<>'starting' then return 'false'::jsonb;end if;
  update platform_private.mobilerun_booking_relay_lanes set phase='owned',idle_since=null where tenant_id=p_tenant;
  return 'true'::jsonb;
 when 'claim' then
  if not eligible then return null;end if;
  return platform_private.mobilerun_reply_claim(p_tenant,p_lease);
 when 'authorize' then
  return to_jsonb(verified and platform_private.mobilerun_reply_authorize_scope(p_tenant,p_lease,p_scan,p_task,p_chat,p_refs));
 when 'bind' then
  return to_jsonb(platform_private.mobilerun_reply_bind_task(p_tenant,p_lease,p_scan,p_task));
 when 'finish' then
  -- Only opaque references reach this endpoint. Always review, never confirm.
  if not verified then return 'false'::jsonb;end if;
  return to_jsonb(platform_private.mobilerun_reply_record_review(p_tenant,p_lease,p_scan,p_task,p_outcome,p_refs));
 when 'abandon' then
  -- Ambiguous submissions/receipts never queue themselves again.
  -- Caller observes device nonbusy before abandoning an in-flight task.
  if scan.id is distinct from p_scan or scan.id is null then return 'false'::jsonb;end if;
  update platform_private.mobilerun_reply_scans set status='review',results=null,updated_at=clock_timestamp() where id=scan.id;
  return 'true'::jsonb;
 else return null;
 end case;
end $$;
revoke all on function public.mobilerun_reply_worker(uuid,uuid,text,uuid,text,text,text,uuid[]) from public,anon,authenticated;
grant execute on function public.mobilerun_reply_worker(uuid,uuid,text,uuid,text,text,text,uuid[]) to service_role;

-- A single selector result also tells the worker whether reply-specific
-- reconciliation is relevant. With the capability disabled this preserves
-- the original ordinary forwarding RPC count.
create function public.mobilerun_relay_next_work()
returns jsonb language plpgsql security definer set search_path='' as $$
declare tenant uuid; relevant boolean;
begin
 tenant:=public.mobilerun_relay_next_tenant();
 if tenant is null then return null;end if;
 relevant:=exists(select 1 from platform_private.mobilerun_reply_scans where tenant_id=tenant and status in('submitting','running'))
 or (coalesce(platform_private.mobilerun_reply_verified(),false)
  and exists(select 1 from platform_private.mobilerun_reply_scans where tenant_id=tenant and status='queued'));
 return jsonb_build_object('tenantId',tenant,'replyRelevant',relevant);
end $$;
revoke all on function public.mobilerun_relay_next_work() from public,anon,authenticated;
grant execute on function public.mobilerun_relay_next_work() to service_role;

-- A selector is only a hint: another worker may have submitted a reply task
-- since that read. Recheck under the shared acquire lock before any phone call.
create function public.mobilerun_relay_acquire_work(p_tenant uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare l uuid; active uuid; relevant boolean;
begin
 if p_tenant is null then return null;end if;
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 select tenant_id into active from platform_private.mobilerun_reply_scans where status in('submitting','running');
 if active is not null and active<>p_tenant then return null;end if;
 l:=platform_private.mobilerun_relay_acquire(p_tenant);
 if l is null then return null;end if;
 relevant:=active=p_tenant or (coalesce(platform_private.mobilerun_reply_verified(),false) and
   exists(select 1 from platform_private.mobilerun_reply_scans where tenant_id=p_tenant and status='queued'));
 return jsonb_build_object('lease',l,'replyRelevant',coalesce(relevant,false));
end $$;
revoke all on function public.mobilerun_relay_acquire_work(uuid) from public,anon,authenticated;
grant execute on function public.mobilerun_relay_acquire_work(uuid) to service_role;

-- Signed callbacks may wake exactly one already-bound task, but never
-- supply a reply, booking, confirmation or tenant identity.
create or replace function public.mobilerun_relay_webhook_wake_task(p_task text)
returns boolean language plpgsql security definer set search_path='' as $$
begin
 if p_task is null or p_task !~ '^[a-zA-Z0-9-]{1,100}$' then return false;end if;
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 update platform_private.mobilerun_booking_relay_jobs
 set webhook_seen=true where provider_task_id=p_task and status='running' and not webhook_seen;
 if found then return true;end if;
 update platform_private.mobilerun_reply_scans
 set webhook_seen=true where provider_task_id=p_task and status='running' and not webhook_seen;
 return found;
end $$;
notify pgrst,'reload schema';

-- TEST only. Phone 2 may boot on the first durable item. Only the normal
-- drained, leased stop path seals a managed cycle for a single submission.
alter table platform_private.mobilerun_desk_batches
 add column sealed_at timestamptz,
 add column receipt_hash text check(receipt_hash ~ '^[0-9a-f]{64}$'),
 add column received_at timestamptz;
create index mobilerun_desk_unreceived on platform_private.mobilerun_desk_batches(cycle)
 where status<>'closed' and received_at is null;

create function platform_private.mobilerun_desk_wait_for_receipt()
returns boolean language plpgsql set search_path='' as $$
declare current_cycle uuid;
begin
 select phone_cycle into current_cycle from platform_private.mobilerun_reply_runtime
 where singleton and cycle_managed;
 if current_cycle is null then return false;end if;
 update platform_private.mobilerun_desk_batches set sealed_at=clock_timestamp()
 where cycle=current_cycle and status='queued' and sealed_at is null;
 -- A failed or expired batch is never an acknowledgement. In either case
 -- release the boot rather than holding an idle phone indefinitely.
 return exists(select 1 from platform_private.mobilerun_desk_batches
   where cycle=current_cycle and status<>'closed' and received_at is null and expires_at>clock_timestamp());
end $$;
revoke all on function platform_private.mobilerun_desk_wait_for_receipt() from public,anon,authenticated,service_role;

-- Keep both existing atomic stop guards, including the fast path after
-- sending a new/cancelled booking. A stale lease must never seal a batch.
do $patch$
declare d text; f regprocedure;
 needle text:='if platform_private.mobilerun_relay_stop_blocked() then return false;end if;';
begin
 foreach f in array array['platform_private.mobilerun_relay_reserve_stop(uuid,uuid)'::regprocedure,
                         'public.mobilerun_relay_stop_after_receipt(uuid,uuid,uuid)'::regprocedure] loop
  d:=pg_get_functiondef(f);
  if length(d)-length(replace(d,needle,''))<>length(needle) then raise exception 'LINE519_STOP_DRIFT';end if;
  execute replace(d,needle,needle||E'\n if platform_private.mobilerun_desk_wait_for_receipt() then return false;end if;');
 end loop;
 -- Reuse the scheduled work lookup. No extra RPC on ordinary forwarding.
 d:=pg_get_functiondef('public.mobilerun_relay_next_work()'::regprocedure);
 needle:='return jsonb_build_object(''tenantId'',tenant,''replyRelevant'',relevant)';
 if length(d)-length(replace(d,needle,''))<>length(needle) then raise exception 'LINE519_WORK_DRIFT';end if;
 execute replace(d,needle,needle||$hint$ || case when platform_private.mobilerun_desk_pending()
  then '{"deskPending":true}'::jsonb else '{}'::jsonb end$hint$);
end $patch$;

create or replace function public.mobilerun_desk_worker(p_device uuid,p_action text,p_lease uuid default null,p_scan uuid default null,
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
   -- Only the scheduled worker explicitly opts into a warm start.
   if p_reason is distinct from 'parallel' and exists(select 1 from platform_private.mobilerun_booking_relay_lanes l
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
   payload:=jsonb_build_object('scanId',b.id,'taskId',b.task_id,
    'receiptHash',case when b.received_at is null then b.receipt_hash end,'expired',b.submitted_at<clock_timestamp()-interval '5 minutes');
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
  for b in select x.* from platform_private.mobilerun_desk_batches x
   where x.status='queued' and (x.sealed_at is not null or x.expires_at<=clock_timestamp()
     or not exists(select 1 from platform_private.mobilerun_reply_runtime u
       join platform_private.mobilerun_booking_relay_lanes l on l.tenant_id=u.cycle_tenant
       where u.singleton and u.phone_cycle=x.cycle and u.cycle_managed and l.phase in ('starting','owned')))
   order by x.created_at,x.id for update of x nowait loop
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
    -- Compare the complete ordered set at the submission boundary. A
    -- legacy serial submit is allowed only outside the managed handoff.
    and ((x.sealed_at is null and p_reason is null) or p_reason=(
      select string_agg(left(replace(s.reference::text,'-',''),10),' ' order by s.created_at,s.id)
      from platform_private.mobilerun_desk_items i join platform_private.mobilerun_llm_backend_scans s on s.id=i.scan_id
      where i.batch_id=x.id and i.status='pending'))
    and (x.sealed_at is not null or not exists(select 1 from platform_private.mobilerun_reply_runtime u
      join platform_private.mobilerun_booking_relay_lanes l on l.tenant_id=u.cycle_tenant
      where u.singleton and u.phone_cycle=x.cycle and u.cycle_managed and l.phase in ('starting','owned')))
    and (select bool_and(platform_private.mobilerun_desk_current(i.scan_id))
     from platform_private.mobilerun_desk_items i where i.batch_id=x.id and i.status='pending') is true;
  if not found then return 'false'::jsonb;end if;
  update platform_private.mobilerun_desk_runtime set active=p_scan where singleton;
 elsif p_action='bind' and r.active=p_scan and p_task~'^[A-Za-z0-9-]{1,100}$' then
  update platform_private.mobilerun_desk_batches set task_id=p_task,status='running',receipt_hash=p_reason
   where id=p_scan and status='submitting' and task_id is null
     and (p_reason~'^[a-f0-9]{64}$' or (sealed_at is null and p_reason is null));
  return to_jsonb(found);
 elsif p_action='received' and r.phase='owned' and r.active=p_scan then
  update platform_private.mobilerun_desk_batches set received_at=clock_timestamp()
   where id=p_scan and status='running' and task_id=p_task and receipt_hash=p_reason
    and received_at is null and expires_at>clock_timestamp();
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
notify pgrst,'reload schema';

-- TEST #952. A submission is only a comparator. No backfill, chat title,
-- displayed code or provider task outcome can stand in for a native receipt.
create table platform_private.mobilerun_recognition_origins(
 job_id uuid primary key references platform_private.mobilerun_booking_relay_jobs(id) on delete cascade,
 tenant_id uuid not null references platform_private.mobilerun_recognition_settings(tenant_id) on delete cascade,
 destination_id uuid not null, epoch uuid not null, ref uuid not null, revision uuid not null,
 task_id text not null unique, binding bytea check(octet_length(binding)=32),
 started_at timestamptz not null, expires_at timestamptz not null,
 receipt_id text unique, account_id text, room_id text, native_id text,
 unique(account_id,room_id,native_id),
 last_check timestamptz, cycle uuid, operation uuid unique, lease uuid, deadline timestamptz,
 reply_id text, unique(account_id,room_id,reply_id)
);
create index mobilerun_recognition_expiry on platform_private.mobilerun_recognition_origins(expires_at);
create index mobilerun_recognition_due on platform_private.mobilerun_recognition_origins(tenant_id,last_check);
alter table platform_private.mobilerun_recognition_origins enable row level security;
revoke all on platform_private.mobilerun_recognition_origins from public,anon,authenticated,service_role;

create function platform_private.mobilerun_recognition_valid(o platform_private.mobilerun_recognition_origins)
returns boolean language plpgsql volatile set search_path='' as $$
declare shop text; booking uuid; valid boolean;
begin
 if not platform_private.mobilerun_recognition_ready() or o.expires_at<=clock_timestamp() then return false;end if;
 select t.runtime_schema,j.booking_id into shop,booking from platform_private.mobilerun_booking_relay_jobs j
  join platform_private.mobilerun_recognition_settings s using(tenant_id)
  join platform_private.tenants t on t.id=s.tenant_id
  where j.id=o.job_id and j.tenant_id=o.tenant_id and j.provider_task_id=o.task_id
   and j.destination_id=o.destination_id and j.route_epoch=o.epoch
   and s.enabled and s.revision=o.revision and (t.access_revoked_before is null or t.access_revoked_before<s.updated_at)
   and platform_private.mobilerun_quote_source_matches(o.ref,o.tenant_id,j.booking_id,
    o.destination_id,o.epoch,j.chat_name,j.booking_version);
 if not found then return false;end if;
 -- quote_source_matches has already verified the derived merchant schema.
 execute format($member$
  select exists(select 1 from %1$I.bookings b join %1$I.members m on m.id=b.member_id
    where b.id=$1 and m.status='active' and m.line_user_id ~ '^U[0-9a-f]{32}$')
 $member$,shop) into valid using booking;
 return valid is true;
end $$;

-- The existing managed cycle is shared across shop handoffs. A checked
-- original cannot come around again on that boot, even on a lost response.
create function platform_private.mobilerun_recognition_next(warm boolean)
returns platform_private.mobilerun_recognition_origins language plpgsql set search_path='' as $$
declare c uuid; o platform_private.mobilerun_recognition_origins;
begin
 if not platform_private.mobilerun_recognition_ready() then return null;end if;
 if warm then
  select phone_cycle into c from platform_private.mobilerun_reply_runtime where singleton and cycle_managed;
  if c is null then return null;end if;
 end if;
 for o in select x.* from platform_private.mobilerun_recognition_origins x
  join platform_private.mobilerun_recognition_settings s using(tenant_id)
  where s.enabled and x.revision=s.revision and x.receipt_id is not null and x.reply_id is null
  and x.expires_at>clock_timestamp()
  and case when warm then x.cycle is distinct from c
   and (select count(*) from platform_private.mobilerun_recognition_origins r
    where r.cycle=c and r.tenant_id=x.tenant_id and r.destination_id=x.destination_id)<20
   else coalesce(x.last_check,x.started_at)+make_interval(mins=>s.interval_minutes)<=clock_timestamp() end
  order by x.last_check nulls first,x.started_at,x.job_id
 loop
  if platform_private.mobilerun_recognition_valid(o) then return o;end if;
 end loop;
 return null;
end $$;
revoke all on function platform_private.mobilerun_recognition_next(boolean),
 platform_private.mobilerun_recognition_valid(platform_private.mobilerun_recognition_origins)
 from public,anon,authenticated,service_role;

-- Preserve ordinary priority, phase safety and the original lease protocol.
-- Fail the migration on schema drift instead of replacing unrelated clauses.
do $migration$
declare d text; m text;
begin
 d:=pg_get_functiondef('public.mobilerun_relay_next_work()'::regprocedure);
 m:='return jsonb_build_object(''tenantId'',tenant,''replyRelevant'',relevant);';
 if array_length(string_to_array(d,m),1)<>2 then raise exception 'RECOGNITION_RUNTIME_DRIFT';end if;
 execute replace(d,m,'if platform_private.mobilerun_recognition_ready() then
  return jsonb_build_object(''tenantId'',tenant,''replyRelevant'',relevant,''readerRequired'',true);end if; '||m);
 d:=pg_get_functiondef('platform_private.mobilerun_relay_next_tenant_normal()'::regprocedure);
 m:='return coalesce(candidate,owners[1]);';
 if array_length(string_to_array(d,m),1)<>2 then raise exception 'RECOGNITION_NEXT_DRIFT';end if;
 execute replace(d,m,'return coalesce(candidate,(platform_private.mobilerun_recognition_next(owners[1] is not null)).tenant_id,owners[1]);');
 d:=pg_get_functiondef('platform_private.mobilerun_relay_acquire(uuid)'::regprocedure);
 m:='if exists(select 1 from platform_private.mobilerun_booking_relay_lanes where lease_until>clock_timestamp())';
 if array_length(string_to_array(d,m),1)<>2 then raise exception 'RECOGNITION_DEADLINE_DRIFT';end if;
 d:=replace(d,m,m||' or exists(select 1 from platform_private.mobilerun_recognition_origins where deadline>clock_timestamp())');
 m:='and not (coalesce(platform_private.mobilerun_reply_verified(),false)';
 if array_length(string_to_array(d,m),1)<>2 then raise exception 'RECOGNITION_LEASE_DRIFT';end if;
 execute replace(d,m,'and (platform_private.mobilerun_recognition_next(true)).tenant_id is distinct from p_tenant '||m);
 d:=pg_get_functiondef('platform_private.mobilerun_relay_stop_blocked()'::regprocedure);
 m:='select exists(select 1 from platform_private.mobilerun_booking_relay_jobs where stop_review_pending)';
 if array_length(string_to_array(d,m),1)<>2 then raise exception 'RECOGNITION_STOP_DRIFT';end if;
 execute replace(d,m,m||' or (platform_private.mobilerun_recognition_next(true)).job_id is not null
  or exists(select 1 from platform_private.mobilerun_recognition_origins where deadline>clock_timestamp())');
 d:=pg_get_functiondef('platform_private.mobilerun_relay_tick_when_needed()'::regprocedure);
 m:='perform platform_private.mobilerun_oa_prune();';
 if array_length(string_to_array(d,m),1)<>2 then raise exception 'RECOGNITION_CLEANUP_DRIFT';end if;
 execute replace(d,m,m||' delete from platform_private.mobilerun_recognition_origins where expires_at<=clock_timestamp();');
end $migration$;

create function public.mobilerun_recognition_worker(
 p_tenant uuid,p_lease uuid,p_action text,p_job uuid,p_data jsonb
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
 l platform_private.mobilerun_booking_relay_lanes;
 o platform_private.mobilerun_recognition_origins;
 j platform_private.mobilerun_booking_relay_jobs;

 expiry timestamptz; cyc uuid; started timestamptz; identity_fields jsonb; outcome text; ok boolean;
 device constant text:='aa76b478-5d29-4ef0-81da-f5a2ec2f5dc2';
begin
 perform pg_advisory_xact_lock(1936588913,1);
 select * into l from platform_private.mobilerun_booking_relay_lanes
  where tenant_id=p_tenant and lease_id=p_lease and lease_until>clock_timestamp() for update;
 if not found then return null;end if;
 -- A rollback or absent reader configuration must not strand a powered
 -- phone behind remaining observations. This path can only disable access.
 if p_action='suspend' then
  update platform_private.mobilerun_reply_runtime set recognition_until=null where singleton;
  return 'true';
 end if;
 if p_action='record' then
  -- Keep mandatory #895 tracking even if recognition has been disabled or
  -- optional state is unavailable. This is the only record_task call.
  select * into j from platform_private.mobilerun_booking_relay_jobs
   where tenant_id=p_tenant and id=p_job and status='submitting' for update;
  if public.mobilerun_relay_worker(p_tenant,'record_task',p_lease,p_job,p_data->>'taskId')
    is distinct from 'true'::jsonb then return 'false';end if;
  begin
   insert into platform_private.mobilerun_recognition_origins(
    job_id,tenant_id,destination_id,epoch,ref,revision,task_id,binding,started_at,expires_at)
   select j.id,p_tenant,j.destination_id,j.route_epoch,e.reply_reference,c.revision,p_data->>'taskId',
    platform_private.mobilerun_submission_binding(j,e.reply_reference,p_data->>'taskId',p_data->>'messageSha256'),
    j.updated_at,least(r.recognition_until,clock_timestamp()+interval '10 minutes')
   from platform_private.mobilerun_dispatch_events e
    join platform_private.mobilerun_recognition_settings c using(tenant_id)
    cross join platform_private.mobilerun_reply_runtime r
   where e.tenant_id=p_tenant and e.booking_id=j.booking_id and e.event_kind='created' and j.event_kind='created'
    and j.provider_task_id is null and j.submission_binding is null and c.enabled and c.updated_at<=j.updated_at
    and exists(select 1 from platform_private.tenants t where t.id=p_tenant
     and (t.access_revoked_before is null or t.access_revoked_before<c.updated_at))
    and l.phase='owned' and r.singleton and r.cycle_managed and r.phone_cycle is not null
    and r.recognition_until>clock_timestamp() and platform_private.mobilerun_pair_route_current(j)
    and e.reply_reference::text=p_data->>'replyReference' and p_data->>'messageSha256' ~ '^[a-f0-9]{64}$';
  exception when others then raise warning 'RECOGNITION_ORIGIN_UNAVAILABLE';end;
  return 'true';
 end if;
 select recognition_until,phone_cycle into expiry,cyc from platform_private.mobilerun_reply_runtime
  where singleton and cycle_managed for share;
 if p_action='stop' then
  -- The signed reader finished, even if a cancellation, revocation or
  -- changed booking correctly denied the business transaction. Release
  -- only this lease's exact operation. A lost reply never enters this path.
  if p_job is not null and l.phase='owned' and cyc is not null then
   update platform_private.mobilerun_recognition_origins
    set operation=null,lease=null,deadline=null
    where job_id=p_job and tenant_id=p_tenant and cycle=cyc and lease=p_lease
     and operation::text=p_data->>'operationId';
  end if;
  if l.phase<>'owned' or cyc is null or not exists(select 1 from platform_private.mobilerun_recognition_origins where cycle=cyc)
   or platform_private.mobilerun_relay_stop_blocked() then return 'false';end if;
  update platform_private.mobilerun_booking_relay_lanes set phase='stopping' where tenant_id=p_tenant;
  return 'true';
 end if;
 if not l.enabled or not platform_private.mobilerun_recognition_ready() then return null;end if;
 if p_action='start' then
  if l.phase<>'off' or exists(select 1 from platform_private.mobilerun_booking_relay_lanes where phase<>'off')
   or platform_private.mobilerun_relay_ordinary_candidate() is not null
   or exists(select 1 from platform_private.mobilerun_booking_relay_jobs where status in ('submitting','running'))
   or (platform_private.mobilerun_recognition_next(false)).tenant_id is distinct from p_tenant then return 'false';end if;
  update platform_private.mobilerun_booking_relay_lanes set phase='starting',idle_since=null where tenant_id=p_tenant;
  return 'true';
 end if;
 if l.phase<>'owned' or cyc is null or expiry is null then return null;end if;
 if p_action='claim' then
  if exists(select 1 from platform_private.mobilerun_recognition_origins where deadline>clock_timestamp()) then return null;end if;
  if platform_private.mobilerun_relay_ordinary_candidate() is not null
   or exists(select 1 from platform_private.mobilerun_booking_relay_jobs where status in ('submitting','running'))
   then return null;end if;
  o:=platform_private.mobilerun_recognition_next(true);
  if o.tenant_id is distinct from p_tenant then return null;end if;
  started:=clock_timestamp();
  expiry:=least(expiry,o.expires_at,l.lease_until-interval '7 seconds',started+interval '18 seconds');
  if expiry<started+interval '8 seconds' then return null;end if;
  update platform_private.mobilerun_recognition_origins set cycle=cyc,operation=gen_random_uuid(),
    lease=p_lease,deadline=expiry,last_check=started where job_id=o.job_id returning * into o;
 else
  select * into o from platform_private.mobilerun_recognition_origins
   where tenant_id=p_tenant and job_id=p_job for update;
  if not found or not platform_private.mobilerun_recognition_valid(o) then return null;end if;
 end if;
 identity_fields:=jsonb_build_object('tenantId',p_tenant,'jobId',o.job_id,'taskId',o.task_id,'deviceId',device,
  'destinationId',o.destination_id,'routeEpoch',o.epoch,'reference',left(replace(o.ref::text,'-',''),10));
 if p_action in ('origin','seal','unbound') then
  if o.receipt_id is not null or o.binding is null then return null;end if;
  select * into j from platform_private.mobilerun_booking_relay_jobs where id=o.job_id;
  if j.updated_at<l.lease_until-interval '45 seconds' then return null;end if;
  if p_action='origin' then return identity_fields;end if;
  if p_action='unbound' then
   delete from platform_private.mobilerun_recognition_origins where job_id=o.job_id;
   return to_jsonb(platform_private.mobilerun_recognition_finish(p_tenant,p_lease,o.revision,o.job_id,o.ref,
    gen_random_uuid(),'failed',null,null,null,null,null));
  end if;
  if p_data @> identity_fields and p_data->>'direction'='outgoing' and p_data->>'receiptId'<>p_data->>'nativeId'
   and p_data->>'receiptId' ~ '^[a-zA-Z0-9_-]{1,128}$' and p_data->>'accountId' ~ '^[a-zA-Z0-9_-]{1,128}$'
   and p_data->>'roomId' ~ '^[a-zA-Z0-9_-]{1,128}$' and p_data->>'nativeId' ~ '^[a-zA-Z0-9_-]{1,128}$'
   and (p_data->>'sentAt')::timestamptz between o.started_at and j.updated_at
   and o.binding=platform_private.mobilerun_submission_binding(j,o.ref,o.task_id,p_data->>'messageSha256') then
   -- A 1440-minute interval needs room for the first scheduled scan.
   -- Discard the body comparator now, never extend the existing grant.
   select least(expiry,g.expires_at,t.expires_at) into expiry
    from platform_private.mobilerun_contact_grants g join platform_private.tenants t on t.id=g.tenant_id
    where g.tenant_id=p_tenant and g.destination_id=j.destination_id and g.route_epoch=j.route_epoch
     and g.granted_at<=j.created_at and g.expires_at>clock_timestamp() for share of g,t nowait;
   if not found then return 'false';end if;
   update platform_private.mobilerun_recognition_origins set binding=null,receipt_id=p_data->>'receiptId',
    account_id=p_data->>'accountId',room_id=p_data->>'roomId',native_id=p_data->>'nativeId',
    expires_at=least(expiry,clock_timestamp()+interval '25 hours') where job_id=o.job_id;
   return 'true';
  end if;
  return 'false';
 end if;
 identity_fields:=identity_fields||jsonb_build_object('operationId',o.operation,'accountId',o.account_id,
  'roomId',o.room_id,'nativeId',o.native_id,'receiptId',o.receipt_id);
 if p_action='claim' then return identity_fields||jsonb_build_object('expiresAt',o.deadline);end if;
 if p_action is distinct from 'finish' or o.operation is null or o.cycle is distinct from cyc
  or o.lease is distinct from p_lease or o.deadline<=clock_timestamp()
  or (p_data @> identity_fields) is not true then return null;end if;
 outcome:=p_data->>'result';
 if outcome in ('confirmed','review') then
  if (p_data->>'replyId' ~ '^[a-zA-Z0-9_-]{1,128}$' and p_data->>'replyId'<>o.native_id
   and (p_data->>'firstAt')::timestamptz>=o.last_check and (p_data->>'secondAt')::timestamptz<=clock_timestamp()) is not true
   then return null;end if;
 elsif outcome is distinct from 'failed' then return null;end if;
 update platform_private.mobilerun_recognition_origins set operation=null,lease=null,deadline=null,
  reply_id=case when outcome='confirmed' then p_data->>'replyId' end where job_id=o.job_id;
 ok:=platform_private.mobilerun_recognition_finish(p_tenant,p_lease,o.revision,o.job_id,o.ref,o.operation,outcome,
  (p_data->>'firstAt')::timestamptz,(p_data->>'jumpAt')::timestamptz,(p_data->>'secondAt')::timestamptz,
  p_data->'quoteImage',p_data->'originalImage');
 if ok is not true or o.deadline<=clock_timestamp() then raise exception 'RECOGNITION_COMMIT_DECLINED';end if;
 return 'true';
end $$;
revoke all on function public.mobilerun_recognition_worker(uuid,uuid,text,uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.mobilerun_recognition_worker(uuid,uuid,text,uuid,jsonb) to service_role;
notify pgrst,'reload schema';

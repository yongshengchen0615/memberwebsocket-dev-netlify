-- TEST #952. A submission is only a comparator. No backfill, chat title,
-- displayed code or provider task outcome can stand in for a native receipt.
create table platform_private.mobilerun_recognition_origins(
 job_id uuid primary key references platform_private.mobilerun_booking_relay_jobs(id) on delete cascade,
 tenant_id uuid not null references platform_private.mobilerun_recognition_settings(tenant_id) on delete cascade,
 destination_id uuid not null, epoch uuid, ref uuid, revision uuid not null,
 task_id text unique, binding bytea check(octet_length(binding)=32),
 started_at timestamptz not null, expires_at timestamptz not null,
 origin_key bytea check(octet_length(origin_key)=32),
 recipient_key bytea check(octet_length(recipient_key)=32),
 receipt_key bytea unique, native_key bytea unique,
 last_check timestamptz, cycle uuid, operation uuid unique, lease uuid, deadline timestamptz,
 reply_key bytea unique
);
create index mobilerun_recognition_expiry on platform_private.mobilerun_recognition_origins(expires_at);
create index mobilerun_recognition_due on platform_private.mobilerun_recognition_origins(tenant_id,last_check);
alter table platform_private.mobilerun_recognition_origins enable row level security;
revoke all on platform_private.mobilerun_recognition_origins from public,anon,authenticated,service_role;

-- Separate namespace from all diagnostic/trial evidence. The comparator
-- covers the full event and immutable submission facts. Authentication
-- still requires an independent original-send witness at seal and read.
create function platform_private.mobilerun_recognition_binding(
 j platform_private.mobilerun_booking_relay_jobs,ref uuid,task text,body_hash text
) returns bytea language sql stable strict set search_path='' as $$
 select case when body_hash ~ '^[0-9a-f]{64}$' then sha256(convert_to(jsonb_build_array(
  'normal-line-reply/v1',j.tenant_id,j.id,j.booking_id,extract(epoch from j.booking_version),
  j.event_kind,j.destination_id,j.route_epoch,j.chat_name,ref,task,body_hash)::text,'UTF8')) end
$$;
revoke all on function platform_private.mobilerun_recognition_binding(platform_private.mobilerun_booking_relay_jobs,uuid,text,text)
 from public,anon,authenticated,service_role;

-- A LINE rebind does not necessarily update bookings.updated_at or even
-- members.updated_at. Require the original successful member request, then
-- compare a short-lived, event-specific digest through the final transaction.
-- xmin and ctid are equality witnesses only, never clocks or durable IDs.
-- Even a profile-only write or a table rewrite can conservatively disqualify
-- a read. A planner never locks merchant rows. A writer fails closed on busy.
create function platform_private.mobilerun_recognition_recipient(
 j platform_private.mobilerun_booking_relay_jobs,ref uuid,reserve boolean
) returns table(recipient_key bytea,book_until timestamptz)
language plpgsql volatile strict set search_path='' as $$
declare shop text;
begin
 select t.runtime_schema into shop from platform_private.tenants t
  where t.id=j.tenant_id and t.status='active' and t.features->'booking'='true'::jsonb
   and (t.runtime_schema='business_'||replace(t.id::text,'-','')
    or (t.id=public.mobilerun_relay_test_tenant() and t.runtime_schema='business_0870f970075f444dba5388374ffc2706'));
 if not found then return;end if;
 return query execute format($member$
  select sha256(convert_to(jsonb_build_array('normal-line-recipient/v1',$4,$5,$6,b.id,b.member_id,
    m.line_user_id,m.xmin::text,m.ctid::text,a.id,a.xmin::text,a.ctid::text)::text,'UTF8')),
    b.start_at at time zone 'Asia/Taipei'
   from %1$I.bookings b join %1$I.members m on m.id=b.member_id
   join %1$I.booking_audit_events a on a.id=(
    select first_request.id from %1$I.booking_audit_events first_request
     where first_request.target_type='booking' and first_request.target_id=b.id::text
      and first_request.actor_role='member' and first_request.result='success'
      and first_request.action in ('BOOKING_REQUESTED','BOOKING_GROUP_REQUESTED')
     order by first_request.id limit 1)
   where b.id=$1 and b.updated_at=$2 and b.status='pending' and b.confirmed_at is null
    and b.contact_source='member' and b.service_recipient_member_id is null and b.receipt_submission_id is null
    and b.start_at>timezone('Asia/Taipei',clock_timestamp())
    and (b.cancellation_requested_at is null or b.cancellation_reviewed_at is not null)
    and m.status='active' and m.membership_status='active' and m.is_test_account is false
    and m.line_user_id ~ '^U[0-9a-f]{32}$'
    and a.actor_line_user_id=m.line_user_id and a.created_at between b.created_at and $3
    %2$s
 $member$,shop,case when reserve then 'for share of b,m,a nowait' else '' end)
 using j.booking_id,j.booking_version,j.created_at,j.tenant_id,j.id,ref;
exception when lock_not_available or undefined_table or undefined_column or invalid_schema_name then return;
end $$;
revoke all on function platform_private.mobilerun_recognition_recipient(platform_private.mobilerun_booking_relay_jobs,uuid,boolean)
 from public,anon,authenticated,service_role;

create function platform_private.mobilerun_recognition_valid(
 o platform_private.mobilerun_recognition_origins,budget interval default interval '0',reserve boolean default false)
returns boolean language plpgsql volatile set search_path='' as $$
declare until_at timestamptz;
begin
 if o.recipient_key is null or o.expires_at<=clock_timestamp()+budget then return false;end if;
 -- Lock the specific original and its live grants only on a reservation.
 -- A read-only planning pass or the retention job must never lock a booking.
 if reserve then
  perform 1 from platform_private.mobilerun_recognition_origins x
   join platform_private.mobilerun_booking_relay_jobs j on j.id=x.job_id
   join platform_private.tenants t on t.id=x.tenant_id
   join platform_private.mobilerun_contact_grants g on g.tenant_id=t.id
    and g.destination_id=x.destination_id and g.route_epoch=x.epoch
   where x.job_id=o.job_id and x.task_id=o.task_id and x.origin_key=o.origin_key and x.recipient_key=o.recipient_key
    and x.expires_at=o.expires_at and x.reply_key is null
   for share of x,j,t,g nowait;
  if not found then return false;end if;
 end if;
 select least(t.expires_at,g.expires_at,r.recognition_until,o.expires_at,p.book_until)
  into until_at from platform_private.mobilerun_booking_relay_jobs j
  join platform_private.mobilerun_recognition_settings s using(tenant_id)
  join platform_private.tenants t on t.id=s.tenant_id
  join platform_private.mobilerun_contact_grants g on g.tenant_id=t.id
   and g.destination_id=j.destination_id and g.route_epoch=j.route_epoch
  join platform_private.mobilerun_reply_runtime r on r.singleton and r.recognition_until>clock_timestamp()+budget
  join lateral platform_private.mobilerun_recognition_recipient(j,o.ref,reserve) p on p.recipient_key=o.recipient_key
  where j.id=o.job_id and j.tenant_id=o.tenant_id and j.provider_task_id=o.task_id
   and j.destination_id=o.destination_id and j.route_epoch=o.epoch
   and s.enabled and s.revision=o.revision and (t.access_revoked_before is null or t.access_revoked_before<s.updated_at)
   and platform_private.mobilerun_quote_source_matches(o.ref,o.tenant_id,j.booking_id,
    o.destination_id,o.epoch,j.chat_name,j.booking_version);
 return found and until_at>clock_timestamp()+budget;
exception when lock_not_available then return false;
end $$;

-- The existing managed cycle is shared across shop handoffs. A checked
-- original cannot come around again on that boot, even on a lost response.
create function platform_private.mobilerun_recognition_next(warm boolean,reserve boolean default false)
returns platform_private.mobilerun_recognition_origins language plpgsql set search_path='' as $$
declare c uuid; o platform_private.mobilerun_recognition_origins;
 -- Allow two normal 45 s lease windows for startup and the first check.
 -- A warm reader needs its 18 s operation plus the 7 s commit margin.
 budget interval:=case when warm then interval '25 seconds' else interval '90 seconds' end;
begin
 if not platform_private.mobilerun_recognition_ready() then return null;end if;
 if warm then
  select phone_cycle into c from platform_private.mobilerun_reply_runtime where singleton and cycle_managed;
  if c is null then return null;end if;
 end if;
 for o in select x.* from platform_private.mobilerun_recognition_origins x
  join platform_private.mobilerun_recognition_settings s using(tenant_id)
  where s.enabled and x.revision=s.revision and x.origin_key is not null and x.recipient_key is not null and x.reply_key is null
  and x.expires_at>clock_timestamp()+budget
  and case when warm then x.cycle is distinct from c
   and (select count(*) from platform_private.mobilerun_recognition_origins r
    where r.cycle=c and r.tenant_id=x.tenant_id and r.destination_id=x.destination_id)<20
   else s.next_check_at<=clock_timestamp() end
  order by s.next_check_at,x.tenant_id,x.last_check nulls first,x.started_at,x.job_id
 loop
  if platform_private.mobilerun_recognition_valid(o,budget,reserve) then return o;end if;
 end loop;
 return null;
end $$;
revoke all on function platform_private.mobilerun_recognition_next(boolean,boolean),
 platform_private.mobilerun_recognition_valid(platform_private.mobilerun_recognition_origins,interval,boolean)
 from public,anon,authenticated,service_role;

-- Keep replay protection and the phone-cycle fence, but discard source
-- identifiers as soon as this original can no longer be read. The normal
-- maintenance tick also covers off-device cancellations and route changes.
create function platform_private.mobilerun_recognition_clear(p_shop uuid default null)
returns void language plpgsql set search_path='' as $$
begin
 with obsolete as (
  select x.job_id from platform_private.mobilerun_recognition_origins x
   join platform_private.mobilerun_booking_relay_jobs j on j.id=x.job_id
   join platform_private.mobilerun_recognition_settings s on s.tenant_id=x.tenant_id
   where x.task_id is not null and (p_shop is null or x.tenant_id=p_shop)
    and (not s.enabled or s.revision<>x.revision or not platform_private.mobilerun_recognition_ready()
     or x.reply_key is not null or not platform_private.mobilerun_pair_route_current(j)
     or j.status not in ('running','sent')
     or (j.status='sent' and not platform_private.mobilerun_recognition_valid(x)))
    for update of x skip locked
 )
 update platform_private.mobilerun_recognition_origins x
  set origin_key=null,recipient_key=null,task_id=null,binding=null,ref=null,epoch=null
  from obsolete b where b.job_id=x.job_id;
 delete from platform_private.mobilerun_recognition_origins
  where expires_at<=clock_timestamp() and (deadline is null or deadline<=clock_timestamp());
end $$;
revoke all on function platform_private.mobilerun_recognition_clear(uuid) from public,anon,authenticated,service_role;

-- Normal state transitions discard the remaining comparators inside the
-- same transaction. Never wait on an observation or erase its stop fence.
-- Authorization always checks live records, including when pruning is late.
create function platform_private.mobilerun_recognition_forget(shop uuid,booking uuid,destination uuid)
returns void language plpgsql set search_path='' as $$
begin
 if shop is null then return;end if;
 with gone as (
  select x.job_id from platform_private.mobilerun_recognition_origins x
   join platform_private.mobilerun_booking_relay_jobs j on j.id=x.job_id and j.tenant_id=x.tenant_id
   where x.tenant_id=shop and x.task_id is not null and (booking is null or j.booking_id=booking)
    and (destination is null or x.destination_id=destination)
   for update of x nowait
 )
 update platform_private.mobilerun_recognition_origins x
  set origin_key=null,recipient_key=null,task_id=null,binding=null,ref=null,epoch=null
  from gone g where g.job_id=x.job_id;
exception when lock_not_available then raise warning 'RECOGNITION_CLEANUP_DEFERRED';
end $$;
revoke all on function platform_private.mobilerun_recognition_forget(uuid,uuid,uuid)
 from public,anon,authenticated,service_role;

create function platform_private.mobilerun_recognition_withdraw()
returns trigger language plpgsql set search_path='' as $$
declare shop uuid; destination uuid; booking uuid;
begin
 case tg_table_name
  when 'tenants' then shop:=new.id;
  when 'mobilerun_contact_grants' then shop:=old.tenant_id; destination:=old.destination_id;
  when 'mobilerun_destination_bindings' then
   select tenant_id into shop from platform_private.mobilerun_destination_lists where id=old.list_id;
   destination:=old.id;
  when 'mobilerun_dispatch_events' then shop:=new.tenant_id; booking:=new.booking_id;
  else shop:=new.tenant_id;
 end case;
 perform platform_private.mobilerun_recognition_forget(shop,booking,destination);
 return null;
exception when others then
 -- Retention work must not interrupt a cancellation or a withdrawal.
 raise warning 'RECOGNITION_CLEANUP_DEFERRED';return null;
end $$;
revoke all on function platform_private.mobilerun_recognition_withdraw()
 from public,anon,authenticated,service_role;
create trigger recognition_revoke after update of access_revoked_before,status,expires_at,features
 on platform_private.tenants for each row when (
  old.access_revoked_before is distinct from new.access_revoked_before or new.status<>'active'
  or new.expires_at<=clock_timestamp() or new.features->'booking' is distinct from 'true'::jsonb)
 execute function platform_private.mobilerun_recognition_withdraw();
create trigger recognition_binding after update of active on platform_private.mobilerun_destination_bindings
 for each row when (old.active and not new.active) execute function platform_private.mobilerun_recognition_withdraw();
create trigger recognition_route after update of epoch,mode on platform_private.mobilerun_route_modes
 for each row when (old.epoch is distinct from new.epoch or old.mode<>new.mode)
 execute function platform_private.mobilerun_recognition_withdraw();
create trigger recognition_grant after delete on platform_private.mobilerun_contact_grants
 for each row execute function platform_private.mobilerun_recognition_withdraw();
create trigger recognition_grant_change after update on platform_private.mobilerun_contact_grants
 for each row when (new.granted_at<>old.granted_at or new.route_epoch<>old.route_epoch
  or new.destination_id<>old.destination_id or new.tenant_id<>old.tenant_id
  or new.booking_id is distinct from old.booking_id or new.expires_at<=clock_timestamp())
 execute function platform_private.mobilerun_recognition_withdraw();
create trigger recognition_off after update of enabled on platform_private.mobilerun_booking_relay_lanes
 for each row when (old.enabled and not new.enabled) execute function platform_private.mobilerun_recognition_withdraw();
create trigger recognition_change after update of revision,enabled on platform_private.mobilerun_recognition_settings
 for each row when (old.revision<>new.revision or not new.enabled)
 execute function platform_private.mobilerun_recognition_withdraw();
create trigger recognition_cancel after insert on platform_private.mobilerun_dispatch_events
 for each row when (new.event_kind='cancelled') execute function platform_private.mobilerun_recognition_withdraw();

-- Reuse the installed deferred audit trigger. Do not change relay behavior,
-- create a new customer-schema trigger, or enqueue a cancellation request.
do $audit$
declare d text:=pg_get_functiondef('platform_private.mobilerun_relay_member_create()'::regprocedure);
 m text:=$m$ case
  when new.actor_role='member' and new.action in ('BOOKING_REQUESTED','BOOKING_GROUP_REQUESTED')$m$;
begin
 if array_length(string_to_array(d,m),1) is distinct from 2 then raise exception 'RECOGNITION_AUDIT_DRIFT';end if;
 execute replace(d,m,$block$
 if tg_table_name='booking_audit_events' and new.action in ('BOOKING_CONFIRMED','BOOKING_REJECTED',
    'BOOKING_CANCELLATION_REQUESTED','BOOKING_CANCELLATION_APPROVED','BOOKING_CANCELLED','BOOKING_CANCELLED_DIRECT') then
  begin
   perform platform_private.mobilerun_recognition_forget(
    platform_private.mobilerun_relay_event_tenant(tg_table_schema),new.target_id::uuid,null);
  exception when others then raise warning 'RECOGNITION_AUDIT_CLEANUP_DEFERRED';end;
 end if;
$block$||m);
end $audit$;

-- Raw receipt, account, room and native IDs never enter an origin row.
-- The independent witness must supply them again on every observation.
-- LF cannot occur in any accepted identifier. This comparator is not a grant.
create function platform_private.mobilerun_recognition_origin_key(ref uuid,d jsonb)
returns bytea language sql immutable strict set search_path='' as $$
 select case when (d->>'receiptId')<>(d->>'nativeId') and not exists(
   select 1 from unnest(array['accountId','roomId','nativeId','receiptId']) k
    where jsonb_typeof(d->k) is distinct from 'string' or d->>k !~ '^[a-zA-Z0-9_-]{1,128}$'
 ) then sha256(convert_to(concat_ws(chr(10),'normal-line-origin/v1',ref::text,
  d->>'accountId',d->>'roomId',d->>'nativeId',d->>'receiptId'),'UTF8')) end
$$;
revoke all on function platform_private.mobilerun_recognition_origin_key(uuid,jsonb)
 from public,anon,authenticated,service_role;

-- Independently recompute both pixel digests, bind each side to the
-- complete event, single operation and reply, and reject copied evidence.
create function platform_private.mobilerun_recognition_frame(data jsonb,side text)
returns boolean language plpgsql immutable set search_path='' as $$
declare proof jsonb:=data->(side||'Proof'); img jsonb:=data->(side||'Image');
begin
 if side not in ('quote','original') or not platform_private.mobilerun_recognition_crop(img) then return false;end if;
 return (proof->>'frameId' ~ '^[A-Za-z0-9_-]{1,128}$'
  and jsonb_typeof(proof->'frameId')='string'
  and proof=jsonb_build_object('role',side,'frameId',proof->'frameId','operationId',data->'operationId',
   'replyReference',data->'replyReference','replyId',data->'replyId',
   'sha256',encode(sha256(decode(img->>'rgb','base64')),'hex'))) is true;
end $$;
revoke all on function platform_private.mobilerun_recognition_frame(jsonb,text) from public,anon,authenticated,service_role;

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
 -- Only the external cycle's own live lane may reconcile its stop. Never
 -- transfer read or power rights to the shop that happens to be due.
 execute replace(d,m,$next$
  if candidate is not null then return candidate;end if;
  candidate:=(platform_private.mobilerun_recognition_next(owners[1] is not null)).tenant_id;
  if owners[1] is null and candidate is not null then
   return (select case when r.phone_cycle is null or r.cycle_managed then candidate
     when l.enabled and t.status='active' and (t.expires_at is null or t.expires_at>clock_timestamp())
      then r.cycle_tenant end
    from platform_private.mobilerun_reply_runtime r
    left join platform_private.mobilerun_booking_relay_lanes l on l.tenant_id=r.cycle_tenant
    left join platform_private.tenants t on t.id=l.tenant_id where r.singleton);
  end if;
  return coalesce(candidate,owners[1]);
 $next$);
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
 execute replace(d,m,m||' perform platform_private.mobilerun_recognition_clear();');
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
  perform platform_private.mobilerun_recognition_clear();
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
    job_id,tenant_id,destination_id,epoch,ref,revision,task_id,binding,recipient_key,started_at,expires_at)
   select j.id,p_tenant,j.destination_id,j.route_epoch,e.reply_reference,c.revision,p_data->>'taskId',
    platform_private.mobilerun_recognition_binding(j,e.reply_reference,p_data->>'taskId',p_data->>'messageSha256'),
    p.recipient_key,j.updated_at,least(r.recognition_until,clock_timestamp()+interval '10 minutes')
   from platform_private.mobilerun_dispatch_events e
    join platform_private.mobilerun_recognition_settings c using(tenant_id)
    cross join platform_private.mobilerun_reply_runtime r
    cross join lateral platform_private.mobilerun_recognition_recipient(j,e.reply_reference,true) p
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
  perform platform_private.mobilerun_recognition_clear(p_tenant);
  if l.phase<>'owned' or cyc is null or not exists(select 1 from platform_private.mobilerun_recognition_origins where cycle=cyc)
   or platform_private.mobilerun_relay_stop_blocked() then return 'false';end if;
  update platform_private.mobilerun_booking_relay_lanes set phase='stopping' where tenant_id=p_tenant;
  return 'true';
 end if;
 if not l.enabled or not platform_private.mobilerun_recognition_ready() then return null;end if;
 if p_action='start' then
  -- An external owner is released only by the existing stopped observation.
  -- A stopped managed cycle may leave its identifier until the next boot.
  perform 1 from platform_private.mobilerun_reply_runtime
   where singleton and (phone_cycle is null or cycle_managed) for share nowait;
  if not found or l.phase<>'off' or exists(select 1 from platform_private.mobilerun_booking_relay_lanes where phase<>'off')
   or platform_private.mobilerun_relay_ordinary_candidate() is not null
   or exists(select 1 from platform_private.mobilerun_booking_relay_jobs where status in ('submitting','running'))
   or exists(select 1 from platform_private.mobilerun_recognition_origins where deadline>clock_timestamp())
   or (platform_private.mobilerun_recognition_next(false,true)).tenant_id is distinct from p_tenant
   or l.lease_until<=clock_timestamp()+interval '20 seconds' then return 'false';end if;
  update platform_private.mobilerun_booking_relay_lanes set phase='starting',idle_since=null where tenant_id=p_tenant;
  return 'true';
 end if;
 if l.phase<>'owned' or cyc is null or expiry is null then return null;end if;
 if p_action='claim' then
  if exists(select 1 from platform_private.mobilerun_recognition_origins where deadline>clock_timestamp()) then return null;end if;
  if platform_private.mobilerun_relay_ordinary_candidate() is not null
   or exists(select 1 from platform_private.mobilerun_booking_relay_jobs where status in ('submitting','running'))
   then return null;end if;
  o:=platform_private.mobilerun_recognition_next(true,true);
  if o.tenant_id is distinct from p_tenant then return null;end if;
  started:=clock_timestamp();
  expiry:=least(expiry,o.expires_at,l.lease_until-interval '7 seconds',started+interval '18 seconds');
  if expiry<started+interval '18 seconds' then return null;end if;
  -- Advance only this shop on a due claim. Keep the fixed interval grid
  -- across delayed runs and never postpone it for an opportunistic check.
  update platform_private.mobilerun_recognition_settings
   set next_check_at=date_bin(make_interval(mins=>interval_minutes),started,next_check_at)
    +make_interval(mins=>interval_minutes)
   where tenant_id=p_tenant and revision=o.revision and next_check_at<=started;
  update platform_private.mobilerun_recognition_origins set cycle=cyc,operation=gen_random_uuid(),
    lease=p_lease,deadline=expiry,last_check=started where job_id=o.job_id returning * into o;
 else
  select * into o from platform_private.mobilerun_recognition_origins
   where tenant_id=p_tenant and job_id=p_job for update;
  if not found or not platform_private.mobilerun_recognition_valid(o,interval '0',p_action='finish') then return null;end if;
 end if;
 identity_fields:=jsonb_build_object('tenantId',p_tenant,'jobId',o.job_id,'taskId',o.task_id,'deviceId',device,
  'destinationId',o.destination_id,'routeEpoch',o.epoch,'replyReference',o.ref,'reference',left(replace(o.ref::text,'-',''),10));
 if p_action in ('origin','seal','unbound') then
  if o.origin_key is not null or o.binding is null then return null;end if;
  select * into j from platform_private.mobilerun_booking_relay_jobs where id=o.job_id;
  if j.updated_at<l.lease_until-interval '45 seconds' then return null;end if;
  if p_action='origin' then return identity_fields;end if;
  if p_action='unbound' then
   delete from platform_private.mobilerun_recognition_origins where job_id=o.job_id;
   return to_jsonb(platform_private.mobilerun_recognition_finish(p_tenant,p_lease,o.revision,o.job_id,o.ref,
    gen_random_uuid(),'failed',null,null,null,null,null));
  end if;
  if p_data @> identity_fields and p_data->>'direction'='outgoing' and platform_private.mobilerun_recognition_origin_key(o.ref,p_data) is not null
   and (p_data->>'sentAt')::timestamptz between o.started_at and j.updated_at
   and o.binding=platform_private.mobilerun_recognition_binding(j,o.ref,o.task_id,p_data->>'messageSha256') then
   -- A 1440-minute interval needs room for the first scheduled scan.
   -- Discard the body comparator now, never extend the existing grant.
   select least(expiry,g.expires_at,t.expires_at) into expiry
    from platform_private.mobilerun_contact_grants g join platform_private.tenants t on t.id=g.tenant_id
    where g.tenant_id=p_tenant and g.destination_id=j.destination_id and g.route_epoch=j.route_epoch
     and g.granted_at<=j.created_at and g.expires_at>clock_timestamp() for share of g,t nowait;
   if not found then return 'false';end if;
   update platform_private.mobilerun_recognition_origins set binding=null,origin_key=platform_private.mobilerun_recognition_origin_key(o.ref,p_data),
    receipt_key=sha256(convert_to(p_data->>'receiptId','UTF8')),
    native_key=sha256(convert_to(jsonb_build_array(p_data->>'accountId',p_data->>'roomId',p_data->>'nativeId')::text,'UTF8')),
    expires_at=least(expiry,clock_timestamp()+interval '25 hours') where job_id=o.job_id;
   return 'true';
  end if;
  return 'false';
 end if;
 if o.origin_key is null then return null;end if;
 identity_fields:=identity_fields||jsonb_build_object('operationId',o.operation,'originKey',encode(o.origin_key,'hex'));
 if p_action='claim' then return identity_fields||jsonb_build_object('expiresAt',o.deadline);end if;
 if p_action is distinct from 'finish' or o.operation is null or o.cycle is distinct from cyc
  or o.lease is distinct from p_lease or o.deadline<=clock_timestamp()
  or (p_data @> identity_fields) is not true then return null;end if;
 outcome:=p_data->>'result';
 if outcome in ('confirmed','review') then
  if o.origin_key is distinct from platform_private.mobilerun_recognition_origin_key(o.ref,p_data)
   then return null;end if;
  if (platform_private.mobilerun_recognition_frame(p_data,'quote')
   and platform_private.mobilerun_recognition_frame(p_data,'original')
   and p_data#>>'{quoteProof,frameId}'<>p_data#>>'{originalProof,frameId}'
   and p_data#>>'{quoteProof,sha256}'<>p_data#>>'{originalProof,sha256}') is not true then return null;end if;
  if (p_data->>'replyId' ~ '^[a-zA-Z0-9_-]{1,128}$' and p_data->>'replyId'<>p_data->>'nativeId'
   and (p_data->>'firstAt')::timestamptz>=o.last_check and (p_data->>'secondAt')::timestamptz<=clock_timestamp()) is not true
   then return null;end if;
 elsif outcome is distinct from 'failed' then return null;end if;
 update platform_private.mobilerun_recognition_origins set operation=null,lease=null,deadline=null,
  reply_key=case when outcome='confirmed' then
    sha256(convert_to(jsonb_build_array(p_data->>'accountId',p_data->>'roomId',p_data->>'replyId')::text,'UTF8')) end where job_id=o.job_id;
 ok:=platform_private.mobilerun_recognition_finish(p_tenant,p_lease,o.revision,o.job_id,o.ref,o.operation,outcome,
  (p_data->>'firstAt')::timestamptz,(p_data->>'jumpAt')::timestamptz,(p_data->>'secondAt')::timestamptz,
  p_data->'quoteImage',p_data->'originalImage');
 if ok is not true or o.deadline<=clock_timestamp() then raise exception 'RECOGNITION_COMMIT_DECLINED';end if;
 if outcome='confirmed' then perform platform_private.mobilerun_recognition_clear(p_tenant);end if;
 return 'true';
end $$;
revoke all on function public.mobilerun_recognition_worker(uuid,uuid,text,uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.mobilerun_recognition_worker(uuid,uuid,text,uuid,jsonb) to service_role;
notify pgrst,'reload schema';

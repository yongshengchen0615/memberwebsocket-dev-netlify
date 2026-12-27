-- TEST only. Merchant preference, platform readiness and a validated native
-- original are independent conditions. Never re-enable the retired worker.
alter table platform_private.mobilerun_reply_runtime
 add column recognition_until timestamptz check(isfinite(recognition_until));

create function platform_private.mobilerun_recognition_ready()
returns boolean language sql volatile set search_path='' as $$
 select exists(select 1 from platform_private.mobilerun_reply_runtime
  where singleton and recognition_until>clock_timestamp())
$$;
revoke all on function platform_private.mobilerun_recognition_ready() from public,anon,authenticated,service_role;

create table platform_private.mobilerun_recognition_settings(
 tenant_id uuid primary key references platform_private.tenants(id) on delete cascade,
 enabled boolean not null default false,
 interval_minutes integer not null default 60 check(interval_minutes between 1 and 1440),
 next_check_at timestamptz not null check(isfinite(next_check_at)),
 revision uuid not null default gen_random_uuid(),
 updated_at timestamptz not null default clock_timestamp()
);
alter table platform_private.mobilerun_recognition_settings enable row level security;
revoke all on platform_private.mobilerun_recognition_settings from public,anon,authenticated,service_role;

create function public.platform_mobilerun_recognition(
 p_actor text,p_tenant uuid,p_action text,p_enabled boolean,p_interval integer,p_revision uuid
) returns jsonb language plpgsql security definer set search_path='' as $$
declare s platform_private.mobilerun_recognition_settings; anchor_at timestamptz;
begin
 perform platform_private.mobilerun_require_platform_root(p_actor);
 perform 1 from platform_private.tenants where id=p_tenant and status='active'
  and (expires_at is null or expires_at>clock_timestamp()) and features->'booking'='true'::jsonb for share;
 if not found then return null;end if;
 if p_action='save' then
  if p_enabled is null or p_interval is null or p_interval not between 1 and 1440 then return null;end if;
  perform pg_advisory_xact_lock(1936588913,1);
  anchor_at:=clock_timestamp();
  if p_revision is null then
   insert into platform_private.mobilerun_recognition_settings(tenant_id,enabled,interval_minutes,updated_at,next_check_at)
    values(p_tenant,p_enabled,p_interval,anchor_at,anchor_at+make_interval(mins=>p_interval))
    on conflict(tenant_id) do nothing returning * into s;
  else
   update platform_private.mobilerun_recognition_settings
    set enabled=p_enabled,interval_minutes=p_interval,revision=gen_random_uuid(),updated_at=anchor_at,
     next_check_at=anchor_at+make_interval(mins=>p_interval)
    where tenant_id=p_tenant and revision=p_revision returning * into s;
  end if;
  if not found then return null;end if;
 elsif p_action='read' and p_enabled is null and p_interval is null and p_revision is null then
  select * into s from platform_private.mobilerun_recognition_settings where tenant_id=p_tenant;
 else return null;end if;
 return jsonb_build_object('tenantId',p_tenant,'enabled',coalesce(s.enabled,false),
   'intervalMinutes',coalesce(s.interval_minutes,60),'revision',s.revision,
   'ready',platform_private.mobilerun_recognition_ready());
end $$;
revoke all on function public.platform_mobilerun_recognition(text,uuid,text,boolean,integer,uuid) from public,anon,authenticated,service_role;
grant execute on function public.platform_mobilerun_recognition(text,uuid,text,boolean,integer,uuid) to service_role;

-- Keep a single round trip for the ordinary forwarding, quota and preference read.
-- No matching migration on an older database means no new control in that client.
create or replace function public.platform_mobilerun_delivery_controls(p_actor text,p_tenant uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare quota jsonb;
begin
 quota:=public.platform_mobilerun_quota_settings(p_actor,p_tenant,'read',null,null);
 return jsonb_build_object('quota',quota,'forceAllRooms',platform_private.mobilerun_force_room_view(p_tenant),
  'recognition',public.platform_mobilerun_recognition(p_actor,p_tenant,'read',null,null,null));
end $$;

-- Device-side masked crops only. Raw RGB cannot carry image metadata, a link
-- or embedded markup. The private adapter must verify provenance and masking.
create function platform_private.mobilerun_recognition_crop(p jsonb)
returns boolean language plpgsql immutable set search_path='' as $$
declare w integer; h integer;
begin
 if jsonb_typeof(p) is distinct from 'object' or p-'width'-'height'-'rgb'<>'{}'::jsonb
  or jsonb_typeof(p->'width') is distinct from 'number' or jsonb_typeof(p->'height') is distinct from 'number'
  or jsonb_typeof(p->'rgb') is distinct from 'string' or p->>'width' !~ '^[1-9][0-9]{0,3}$'
  or p->>'height' !~ '^[1-9][0-9]{0,3}$' then return false;end if;
 w:=(p->>'width')::integer;h:=(p->>'height')::integer;
 return w<=2048 and h<=2048 and w*h<=160000 and octet_length(p->>'rgb')=w*h*4
  and p->>'rgb' ~ '^[A-Za-z0-9+/]+$';
end $$;
revoke all on function platform_private.mobilerun_recognition_crop(jsonb) from public,anon,authenticated,service_role;

-- Keep only a week of operation metadata for the root review. The existing
-- booking, audit and outbox retain their own lifetimes independently.
create table platform_private.mobilerun_recognition_records(
 operation_id uuid primary key,
 tenant_id uuid not null references platform_private.tenants(id) on delete cascade,
 job_id uuid not null references platform_private.mobilerun_booking_relay_jobs(id) on delete cascade,
 revision uuid not null,
 result text not null check(result in ('confirmed','review','failed')),
 notice_id uuid,
 captured_at timestamptz not null,
 check((result='confirmed')=(notice_id is not null))
);
create index mobilerun_recognition_records_recent on platform_private.mobilerun_recognition_records(tenant_id,captured_at desc);
create index mobilerun_recognition_records_expiry on platform_private.mobilerun_recognition_records(captured_at);
alter table platform_private.mobilerun_recognition_records enable row level security;
revoke all on platform_private.mobilerun_recognition_records from public,anon,authenticated,service_role;

-- Volatile cache. A crash may discard it without affecting the durable
-- booking, audit, outbox or review record. Never authorize from these pixels.
create unlogged table platform_private.mobilerun_recognition_pairs(
 operation_id uuid primary key references platform_private.mobilerun_recognition_records(operation_id) on delete cascade,
 captured_at timestamptz not null,
 expires_at timestamptz not null,
 first_crop jsonb, second_crop jsonb,
 check(expires_at>captured_at and expires_at<=captured_at+interval '2 minutes'),
 check((first_crop is null and second_crop is null) or
       (platform_private.mobilerun_recognition_crop(first_crop) and platform_private.mobilerun_recognition_crop(second_crop)))
);
create index mobilerun_recognition_pairs_expiry on platform_private.mobilerun_recognition_pairs(expires_at);
alter table platform_private.mobilerun_recognition_pairs enable row level security;
revoke all on platform_private.mobilerun_recognition_pairs from public,anon,authenticated,service_role;

-- No new scheduler or device request. Expiration denies reads even if the
-- existing maintenance tick is delayed. Withdrawn settings also invalidate
-- every prior operation, including a later re-enable with a new revision.
create function platform_private.mobilerun_recognition_prune()
returns void language sql volatile set search_path='' as $$
 with expired as (
  select operation_id from platform_private.mobilerun_recognition_pairs
  where expires_at<=clock_timestamp() order by expires_at limit 100 for update skip locked
 )
 delete from platform_private.mobilerun_recognition_pairs e using expired x where e.operation_id=x.operation_id;
 with expired as (
  select operation_id from platform_private.mobilerun_recognition_records
  where captured_at<=statement_timestamp()-interval '7 days' order by captured_at limit 100 for update skip locked
 )
 delete from platform_private.mobilerun_recognition_records e using expired x where e.operation_id=x.operation_id
$$;
revoke all on function platform_private.mobilerun_recognition_prune() from public,anon,authenticated,service_role;

do $patch$
declare
 d text:=pg_get_functiondef('platform_private.mobilerun_relay_tick_when_needed()'::regprocedure);
 marker constant text:='perform platform_private.mobilerun_oa_prune();';
begin
 if array_length(string_to_array(d,marker),1) is distinct from 2 then raise exception 'RECOGNITION_TICK_DRIFT';end if;
 execute replace(d,marker,marker||E'\n  perform platform_private.mobilerun_recognition_prune();');
end $patch$;

-- Internal only. Invoked after worker authentication of this exact original,
-- native jump, reply, device and masked pair. Never accept a browser verdict.
create function platform_private.mobilerun_recognition_finish(
 p_tenant uuid,p_lease uuid,p_revision uuid,p_job uuid,p_ref uuid,p_operation uuid,p_result text,
 p_first_at timestamptz,p_jump_at timestamptz,p_second_at timestamptz,p_first jsonb,p_second jsonb
) returns boolean language plpgsql set search_path='' as $fn$
declare
 j platform_private.mobilerun_booking_relay_jobs;
 shop text; expiry timestamptz; recipient text; note text; receipt uuid; deadline timestamptz;
begin
 -- A failed attempt may carry no pixels at all. In that case this is an
 -- attempt timestamp only. Do not expose a successful capture or quote.
 if p_result='failed' then
  if p_first is not null or p_second is not null or p_jump_at is not null or p_second_at is not null then return false;end if;
  p_first_at:=coalesce(p_first_at,clock_timestamp());
 elsif not platform_private.mobilerun_recognition_crop(p_first) then return false;end if;
 if p_operation is null or p_result is null or p_result not in ('confirmed','review','failed')
  or p_first_at is null or not isfinite(p_first_at) or p_first_at>clock_timestamp()
  or p_first_at<=clock_timestamp()-interval '2 minutes'
  or (p_jump_at is not null and (p_jump_at<=p_first_at or p_jump_at>clock_timestamp()))
  or (p_second is null and (p_second_at is not null or p_result='confirmed'))
  or (p_second is not null and (p_jump_at is null or p_second_at is null or
      p_second_at<=p_jump_at or p_second_at>clock_timestamp() or not platform_private.mobilerun_recognition_crop(p_second)))
  then return false;end if;
 perform pg_advisory_xact_lock(1936588913,1);
 select recognition_until into expiry from platform_private.mobilerun_reply_runtime
  where singleton and recognition_until>clock_timestamp() for share nowait;
 if not found then return false;end if;
 select t.runtime_schema,least(expiry,t.expires_at,p_first_at+interval '2 minutes'),l.lease_until
  into shop,expiry,deadline from platform_private.tenants t
  join platform_private.mobilerun_recognition_settings s on s.tenant_id=t.id and s.enabled and s.revision=p_revision
  join platform_private.mobilerun_booking_relay_lanes l on l.tenant_id=t.id and l.enabled
  where t.id=p_tenant and t.status='active' and (t.expires_at is null or t.expires_at>clock_timestamp())
   and t.features->'booking'='true'::jsonb and l.lease_id=p_lease and l.lease_until>clock_timestamp() and l.phase='owned'
   and (t.access_revoked_before is null or t.access_revoked_before<s.updated_at)
  for share of t,s,l nowait;
 if not found or exists(select 1 from platform_private.mobilerun_recognition_records where operation_id=p_operation)
  then return false;end if;
 select * into j from platform_private.mobilerun_booking_relay_jobs
  where id=p_job and tenant_id=p_tenant and event_kind='created' and status='sent' for share nowait;
 if not found or p_operation in (j.booking_id,p_job,p_lease,p_ref,j.destination_id,p_tenant)
  or not platform_private.mobilerun_quote_source_matches(p_ref,p_tenant,j.booking_id,j.destination_id,
    j.route_epoch,j.chat_name,j.booking_version) then return false;end if;
 select least(expiry,g.expires_at) into expiry from platform_private.mobilerun_contact_grants g
  where g.tenant_id=p_tenant and g.destination_id=j.destination_id and g.route_epoch=j.route_epoch
   and g.granted_at<=j.created_at and g.expires_at>clock_timestamp() for share nowait;
 if not found then return false;end if;
 execute format('lock table %I.booking_audit_events in row exclusive mode nowait',shop);
 execute format($sql$
  select m.line_user_id,coalesce(b.admin_note,'') from %1$I.bookings b join %1$I.members m on m.id=b.member_id
   where b.id=$1 and b.updated_at=$2 and b.status='pending' and m.status='active'
    and m.line_user_id ~ '^U[0-9a-f]{32}$'
   for update of b nowait for share of m nowait
 $sql$,shop) into recipient,note using j.booking_id,j.booking_version;
 if recipient is null or least(expiry,deadline)<=clock_timestamp()
  or not platform_private.mobilerun_quote_source_matches(p_ref,p_tenant,j.booking_id,j.destination_id,
    j.route_epoch,j.chat_name,j.booking_version) then return false;end if;

 if p_result='confirmed' then
  if platform_private.confirm_authorized_merchant_booking(shop,'system:line-quoted-reply',
   j.booking_id,j.booking_version,note,null) is distinct from j.booking_id then raise exception 'RECOGNITION_CONFLICT';end if;
  execute format('set constraints %I.bookings_enqueue_line_notification immediate',shop);
  execute format('set constraints %I.bookings_enqueue_line_notification deferred',shop);
  -- Verify exactly one original member confirmation notice, including the
  -- transaction timestamp and recipient. Unrelated reminders remain untouched.
  execute format($sql$
   select (array_agg(n.id))[1] from %1$I.notice_outbox n
    where n.booking_id=$1 and n.channel='member' and n.event_key like $1::text||':confirmed:%%'
    having count(*)=1 and bool_and(n.recipient=$2 and n.status='pending'
     and n.attempt_count=0 and n.accepted_at is null and n.created_at=now()
     and n.event_key=$1::text||':confirmed:'||now()::text)
    and exists(select 1 from %1$I.booking_audit_events a where a.target_id=$1::text
     and a.target_type='booking' and a.action='BOOKING_CONFIRMED' and a.result='success'
     and a.actor_role='system' and a.actor_line_user_id='system:line-quoted-reply'
     and a.metadata->>'source'='line-quoted-reply' and a.metadata->>'previousStatus'='pending' and a.created_at=now())
  $sql$,shop) into receipt using j.booking_id,recipient;
  if receipt is null then raise exception 'RECOGNITION_NOTICE_CONFLICT';end if;
 end if;

 insert into platform_private.mobilerun_recognition_records
  (operation_id,tenant_id,job_id,revision,result,notice_id,captured_at)
  values(p_operation,p_tenant,p_job,p_revision,p_result,receipt,p_first_at);
 insert into platform_private.mobilerun_recognition_pairs
  (operation_id,captured_at,expires_at,first_crop,second_crop)
  values(p_operation,p_first_at,expiry,
         case when p_second is not null then p_first end,p_second);
 if least(expiry,deadline)<=clock_timestamp() then raise exception 'RECOGNITION_EXPIRED';end if;
 return true;
exception when lock_not_available or unique_violation or raise_exception then
 -- The block rolls back the canonical writer, audit and outbox together.
 return false;
end $fn$;
revoke all on function platform_private.mobilerun_recognition_finish(uuid,uuid,uuid,uuid,uuid,uuid,text,timestamptz,timestamptz,timestamptz,jsonb,jsonb)
 from public,anon,authenticated,service_role;

-- Query the same operation only. List responses never load or return pixels.
-- Recheck the root, live lease-independent shop/route scope and authorization
-- on every detail request, without exporting member, room or job identifiers.
create function public.platform_mobilerun_recognition_evidence(p_actor text,p_tenant uuid,p_operation uuid)
returns jsonb language plpgsql security definer set search_path='' as $fn$
declare
 shop text; e record; item jsonb; items jsonb:='[]'; history jsonb:='[]';
 status_text text; accepted timestamptz; until_at timestamptz;
begin
 perform platform_private.mobilerun_require_platform_root(p_actor);
 if not pg_try_advisory_xact_lock(1936588913,1) then return null;end if;
 select t.runtime_schema,least(t.expires_at,r.recognition_until) into shop,until_at
  from platform_private.tenants t cross join platform_private.mobilerun_reply_runtime r
  where t.id=p_tenant and t.status='active' and t.features->'booking'='true'::jsonb
   and (t.expires_at is null or t.expires_at>clock_timestamp()) and r.singleton
   and (t.runtime_schema='business_'||replace(t.id::text,'-','')
    or (t.id=public.mobilerun_relay_test_tenant() and t.runtime_schema='business_0870f970075f444dba5388374ffc2706'))
  for share of t,r nowait;
 if shop is null then return null;end if;
 for e in
  select r.operation_id,r.result,r.notice_id,r.captured_at,j.booking_id,
    case when p.operation_id is not null and s.enabled and s.revision=r.revision
      and (t.access_revoked_before is null or t.access_revoked_before<s.updated_at)
      and platform_private.mobilerun_recognition_ready()
     then least(p.expires_at,g.expires_at,until_at) end as deadline,
    p.second_crop is null as incomplete
   from platform_private.mobilerun_recognition_records r
   left join platform_private.mobilerun_recognition_pairs p on p.operation_id=r.operation_id
    and p.captured_at=r.captured_at and p.expires_at>clock_timestamp()
   join platform_private.mobilerun_recognition_settings s on s.tenant_id=r.tenant_id
   join platform_private.tenants t on t.id=r.tenant_id
   join platform_private.mobilerun_booking_relay_jobs j on j.id=r.job_id and j.tenant_id=r.tenant_id
   join platform_private.mobilerun_contact_grants g on g.tenant_id=r.tenant_id and g.destination_id=j.destination_id and g.route_epoch=j.route_epoch
   where r.tenant_id=p_tenant and r.captured_at>clock_timestamp()-interval '7 days' and j.event_kind='created' and j.status='sent'
    and (t.access_revoked_before is null or t.access_revoked_before<r.captured_at)
    and (p_operation is null or r.operation_id=p_operation) and platform_private.mobilerun_pair_route_current(j)
   order by r.captured_at desc,r.operation_id limit 20 for share of r,s,j,g nowait
 loop
  status_text:=null;accepted:=null;
  if e.notice_id is not null then
   execute format($sql$
    select case when n.status='accepted' and (n.accepted_at is null or n.accepted_at<b.confirmed_at)
      then 'sending' else n.status end,
     case when n.status='accepted' and n.accepted_at>=b.confirmed_at then n.accepted_at end
    from %1$I.notice_outbox n join %1$I.bookings b on b.id=n.booking_id
    where n.id=$1 and n.booking_id=$2 and n.channel='member' and b.confirmed_by='system:line-quoted-reply'
     and n.event_key like $2::text||':confirmed:%%'
   $sql$,shop) into status_text,accepted using e.notice_id,e.booking_id;
  end if;
  item:=jsonb_build_object('operationId',e.operation_id,'result',e.result,
   'noticeStatus',status_text,'notifiedAt',accepted,
   'capturedAt',floor(extract(epoch from e.captured_at)*1000)::bigint);
  if e.deadline is null or e.deadline<=clock_timestamp() then
   if p_operation is not null then return null;end if;
   history:=history||item;
   continue;
  end if;
  item:=item||jsonb_build_object('missing',case when e.result='failed' then 'first' when e.incomplete then 'second' end,
   'expiresAt',floor(extract(epoch from e.deadline)*1000)::bigint);
  if p_operation is not null then
   return jsonb_build_object('tenantId',p_tenant)||item||
    (select jsonb_build_object('first',first_crop,'second',second_crop)
      from platform_private.mobilerun_recognition_pairs where operation_id=p_operation and expires_at>clock_timestamp());
  end if;
  items:=items||item;
 end loop;
 return case when p_operation is null then jsonb_build_object('tenantId',p_tenant,'items',items,'history',history) end;
exception when lock_not_available then return null;
end $fn$;
revoke all on function public.platform_mobilerun_recognition_evidence(text,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.platform_mobilerun_recognition_evidence(text,uuid,uuid) to service_role;
notify pgrst,'reload schema';

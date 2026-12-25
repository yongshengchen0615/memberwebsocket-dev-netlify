-- First successful member admission notifications for the already verified
-- merchant administrator LINE binding. Consume committed membership audit
-- events rather than changing membership writes or billing any real message
-- on the signup request. Existing member benefit and booking queues are not
-- used to represent this different recipient or event.
create table platform_private.member_join_notice_epoch (
 singleton boolean primary key default true check(singleton),
 enabled_at timestamptz not null default clock_timestamp()
);
insert into platform_private.member_join_notice_epoch(singleton) values(true);

create table platform_private.member_join_notice_events (
 tenant_id uuid not null references platform_private.tenants(id) on delete cascade,
 member_id uuid not null,
 event_at timestamptz not null,
 audit_id text not null,
 observed_at timestamptz not null default clock_timestamp(),
 primary key(tenant_id,member_id)
);
create table platform_private.member_join_admin_notices (
 id uuid primary key default gen_random_uuid(),
 tenant_id uuid not null,
 member_id uuid not null,
 login_line_user_id text not null check(login_line_user_id ~ '^U[0-9a-f]{32}$'),
 messaging_channel_id text not null check(messaging_channel_id ~ '^[0-9]{5,30}$'),
 binding_verified_at timestamptz not null,
 event_at timestamptz not null,
 status text not null default 'pending' check(status in ('pending','sending','sent','failed','cancelled','uncertain')),
 attempt_count integer not null default 0 check(attempt_count between 0 and 3),
 next_attempt_at timestamptz not null default clock_timestamp(),
 lease_until timestamptz,
 accepted_at timestamptz,
 last_result text not null default '',
 unique(tenant_id,member_id,login_line_user_id),
 foreign key(tenant_id,member_id) references platform_private.member_join_notice_events(tenant_id,member_id) on delete cascade
);
create index member_join_admin_notices_due on platform_private.member_join_admin_notices(tenant_id,next_attempt_at,id) where status='pending';
alter table platform_private.member_join_notice_epoch enable row level security;
alter table platform_private.member_join_notice_events enable row level security;
alter table platform_private.member_join_admin_notices enable row level security;
revoke all on table platform_private.member_join_notice_epoch,platform_private.member_join_notice_events,platform_private.member_join_admin_notices from public,anon,authenticated,service_role;
grant select on platform_private.member_join_notice_epoch to service_role;
grant select,insert on platform_private.member_join_notice_events to service_role;
grant select,insert,update on platform_private.member_join_admin_notices to service_role;

create function public.platform_queue_member_join_admin_notices(p_tenant_id uuid,p_limit integer)
returns integer language plpgsql security invoker set search_path='' as $fn$
declare t platform_private.tenants; cutover timestamptz; ev record; added integer; total integer:=0;
begin
 if p_tenant_id is null or p_limit is null or p_limit not between 1 and 50 then
  raise exception 'INVALID_MEMBER_JOIN_NOTICE_SCOPE';
 end if;
 select * into t from platform_private.tenants where id=p_tenant_id;
 if not found or t.status is distinct from 'active'
   or t.runtime_schema is distinct from ('business_'||replace(p_tenant_id::text,'-',''))
   or (t.expires_at is not null and t.expires_at<=clock_timestamp())
   or t.features->>'membership' is distinct from 'true' then return 0;end if;
 select enabled_at into strict cutover from platform_private.member_join_notice_epoch where singleton;
 -- The canonical membership transaction sets joined_at and audit.created_at
 -- using its transaction clock. Reactivation of an older joined member is
 -- not a new admission, nor is a later terms reconsent or test account.
 -- A bounded anti-join avoids missing an earlier transaction which commits
 -- after another. Old/unprocessed rows outside this window are never sent.
 for ev in execute format($sql$
  select m.id member_id,a.audit_id,a.created_at event_at,
      (m.status='active' and m.membership_status='active') eligible
    from %1$I.audit_logs a
    join %1$I.members m on m.id=case when a.target_id~'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      then a.target_id::uuid end
   where a.action='MEMBERSHIP_JOIN_CONSENT' and a.actor_role='member'
     and a.target_type='member' and a.result='success'
     and coalesce(a.detail->>'scope','production')='production'
     and m.line_user_id=a.actor_line_user_id and m.is_test_account is false
     and m.joined_at=a.created_at and a.created_at>=$1
     and not exists(select 1 from platform_private.member_join_notice_events e
       where e.tenant_id=$2 and e.member_id=m.id)
   order by a.created_at,a.audit_id limit $3
 $sql$,t.runtime_schema) using greatest(cutover,clock_timestamp()-interval '24 hours'),t.id,p_limit loop
  insert into platform_private.member_join_notice_events(tenant_id,member_id,event_at,audit_id)
  values(t.id,ev.member_id,ev.event_at,ev.audit_id)
  on conflict(tenant_id,member_id) do nothing;
  if not found then continue;end if;
  -- Booking admin is the established independently-verified manager OA.
  -- A missing/disabled route is not permission to use a member's OA, and a
  -- new binding or grant may not retroactively receive this member's event.
  if ev.eligible is not true or t.features->>'booking' is distinct from 'true' then continue;end if;
  insert into platform_private.member_join_admin_notices(tenant_id,member_id,login_line_user_id,messaging_channel_id,binding_verified_at,event_at)
  select t.id,ev.member_id,recipient.login_line_user_id,recipient.messaging_channel_id,recipient.verified_at,ev.event_at
   from (
    select distinct on(r.notification_line_user_id) r.login_line_user_id,r.messaging_channel_id,r.verified_at
      from platform_private.merchant_notification_recipients r
      join platform_private.merchant_notification_login n on n.tenant_id=r.tenant_id and n.messaging_channel_id=r.messaging_channel_id
      join platform_private.module_notification_routes route on route.tenant_id=r.tenant_id
        and route.feature='booking' and route.purpose='admin' and route.mode='custom' and route.channel_id=r.messaging_channel_id
      where r.tenant_id=t.id and r.status='active' and r.verified_at<=ev.event_at
        and platform_private.notification_admin_allowed(r.login_line_user_id,t.id,ev.event_at)
        and (r.login_line_user_id=t.owner_line_user_id or exists(
          select 1 from platform_private.merchant_admin_grants g where g.tenant_id=t.id and g.login_line_user_id=r.login_line_user_id
            and g.state='active' and g.approved_at<=ev.event_at))
      order by r.notification_line_user_id,(r.login_line_user_id=t.owner_line_user_id) desc,r.login_line_user_id
   ) recipient
   on conflict(tenant_id,member_id,login_line_user_id) do nothing;
  get diagnostics added=row_count;total:=total+added;
 end loop;
 return total;
end $fn$;
revoke all on function public.platform_queue_member_join_admin_notices(uuid,integer) from public,anon,authenticated,service_role;
grant execute on function public.platform_queue_member_join_admin_notices(uuid,integer) to service_role;
notify pgrst,'reload schema';

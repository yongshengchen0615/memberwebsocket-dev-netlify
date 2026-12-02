-- AC-RECIPIENT-010: preserve existing administrator notice debouncing when
-- expanding an owner's confirmed event into approved per-manager outbox rows.
-- Supersedes the initial migration without rewriting an already-applied file.
create or replace function public.platform_notification_admin_fanout(p_tenant_id uuid)
returns integer language plpgsql set search_path='' as $fn$
declare
 t platform_private.tenants;
 c platform_private.merchant_notification_login;
 added integer:=0;
begin
 select * into t from platform_private.tenants where id=p_tenant_id;
 if not found or t.status<>'active'
  or (t.expires_at is not null and t.expires_at<=clock_timestamp()) then return 0;end if;
 select * into c from platform_private.merchant_notification_login where tenant_id=t.id;
 if not found then return 0;end if;
 if not exists(select 1 from platform_private.module_notification_routes route
  where route.tenant_id=t.id and route.feature='booking' and route.purpose='admin'
   and route.mode='custom' and route.channel_id=c.messaging_channel_id) then return 0;end if;

 -- The source chooses only the latest effective owner event per manager and
 -- coalesce key. Pending superseded events must not be sent to managers.
 -- If a manager's notice is still pending, mirror the latest text and delay
 -- before the normal claim step; this preserves member-edit debounce.
 execute format($update$
 with sources as (
  select distinct on (g.login_line_user_id,coalesce(x.coalesce_key,x.event_key))
   x.booking_id,x.event_key,x.message_text,x.coalesce_key,x.next_attempt_at,
   g.login_line_user_id
  from %I.notice_outbox x
  join platform_private.merchant_admin_grants g
   on g.tenant_id=$1 and g.state='active' and g.role='notification_admin'
  join platform_private.merchant_notification_recipients r
   on r.tenant_id=$1 and r.login_line_user_id=g.login_line_user_id
   and r.status='active' and r.messaging_channel_id=$3
  where x.channel='admin' and x.recipient=$2
   and x.status in ('pending','sending','accepted')
   and x.created_at>=g.approved_at
   and x.created_at>clock_timestamp()-interval '6 hours'
  order by g.login_line_user_id,coalesce(x.coalesce_key,x.event_key),
   x.created_at desc,x.id desc
 )
 update %I.notice_outbox m set
   event_key=s.event_key,message_text=s.message_text,
   next_attempt_at=s.next_attempt_at,booking_id=s.booking_id
 from sources s
 where s.coalesce_key is not null and m.coalesce_key=s.coalesce_key
   and m.channel='admin' and m.recipient=s.login_line_user_id
   and m.status='pending' and m.attempt_count=0 and m.first_attempt_at is null
   and not exists(select 1 from %I.notice_outbox duplicate
     where duplicate.id<>m.id and duplicate.channel='admin'
      and duplicate.recipient=s.login_line_user_id and duplicate.event_key=s.event_key)
 $update$,t.runtime_schema,t.runtime_schema,t.runtime_schema)
 using t.id,t.owner_line_user_id,c.messaging_channel_id;

 -- Copy due-at and coalesce key, not only the text. The unique event key
 -- and partial pending-coalesce indexes make reentrant wakes idempotent.
 -- Accepted older events can be followed by a new pending event safely.
 execute format($insert$
 with sources as (
  select distinct on (g.login_line_user_id,coalesce(x.coalesce_key,x.event_key))
   x.booking_id,x.event_key,x.message_text,x.coalesce_key,x.next_attempt_at,
   g.login_line_user_id
  from %I.notice_outbox x
  join platform_private.merchant_admin_grants g
   on g.tenant_id=$1 and g.state='active' and g.role='notification_admin'
  join platform_private.merchant_notification_recipients r
   on r.tenant_id=$1 and r.login_line_user_id=g.login_line_user_id
   and r.status='active' and r.messaging_channel_id=$3
  where x.channel='admin' and x.recipient=$2
   and x.status in ('pending','sending','accepted')
   and x.created_at>=g.approved_at
   and x.created_at>clock_timestamp()-interval '6 hours'
  order by g.login_line_user_id,coalesce(x.coalesce_key,x.event_key),
   x.created_at desc,x.id desc
 )
 insert into %I.notice_outbox
   (booking_id,event_key,channel,recipient,message_text,coalesce_key,next_attempt_at)
 select s.booking_id,s.event_key,'admin',s.login_line_user_id,
   s.message_text,s.coalesce_key,s.next_attempt_at
 from sources s
 on conflict do nothing
 $insert$,t.runtime_schema,t.runtime_schema)
 using t.id,t.owner_line_user_id,c.messaging_channel_id;
 get diagnostics added=row_count;
 return added;
end $fn$;
revoke all on function public.platform_notification_admin_fanout(uuid) from public,anon,authenticated;
grant execute on function public.platform_notification_admin_fanout(uuid) to service_role;

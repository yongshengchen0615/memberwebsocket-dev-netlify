-- This is separate from local frontdesk staff and from merchant OA routing.
-- A shared staff assignment is not a notification binding.
create table platform_private.shared_frontdesk_notice_proofs (
 tenant_id uuid not null,
 staff_id uuid not null,
 source_key text not null check(length(source_key)=64),
 verified_at timestamptz not null default clock_timestamp(),
 primary key(tenant_id,staff_id),
 foreign key(tenant_id,staff_id) references platform_private.shared_frontdesk_grants(tenant_id,staff_id) on delete cascade
);
alter table platform_private.shared_frontdesk_notice_proofs enable row level security;
revoke all on platform_private.shared_frontdesk_notice_proofs from public,anon,authenticated,service_role;

create function platform_private.shared_frontdesk_notice_source(t platform_private.tenants)
returns jsonb language plpgsql stable set search_path='' as $fn$
declare r jsonb;
begin
 r:=platform_private.frontdesk_effective_notification(t);
 if r->>'enabled' is distinct from 'true' or coalesce(r->>'channelId','') !~ '^[0-9]{5,30}$'
   or r->>'key' is null or jsonb_typeof(r->'envelope') is distinct from 'object' then return null;end if;
 -- Invalidate a proof after a source, channel, or encrypted credential change.
 return r||jsonb_build_object('proofKey',encode(sha256(convert_to(jsonb_build_array(
   t.id,r->'mode',r->'key',r->'channelId',r->'credentialTenantId',r->'envelope')::text,'UTF8')),'hex'));
end $fn$;

create function public.platform_shared_frontdesk_notification_route(
 p_slug text,p_actor text,p_channel_id text,p_issuer text,p_issued_at timestamptz
) returns jsonb language plpgsql security definer set search_path='' as $fn$
declare t platform_private.tenants;r jsonb;tid uuid;
begin
 select id into tid from platform_private.tenants where slug=p_slug;
 t:=platform_private.require_shared_frontdesk_store(p_actor,p_channel_id,p_issuer,p_issued_at,tid,'notify');
 r:=platform_private.shared_frontdesk_notice_source(t);
 if r is null then return jsonb_build_object('enabled',false);end if;
 return (r-'key'-'proofKey'-'tracked'-'sourceName')||jsonb_build_object(
   'tenantId',t.id,'key',r->'proofKey','recipientId',p_actor);
end $fn$;

create function public.platform_shared_frontdesk_notification_verify(
 p_slug text,p_actor text,p_channel_id text,p_issuer text,p_issued_at timestamptz,
 p_source_key text,p_profile_user_id text
) returns jsonb language plpgsql security definer set search_path='' as $fn$
declare t platform_private.tenants;s platform_private.shared_frontdesk_staff;r jsonb;tid uuid;
begin
 if p_profile_user_id is distinct from p_actor or coalesce(p_source_key,'') !~ '^[0-9a-f]{64}$'
 then raise exception 'FRONTDESK_OA_REQUIRED';end if;
 select id into tid from platform_private.tenants where slug=p_slug;
 t:=platform_private.require_shared_frontdesk_store(p_actor,p_channel_id,p_issuer,p_issued_at,tid,'notify');
 s:=platform_private.require_shared_frontdesk_staff(p_actor,p_channel_id,p_issuer,p_issued_at);
 perform 1 from platform_private.default_frontdesk_notification where singleton for share;
 r:=platform_private.shared_frontdesk_notice_source(t);
 if r is null or r->>'proofKey' is distinct from p_source_key then raise exception 'FRONTDESK_OA_STALE';end if;
 insert into platform_private.shared_frontdesk_notice_proofs(tenant_id,staff_id,source_key)
 values(t.id,s.id,p_source_key)
 on conflict(tenant_id,staff_id) do update set source_key=excluded.source_key,verified_at=clock_timestamp();
 return jsonb_build_object('verified',true);
end $fn$;

-- Current entitlement+proof projection. Never expose it as a public roster.
create function platform_private.shared_frontdesk_notice_recipients(
 t platform_private.tenants,r jsonb,p_recipient text default null
) returns table(recipient text,verified_at timestamptz,liff_id text)
language sql stable set search_path='' as $fn$
 select s.line_user_id,p.verified_at,cfg.liff_id
 from platform_private.shared_frontdesk_notice_proofs p
 join platform_private.shared_frontdesk_staff s on s.id=p.staff_id and s.status='approved'
 join platform_private.shared_frontdesk_portal cfg on cfg.singleton and cfg.enabled
  and cfg.login_channel_id=s.login_channel_id and cfg.identity_generation=s.identity_generation
 join platform_private.shared_frontdesk_grants g on g.tenant_id=p.tenant_id and g.staff_id=p.staff_id and g.can_notify
 join platform_private.shared_frontdesk_stores st on st.tenant_id=p.tenant_id and st.enabled and st.allow_notify
 join platform_private.shared_frontdesk_merchant_consents c on c.tenant_id=p.tenant_id and c.enabled
 join platform_private.admin_qualifications q on q.applicant_line_user_id=t.owner_line_user_id and q.status='approved'
 where p.tenant_id=t.id and p.source_key=r->>'proofKey'
  and t.status='active' and (t.expires_at is null or t.expires_at>clock_timestamp())
  and t.features->>'booking'='true' and t.features->>'frontdesk'='true'
  and (p_recipient is null or s.line_user_id=p_recipient)
  and p.verified_at>coalesce(greatest(cfg.access_revoked_before,s.access_revoked_before,
    g.access_revoked_before,st.access_revoked_before,c.access_revoked_before,t.access_revoked_before,q.access_revoked_before),'-infinity'::timestamptz)
  -- Keep the original proper local notification if this same LINE account
  -- already receives it, including source-specific proof for tracked routes.
  and not exists (
   select 1 from platform_private.frontdesk_staff local
   left join platform_private.frontdesk_notification_proofs lp on lp.staff_id=local.id
   where local.tenant_id=t.id and local.line_user_id=s.line_user_id
    and local.login_channel_id=t.module_line#>>'{booking,frontdesk,loginChannelId}'
    and local.status='approved' and local.oa_verified_at is not null and local.receive_notifications
    and (r->>'tracked' is distinct from 'true' or lp.source_key=r->>'key')
  );
$fn$;

create function platform_private.shared_frontdesk_notice_booking_current(s text,bid uuid)
returns boolean language plpgsql stable set search_path='' as $fn$
declare allowed boolean;
begin
 if s is null or s !~ '^business_[0-9a-f]{32}$' then return false;end if;
 execute format('select exists(select 1 from %1$I.bookings b where b.id=$1 and b.status=''pending''
   and (b.cancellation_requested_at is null or b.cancellation_reviewed_at is not null)
   and not exists(select 1 from %1$I.members m
    where m.id in (b.member_id,b.service_recipient_member_id) and m.is_test_account is true))',s)
 into allowed using bid;
 return allowed;
end $fn$;

create function platform_private.enqueue_shared_frontdesk_notice()
returns trigger language plpgsql security definer set search_path='' as $fn$
declare t platform_private.tenants;r jsonb;ek text;eid bigint;
begin
 if NEW.status<>'pending' or TG_TABLE_SCHEMA !~ '^business_[0-9a-f]{32}$' then return null;end if;
 select tt.* into t from platform_private.tenants tt
  join platform_private.shared_frontdesk_stores st on st.tenant_id=tt.id and st.enabled and st.allow_notify
  join platform_private.shared_frontdesk_merchant_consents c on c.tenant_id=tt.id and c.enabled
  where tt.runtime_schema=TG_TABLE_SCHEMA;
 if not found then return null;end if;
 if not platform_private.shared_frontdesk_notice_booking_current(TG_TABLE_SCHEMA,NEW.id) then return null;end if;
 if TG_OP='INSERT' then ek:=NEW.id::text||':created';
 else
  execute format('select id from %I.booking_audit_events where target_type=''booking''
    and target_id=$1::text and created_at=$2 and actor_role=''member'' and action=''BOOKING_UPDATED''
    order by id desc limit 1',TG_TABLE_SCHEMA) into eid using NEW.id,NEW.updated_at;
  if eid is null then return null;end if;
  ek:=NEW.id::text||':modified:'||eid::text;
 end if;
 r:=platform_private.shared_frontdesk_notice_source(t);
 if r is null then return null;end if;
 execute format('insert into %I.notice_outbox(booking_id,event_key,channel,recipient,message_text)
    select $1,$2,''shared_frontdesk'',p.recipient,''櫃檯預約通知''
    from platform_private.shared_frontdesk_notice_recipients($3,$4) p
    on conflict(event_key,channel,recipient) do nothing',TG_TABLE_SCHEMA)
 using NEW.id,ek,t,r;
 return null;
end $fn$;

create function platform_private.install_shared_frontdesk_notices(s text)
returns void language plpgsql security definer set search_path='' as $fn$
begin
 if s !~ '^business_[0-9a-f]{32}$' or not exists(select 1 from platform_private.tenants where runtime_schema=s)
 then raise exception 'SHARED_FRONTDESK_NOTICE_SCOPE_INVALID';end if;
 execute format('alter table %I.notice_outbox drop constraint if exists notice_outbox_channel_check',s);
 execute format('alter table %I.notice_outbox add constraint notice_outbox_channel_check
   check(channel in (''admin'',''member'',''frontdesk'',''technician'',''shared_frontdesk'')) not valid',s);
 execute format('drop trigger if exists zz_enqueue_shared_frontdesk_notice on %I.bookings',s);
 execute format('create constraint trigger zz_enqueue_shared_frontdesk_notice after insert or update
   on %I.bookings deferrable initially deferred for each row execute function platform_private.enqueue_shared_frontdesk_notice()',s);
end $fn$;

create function platform_private.provision_shared_frontdesk_notices()
returns trigger language plpgsql security definer set search_path='' as $fn$
begin
 perform platform_private.install_shared_frontdesk_notices(NEW.runtime_schema);
 return null;
end $fn$;
-- Alphabetical trigger order is significant: run after the technician installer.
create trigger zz_provision_shared_frontdesk_notices after update of runtime_schema on platform_private.tenants for each row
 when (new.runtime_schema is not null and old.runtime_schema is distinct from new.runtime_schema)
 execute function platform_private.provision_shared_frontdesk_notices();

do $install$
declare s text;
begin
 for s in select runtime_schema from platform_private.tenants where runtime_schema is not null loop
  perform platform_private.install_shared_frontdesk_notices(s);
 end loop;
end $install$;

create function public.platform_shared_frontdesk_notice_delivery(p_tenant_id uuid,p_id uuid,p_attempt integer)
returns jsonb language plpgsql security definer set search_path='' as $fn$
declare t platform_private.tenants;r jsonb;j record;v record;
begin
 select * into t from platform_private.tenants where id=p_tenant_id;
 if not found or t.runtime_schema is null or t.runtime_schema !~ '^business_[0-9a-f]{32}$' then return null;end if;
 execute format('select booking_id,recipient,created_at from %I.notice_outbox
  where id=$1 and channel=''shared_frontdesk'' and status=''sending'' and attempt_count=$2',t.runtime_schema)
 into j using p_id,p_attempt;
 if j.booking_id is null or not platform_private.shared_frontdesk_notice_booking_current(t.runtime_schema,j.booking_id) then return null;end if;
 r:=platform_private.shared_frontdesk_notice_source(t);
 if r is null then return null;end if;
 select p.* into v from platform_private.shared_frontdesk_notice_recipients(t,r,j.recipient) p;
 if not found or j.created_at<v.verified_at then return null;end if;
 return jsonb_build_object('recipientId',v.recipient,'liffId',v.liff_id,'business',t.slug,
   'mode',r->'mode','envelope',r->'envelope','credentialTenantId',r->'credentialTenantId');
end $fn$;

revoke all on function platform_private.shared_frontdesk_notice_source(platform_private.tenants),
 platform_private.shared_frontdesk_notice_recipients(platform_private.tenants,jsonb,text),
 platform_private.shared_frontdesk_notice_booking_current(text,uuid),
 platform_private.enqueue_shared_frontdesk_notice(),platform_private.install_shared_frontdesk_notices(text),
 platform_private.provision_shared_frontdesk_notices()
 from public,anon,authenticated,service_role;
revoke all on function public.platform_shared_frontdesk_notification_route(text,text,text,text,timestamptz),
 public.platform_shared_frontdesk_notification_verify(text,text,text,text,timestamptz,text,text),
 public.platform_shared_frontdesk_notice_delivery(uuid,uuid,integer) from public,anon,authenticated;
grant execute on function public.platform_shared_frontdesk_notification_route(text,text,text,text,timestamptz),
 public.platform_shared_frontdesk_notification_verify(text,text,text,text,timestamptz,text,text),
 public.platform_shared_frontdesk_notice_delivery(uuid,uuid,integer) to service_role;
notify pgrst,'reload schema';

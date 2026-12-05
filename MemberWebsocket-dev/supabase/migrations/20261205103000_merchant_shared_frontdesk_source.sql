-- A root-selected, merchant-owned LINE entrance and OA. Adoption is pinned
-- to one source generation: replacement never silently redirects a merchant.
create table platform_private.merchant_frontdesk_shared_source (
 singleton boolean primary key default true check(singleton),
 tenant_id uuid references platform_private.tenants(id) on delete set null,
 version integer not null default 1
);
insert into platform_private.merchant_frontdesk_shared_source default values;
create table platform_private.merchant_frontdesk_shared_choices (
 tenant_id uuid primary key references platform_private.tenants(id) on delete cascade,
 source_version integer not null,
 selected_at timestamptz not null default clock_timestamp()
);
alter table platform_private.merchant_frontdesk_shared_source enable row level security;
alter table platform_private.merchant_frontdesk_shared_choices enable row level security;
revoke all on platform_private.merchant_frontdesk_shared_source,
 platform_private.merchant_frontdesk_shared_choices from public,anon,authenticated,service_role;

create function platform_private.merchant_frontdesk_shared_route(p_tenant_id uuid)
returns jsonb language plpgsql stable set search_path='' as $f$
declare t platform_private.tenants;r jsonb;cfg jsonb;n platform_private.module_notification_routes;
begin
 select x.* into t from platform_private.tenants x
 join platform_private.admin_qualifications q on q.applicant_line_user_id=x.owner_line_user_id and q.status='approved'
 where x.id=p_tenant_id and x.status='active' and coalesce(x.expires_at,'infinity')>clock_timestamp()
   and x.runtime_schema is not null and x.features->>'booking'='true' and x.features->>'frontdesk'='true';
 if not found then return null;end if;
 cfg:=t.module_line#>'{booking,frontdesk}';
 if cfg->>'enabled' is distinct from 'true' or cfg->>'sharedOutboundOnly'='true'
   or coalesce(cfg->>'loginChannelId','') !~ '^[0-9]{5,30}$'
   or coalesce(cfg->>'liffId','') !~ '^[0-9]{5,30}-[A-Za-z0-9_-]{1,80}$'
   or split_part(cfg->>'liffId','-',1) is distinct from cfg->>'loginChannelId' then return null;end if;
 select * into n from platform_private.module_notification_routes
 where tenant_id=t.id and feature='booking' and purpose='frontdesk' and mode='custom'
   and verified_at is not null and envelope is not null;
 if not found then return null;end if;
 r:=platform_private.frontdesk_effective_notification(t);
 if r->>'mode' is distinct from 'custom' or r->>'enabled' is distinct from 'true'
  or r->>'channelId' is distinct from n.channel_id then return null;end if;
 return jsonb_build_object('tenantId',t.id,'name',t.name,'business',t.slug,
   'loginChannelId',cfg->>'loginChannelId','liffId',cfg->>'liffId','oaId',r->>'oaId',
   'routeKey',r->>'key','tracked',r->'tracked','verifiedAt',n.verified_at,
   'credentialTenantId',t.id,'mode','borrowed','envelope',n.envelope);
end $f$;

create function public.platform_root_merchant_frontdesk_shared_source(p_actor text,p_action text,p_body jsonb)
returns jsonb language plpgsql security definer set search_path='' as $f$
declare c platform_private.merchant_frontdesk_shared_source;x platform_private.requests;
 target uuid;req uuid;hash text;result jsonb;stores jsonb;r jsonb;
begin
 if not public.platform_is_root_super_admin(p_actor) then raise exception 'PLATFORM_ROOT_REQUIRED';end if;
 if p_action='save' then
  if coalesce(jsonb_typeof(p_body->'tenantId'),'') not in ('null','string')
  then raise exception 'PLATFORM_INVALID_INPUT';end if;
  target:=(p_body->>'tenantId')::uuid;req:=(p_body->>'requestId')::uuid;
  if req is null then raise exception 'PLATFORM_INVALID_INPUT';end if;
  hash:=encode(sha256(convert_to((p_body-'requestId')::text,'UTF8')),'hex');
  perform pg_advisory_xact_lock(hashtextextended(req::text,0));
  select * into x from platform_private.requests where request_id=req;
  if found then
   if x.actor<>p_actor or x.operation<>'merchant_frontdesk_shared_source' or x.payload_hash<>hash
   then raise exception 'PLATFORM_REQUEST_CONFLICT';end if;
   return x.result;
  end if;
  select * into strict c from platform_private.merchant_frontdesk_shared_source where singleton for update;
  if p_body->'expectedVersion' is distinct from to_jsonb(c.version) then raise exception 'PLATFORM_CONFLICT';end if;
  if target is not null then perform 1 from platform_private.tenants where id=target for update;end if;
  if target is not null and platform_private.merchant_frontdesk_shared_route(target) is null
  then raise exception 'MERCHANT_SHARED_FRONTDESK_SOURCE_NOT_READY';end if;
  if c.tenant_id is distinct from target then
   -- Clear any old adoption by the new source itself. Remaining choices are
   -- retained only for display: the new generation invalidates them.
   delete from platform_private.merchant_frontdesk_shared_choices where tenant_id=target;
   update platform_private.merchant_frontdesk_shared_source set tenant_id=target,version=version+1
    where singleton returning * into c;
   insert into platform_private.audit_events(actor,tenant_id,action,detail)
    values(p_actor,target,'MERCHANT_SHARED_FRONTDESK_SOURCE_CHANGED',jsonb_build_object('version',c.version));
  end if;
  result:=jsonb_build_object('version',c.version,'tenantId',c.tenant_id);
  insert into platform_private.requests(request_id,actor,operation,payload_hash,result)
   values(req,p_actor,'merchant_frontdesk_shared_source',hash,result);
  return result;
 elsif p_action is distinct from 'get' then raise exception 'PLATFORM_INVALID_INPUT';end if;
 select * into strict c from platform_private.merchant_frontdesk_shared_source where singleton;
 r:=platform_private.merchant_frontdesk_shared_route(c.tenant_id);
 select coalesce(jsonb_agg(jsonb_build_object('tenantId',t.id,'name',t.name,'business',t.slug)
  order by t.name,t.slug),'[]'::jsonb) into stores from platform_private.tenants t
 where t.status='active' and t.features->>'booking'='true' and t.features->>'frontdesk'='true'
  and platform_private.merchant_frontdesk_shared_route(t.id) is not null;
 return jsonb_build_object('version',c.version,'tenantId',c.tenant_id,'sourceReady',r is not null,'stores',stores);
end $f$;

create function platform_private.merchant_frontdesk_shared_recipients(r jsonb)
returns table(recipient text,valid_since timestamptz) language sql stable set search_path='' as $f$
 select a.line_user_id,greatest(a.oa_verified_at,a.reviewed_at,a.updated_at,p.verified_at,
   (r->>'selectedAt')::timestamptz,(r->>'verifiedAt')::timestamptz)
 from platform_private.frontdesk_staff a
 left join platform_private.frontdesk_notification_proofs p on p.staff_id=a.id
   and p.source_key=r->>'routeKey'
 where a.tenant_id=(r->>'tenantId')::uuid and a.login_channel_id=r->>'loginChannelId'
  and a.status='approved' and a.receive_notifications and a.oa_verified_at is not null
  and a.oa_verified_at>coalesce(a.access_revoked_before,'-infinity'::timestamptz)
  and (r->>'tracked' is distinct from 'true' or p.staff_id is not null)
$f$;

create function public.platform_merchant_frontdesk_shared_choice(
 p_actor text,p_tenant_id uuid,p_issued_at timestamptz,p_action text,p_enabled boolean,p_source_version integer
) returns jsonb language plpgsql security definer set search_path='' as $f$
declare t platform_private.tenants;c platform_private.merchant_frontdesk_shared_source;
 choice platform_private.merchant_frontdesk_shared_choices;r jsonb;active boolean;ready boolean;selected boolean;
begin
 if p_action is null or p_action not in ('get','save') or (p_action='save' and p_enabled is null)
 then raise exception 'PLATFORM_INVALID_INPUT';end if;
 if p_action='save' then
  select * into strict c from platform_private.merchant_frontdesk_shared_source where singleton for share;
 else select * into strict c from platform_private.merchant_frontdesk_shared_source where singleton;end if;
 t:=platform_private.require_merchant_access(p_actor,p_tenant_id,p_issued_at);
 if t.features->>'booking' is distinct from 'true' or t.features->>'frontdesk' is distinct from 'true'
 then raise exception 'FRONTDESK_UNAVAILABLE';end if;
 r:=platform_private.merchant_frontdesk_shared_route(c.tenant_id);
 ready:=r is not null and exists(select 1 from platform_private.merchant_frontdesk_shared_recipients(r));
 if p_action='save' then
  if p_enabled then
   if t.id=c.tenant_id then raise exception 'MERCHANT_SHARED_FRONTDESK_SELF';end if;
   if not ready then raise exception 'MERCHANT_SHARED_FRONTDESK_SOURCE_NOT_READY';end if;
   if c.version is distinct from p_source_version then raise exception 'PLATFORM_CONFLICT';end if;
   insert into platform_private.merchant_frontdesk_shared_choices as prior(tenant_id,source_version)
    values(t.id,c.version) on conflict(tenant_id) do update set
      source_version=excluded.source_version,selected_at=clock_timestamp()
    where prior.source_version<>excluded.source_version;
  else
   delete from platform_private.merchant_frontdesk_shared_choices where tenant_id=t.id;
  end if;
  if found then insert into platform_private.audit_events(actor,tenant_id,action,detail)
   values(p_actor,t.id,'MERCHANT_SHARED_FRONTDESK_SOURCE_CHOICE',jsonb_build_object('enabled',p_enabled,'sourceVersion',c.version));
  end if;
 end if;
 select * into choice from platform_private.merchant_frontdesk_shared_choices where tenant_id=t.id;
 selected:=coalesce(t.id<>c.tenant_id and choice.source_version=c.version,false);
 active:=ready and selected;
 return jsonb_build_object('active',active,'selected',selected,'wasSelected',choice.tenant_id is not null,
   'isSource',coalesce(t.id=c.tenant_id,false),'version',c.version,'sourceReady',ready,
   'sourceName',r->'name','liffId',case when active then r->'liffId' end,
   'business',case when active then r->'business' end);
end $f$;

-- Only routes for an explicit current-generation choice are considered.
create function platform_private.merchant_frontdesk_shared_active(t platform_private.tenants)
returns jsonb language sql stable security definer set search_path='' as $f$
 select r.route||jsonb_build_object('sourceVersion',c.version,'selectedAt',b.selected_at)
 from platform_private.merchant_frontdesk_shared_choices b
 join platform_private.merchant_frontdesk_shared_source c on c.singleton and c.version=b.source_version
 join platform_private.admin_qualifications q on q.applicant_line_user_id=t.owner_line_user_id and q.status='approved'
 cross join lateral (select platform_private.merchant_frontdesk_shared_route(c.tenant_id) as route) r
 where b.tenant_id=t.id and c.tenant_id<>t.id and t.status='active'
   and t.features->>'booking'='true' and t.features->>'frontdesk'='true'
   and coalesce(t.expires_at,'infinity')>clock_timestamp() and r.route is not null
   and exists(select 1 from platform_private.merchant_frontdesk_shared_recipients(r.route))
$f$;

-- The selected provider may not enable another shared notification source, even
-- through a stale admin tab or the previous notification-mode endpoint.
create function platform_private.prevent_source_frontdesk_notification_loop()
returns trigger language plpgsql security definer set search_path='' as $f$
begin
 if new.mode<>'custom' and exists(select 1 from platform_private.merchant_frontdesk_shared_source
    where singleton and tenant_id=new.tenant_id) then raise exception 'MERCHANT_SHARED_FRONTDESK_SELF';end if;
 return new;
end $f$;
create trigger prevent_source_frontdesk_notification_loop before insert or update
 on platform_private.frontdesk_notification_source for each row
 execute function platform_private.prevent_source_frontdesk_notification_loop();

create function platform_private.is_merchant_frontdesk_shared_source(tid uuid)
returns boolean language sql stable security definer set search_path='' as $f$
 select exists(select 1 from platform_private.merchant_frontdesk_shared_source
  where singleton and tenant_id=tid)
$f$;
revoke all on function platform_private.is_merchant_frontdesk_shared_source(uuid) from public,anon,authenticated;
grant execute on function platform_private.is_merchant_frontdesk_shared_source(uuid) to service_role;

create or replace function public.platform_frontdesk_notification_details(p_actor text,p_tenant_id uuid,p_issued_at timestamptz)
returns jsonb language plpgsql set search_path='' as $fn$
declare t platform_private.tenants;r jsonb;d platform_private.default_frontdesk_notification; s platform_private.frontdesk_notification_source;
begin
 t:=platform_private.require_frontdesk_settings_access(p_actor,p_tenant_id,p_issued_at);
 r:=platform_private.frontdesk_effective_notification(t);
 select * into d from platform_private.default_frontdesk_notification where singleton;
 select * into s from platform_private.frontdesk_notification_source where tenant_id=t.id;
 return jsonb_build_object('isMerchantSharedSource',platform_private.is_merchant_frontdesk_shared_source(t.id),'mode',r->'mode','enabled',r->'enabled','defaultAvailable',d.enabled,
  'defaultChannelId',case when d.enabled then d.channel_id end,'defaultOaId',case when d.enabled then d.oa_id end,
  'borrowedSourceTenantId',case when s.mode='borrowed' then s.source_tenant_id end,
  'borrowedSourceName',r->'sourceName','borrowedOaId',case when s.mode='borrowed' then r->'oaId' end,
  'canShare',t.owner_line_user_id=p_actor and r->>'mode'='custom' and r->>'enabled'='true',
  'offeredShares',coalesce((select jsonb_agg(jsonb_build_object('sourceTenantId',g.source_tenant_id,'sourceName',b.data->'sourceName','oaId',b.data->'oaId') order by b.data->>'sourceName')
    from platform_private.frontdesk_notification_shares g
    cross join lateral (select platform_private.frontdesk_borrowable_route(g.source_tenant_id,t.id) data) b
    where g.recipient_tenant_id=t.id and g.active and b.data is not null),'[]'),
  'outgoingShares',case when t.owner_line_user_id=p_actor then coalesce((select jsonb_agg(jsonb_build_object('recipientSlug',target.slug) order by target.slug)
    from platform_private.frontdesk_notification_shares g join platform_private.tenants target on target.id=g.recipient_tenant_id
    where g.source_tenant_id=t.id and g.active),'[]') else '[]'::jsonb end);
end $fn$;

-- Existing shared queue and delivery keep their legacy path when no source
-- was selected. A tagged job can only be sent through the original generation.
create or replace function platform_private.enqueue_shared_frontdesk_notice()
returns trigger language plpgsql security definer set search_path='' as $fn$
declare t platform_private.tenants;r jsonb;chosen jsonb;ek text;eid bigint;
begin
 if NEW.status<>'pending' or TG_TABLE_SCHEMA !~ '^business_[0-9a-f]{32}$' then return null;end if;
 select * into t from platform_private.tenants where runtime_schema=TG_TABLE_SCHEMA;
 if not found then return null;end if;
 chosen:=platform_private.merchant_frontdesk_shared_active(t);
 if chosen is null and not exists (
   select 1 from platform_private.shared_frontdesk_stores st
   join platform_private.shared_frontdesk_merchant_consents c on c.tenant_id=st.tenant_id and c.enabled
   where st.tenant_id=t.id and st.enabled and st.allow_notify
 ) then return null;end if;
 if not platform_private.shared_frontdesk_notice_booking_current(TG_TABLE_SCHEMA,NEW.id) then return null;end if;
 if TG_OP='INSERT' then ek:=NEW.id::text||':created';
 else
  execute format('select id from %I.booking_audit_events where target_type=''booking''
    and target_id=$1::text and created_at=$2 and actor_role=''member'' and action=''BOOKING_UPDATED''
    order by id desc limit 1',TG_TABLE_SCHEMA) into eid using NEW.id,NEW.updated_at;
  if eid is null then return null;end if;
  ek:=NEW.id::text||':modified:'||eid::text;
 end if;
 if chosen is not null then
  execute format('insert into %I.notice_outbox(booking_id,event_key,channel,recipient,message_text)
    select $1,$2,''shared_frontdesk'',p.recipient,$3
    from platform_private.merchant_frontdesk_shared_recipients($4) p
    on conflict(event_key,channel,recipient) do nothing',TG_TABLE_SCHEMA)
  using NEW.id,ek,'merchant-source:'||(chosen->>'sourceVersion'),chosen;
  return null;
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

create or replace function public.platform_shared_frontdesk_notice_delivery(p_tenant_id uuid,p_id uuid,p_attempt integer)
returns jsonb language plpgsql security definer set search_path='' as $fn$
declare t platform_private.tenants;r jsonb;chosen jsonb;j record;v record;
begin
 select * into t from platform_private.tenants where id=p_tenant_id;
 if not found or t.runtime_schema is null or t.runtime_schema !~ '^business_[0-9a-f]{32}$' then return null;end if;
 execute format('select booking_id,recipient,created_at,message_text from %I.notice_outbox
  where id=$1 and channel=''shared_frontdesk'' and status=''sending'' and attempt_count=$2',t.runtime_schema)
 into j using p_id,p_attempt;
 if j.booking_id is null or not platform_private.shared_frontdesk_notice_booking_current(t.runtime_schema,j.booking_id) then return null;end if;
 chosen:=platform_private.merchant_frontdesk_shared_active(t);
 if j.message_text like 'merchant-source:%' then
  if chosen is null or j.message_text is distinct from 'merchant-source:'||(chosen->>'sourceVersion')
   then return null;end if;
  select p.* into v from platform_private.merchant_frontdesk_shared_recipients(chosen) p where p.recipient=j.recipient;
  if not found or j.created_at<v.valid_since then return null;end if;
  return jsonb_build_object('recipientId',v.recipient,'liffId',chosen->'liffId','business',chosen->'business',
    'bookingBusinessName',t.name,'mode',chosen->'mode','envelope',chosen->'envelope',
    'credentialTenantId',chosen->'credentialTenantId');
 end if;
 if chosen is not null then return null;end if;
 r:=platform_private.shared_frontdesk_notice_source(t);
 if r is null then return null;end if;
 select p.* into v from platform_private.shared_frontdesk_notice_recipients(t,r,j.recipient) p;
 if not found or j.created_at<v.verified_at then return null;end if;
 return jsonb_build_object('recipientId',v.recipient,'liffId',v.liff_id,'business',t.slug,
   'mode',r->'mode','envelope',r->'envelope','credentialTenantId',r->'credentialTenantId');
end $fn$;

-- Suppress B's local delivery while B explicitly uses A. Keep grants for
-- reviewing B unchanged and retain fallback to its original settings.
do $guard$
declare def text;anchor text:=' t:=platform_private.frontdesk_tenant(p_tenant_id);';
begin
 select pg_get_functiondef('public.platform_frontdesk_notification_claim_route(uuid,text,uuid,integer)'::regprocedure) into strict def;
 if position(anchor in def)=0 then raise exception 'MERCHANT_SHARED_FRONTDESK_CLAIM_DRIFT';end if;
 execute replace(def,anchor,anchor||$line$
 if platform_private.merchant_frontdesk_shared_active(t) is not null then return '{"allowed":false}';end if;
$line$);
end $guard$;

revoke all on function platform_private.merchant_frontdesk_shared_route(uuid),
 platform_private.merchant_frontdesk_shared_active(platform_private.tenants),
 platform_private.merchant_frontdesk_shared_recipients(jsonb),
 platform_private.prevent_source_frontdesk_notification_loop()
 from public,anon,authenticated,service_role;
-- The existing invoker-only local claim RPC calls this projection.
grant execute on function platform_private.merchant_frontdesk_shared_active(platform_private.tenants) to service_role;
revoke all on function public.platform_root_merchant_frontdesk_shared_source(text,text,jsonb),
 public.platform_merchant_frontdesk_shared_choice(text,uuid,timestamptz,text,boolean,integer)
 from public,anon,authenticated;
grant execute on function public.platform_root_merchant_frontdesk_shared_source(text,text,jsonb),
 public.platform_merchant_frontdesk_shared_choice(text,uuid,timestamptz,text,boolean,integer)
 to service_role;
notify pgrst,'reload schema';

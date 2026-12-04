-- Explicit, revocable source-owner grants. A recipient must then opt in.
-- No credential is copied; no login, staff grant or booking data is shared.
create table platform_private.frontdesk_notification_shares(
 source_tenant_id uuid not null references platform_private.tenants(id) on delete cascade,
 recipient_tenant_id uuid not null references platform_private.tenants(id) on delete cascade,
 active boolean not null default true,
 version integer not null default 1 check(version>0),
 primary key(source_tenant_id,recipient_tenant_id),
 check(source_tenant_id<>recipient_tenant_id)
);
create index frontdesk_notification_shares_recipient on platform_private.frontdesk_notification_shares(recipient_tenant_id) where active;
alter table platform_private.frontdesk_notification_shares enable row level security;
revoke all on platform_private.frontdesk_notification_shares from public,anon,authenticated;
grant select,insert,update on platform_private.frontdesk_notification_shares to service_role;
alter table platform_private.frontdesk_notification_source drop constraint frontdesk_notification_source_mode_check;
alter table platform_private.frontdesk_notification_source add constraint frontdesk_notification_source_mode_check
 check(mode in ('default','custom','borrowed'));
alter table platform_private.frontdesk_notification_source add column source_tenant_id uuid references platform_private.tenants(id) on delete set null;

create function public.platform_frontdesk_share_save(p_actor text,p_tenant_id uuid,p_issued_at timestamptz,
 p_recipient_slug text,p_active boolean,p_request_id uuid,p_payload_hash text)
returns jsonb language plpgsql set search_path='' as $fn$
declare source platform_private.tenants;recipient platform_private.tenants;r platform_private.requests; output jsonb; curr jsonb;
begin
 source:=platform_private.require_frontdesk_settings_access(p_actor,p_tenant_id,p_issued_at);
 if source.owner_line_user_id<>p_actor then raise exception 'BUSINESS_FORBIDDEN';end if;
 if coalesce(p_recipient_slug,'') !~ '^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$' or length(p_recipient_slug) not between 3 and 40
  or p_active is null or p_request_id is null or coalesce(p_payload_hash,'') !~ '^[0-9a-f]{64}$'
 then raise exception 'PLATFORM_INVALID_INPUT';end if;
 perform pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));
 select * into r from platform_private.requests where request_id=p_request_id;
 if found then
  if r.actor<>p_actor or r.operation<>'frontdesk_oa_share:'||source.id or r.payload_hash<>p_payload_hash
    then raise exception 'FRONTDESK_REQUEST_CONFLICT';end if;
  return r.result;
 end if;
 -- No merchant list, no lookup API identifying other owner/merchant data.
 select * into recipient from platform_private.tenants where slug=p_recipient_slug;
 if not found or recipient.id=source.id or (p_active and (recipient.status<>'active'
    or recipient.expires_at<=clock_timestamp() or recipient.features->>'booking' is distinct from 'true'
    or recipient.features->>'frontdesk' is distinct from 'true')) then raise exception 'FRONTDESK_SHARE_UNAVAILABLE';end if;
 if p_active then
  curr:=platform_private.frontdesk_effective_notification(source);
  if curr->>'mode' is distinct from 'custom' or curr->>'enabled' is distinct from 'true'
  then raise exception 'FRONTDESK_SHARE_UNAVAILABLE';end if;
  insert into platform_private.frontdesk_notification_shares(source_tenant_id,recipient_tenant_id) values(source.id,recipient.id)
  on conflict(source_tenant_id,recipient_tenant_id) do update set active=true,version=frontdesk_notification_shares.version+1
  where not frontdesk_notification_shares.active;
 else
  update platform_private.frontdesk_notification_shares set active=false,version=version+1
   where source_tenant_id=source.id and recipient_tenant_id=recipient.id and active;
 end if;
 output:=public.platform_frontdesk_admin(p_actor,p_tenant_id,p_issued_at,'get','{}')||
  jsonb_build_object('shareChange',jsonb_build_object('active',p_active,'recipientSlug',p_recipient_slug));
 insert into platform_private.audit_events(actor,tenant_id,action,detail) values(p_actor,source.id,'FRONTDESK_OA_SHARE_UPDATE',
   jsonb_build_object('recipientTenantId',recipient.id,'active',p_active));
 insert into platform_private.requests(request_id,actor,operation,payload_hash,result)
 values(p_request_id,p_actor,'frontdesk_oa_share:'||source.id,p_payload_hash,output);
 return output;
end $fn$;

create function platform_private.frontdesk_borrowable_route(p_source_tenant_id uuid,p_recipient_tenant_id uuid)
returns jsonb language plpgsql stable set search_path='' as $fn$
declare src platform_private.tenants; n platform_private.module_notification_routes; v integer;
begin
 select g.version into v from platform_private.frontdesk_notification_shares g
  where g.source_tenant_id=p_source_tenant_id and g.recipient_tenant_id=p_recipient_tenant_id and g.active;
 if not found then return null;end if;
 select t.* into src from platform_private.tenants t
 join platform_private.admin_qualifications q on q.applicant_line_user_id=t.owner_line_user_id and q.status='approved'
 where t.id=p_source_tenant_id and t.status='active' and (t.expires_at is null or t.expires_at>clock_timestamp())
   and t.features->>'frontdesk'='true' and t.features->>'booking'='true';
 if not found or src.module_line#>>'{booking,frontdesk,enabled}' is distinct from 'true'
 or exists(select 1 from platform_private.frontdesk_notification_source s where s.tenant_id=src.id and s.mode<>'custom')
 then return null;end if;
 select * into n from platform_private.module_notification_routes
  where tenant_id=src.id and feature='booking' and purpose='frontdesk' and mode='custom'
  and envelope is not null and verified_at is not null;
 if not found then return null;end if;
 return jsonb_build_object('enabled',true,'key',v||':'||(src.module_line#>>'{booking,frontdesk,revision}')||':'||n.channel_id,
  'channelId',n.channel_id,'oaId',src.module_line#>>'{booking,frontdesk,oaId}',
  'credentialTenantId',src.id,'envelope',n.envelope,'sourceName',src.name);
end $fn$;

-- Reuse the established projection for custom/default with no behavior
-- changes; extend its OID to route borrowed credentials under source scope.
do $patch$
declare def text; anchor text:=$old$ if s.mode='default' then$old$;
begin
 select pg_get_functiondef('platform_private.frontdesk_effective_notification(platform_private.tenants)'::regprocedure) into strict def;
 if position(anchor in def)=0 then raise exception 'FRONTDESK_BORROWED_ROUTE_DRIFT';end if;
 def:=replace(def,';cfg jsonb:=',';borrowed jsonb;cfg jsonb:=');
 def:=replace(def,anchor,$new$
 if s.mode='borrowed' then
  borrowed:=platform_private.frontdesk_borrowable_route(s.source_tenant_id,t.id);
  if borrowed is null or cfg->>'enabled' is distinct from 'true' then
   return jsonb_build_object('mode','borrowed','tracked',true,'enabled',false);
  end if;
  return borrowed||jsonb_build_object('mode','borrowed','tracked',true,
   'key','borrowed:'||t.id||':'||s.source_tenant_id||':'||s.version||':'||(borrowed->>'key'));
 end if;
 if s.mode='default' then$new$);
 execute def;
 select pg_get_functiondef('public.platform_frontdesk_admin(text,uuid,timestamptz,text,jsonb)'::regprocedure) into strict def;
 if position($old$where tenant_id=t.id and mode='default';$old$ in def)=0 then raise exception 'FRONTDESK_BORROWED_CUSTOM_DRIFT';end if;
 def:=replace(def,$old$where tenant_id=t.id and mode='default';$old$,
  $new$where tenant_id=t.id and mode in ('default','borrowed');$new$);
 def:=replace(def,$old$set mode='custom',version=version+1$old$,$new$set mode='custom',source_tenant_id=null,version=version+1$new$);
 execute def;
 select pg_get_functiondef('public.platform_frontdesk_default_opt_in(text,uuid,timestamptz,integer,uuid,text,text,text,boolean)'::regprocedure) into strict def;
 if position($old$do update set mode='default',$old$ in def)=0 then raise exception 'FRONTDESK_BORROWED_DEFAULT_DRIFT';end if;
 execute replace(def,$old$do update set mode='default',$old$,$new$do update set mode='default',source_tenant_id=null,$new$);
 select pg_get_functiondef('public.platform_frontdesk_notification_claim_route(uuid,text,uuid,integer)'::regprocedure) into strict def;
 if position($old$'mode',r->'mode','envelope',r->'envelope'$old$ in def)=0 then raise exception 'FRONTDESK_BORROWED_CREDENTIAL_DRIFT';end if;
 execute replace(def,$old$'mode',r->'mode','envelope',r->'envelope'$old$,
  $new$'mode',r->'mode','envelope',r->'envelope','credentialTenantId',r->'credentialTenantId'$new$);
end $patch$;

create or replace function public.platform_frontdesk_notification_details(p_actor text,p_tenant_id uuid,p_issued_at timestamptz)
returns jsonb language plpgsql set search_path='' as $fn$
declare t platform_private.tenants;r jsonb;d platform_private.default_frontdesk_notification; s platform_private.frontdesk_notification_source;
begin
 t:=platform_private.require_frontdesk_settings_access(p_actor,p_tenant_id,p_issued_at);
 r:=platform_private.frontdesk_effective_notification(t);
 select * into d from platform_private.default_frontdesk_notification where singleton;
 select * into s from platform_private.frontdesk_notification_source where tenant_id=t.id;
 return jsonb_build_object('mode',r->'mode','enabled',r->'enabled','defaultAvailable',d.enabled,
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

create function public.platform_frontdesk_borrowed_opt_in(p_actor text,p_tenant_id uuid,p_issued_at timestamptz,
 p_expected_version integer,p_request_id uuid,p_payload_hash text,p_login_channel text,p_liff_id text,p_enabled boolean,p_source_tenant_id uuid)
returns jsonb language plpgsql set search_path='' as $fn$
declare t platform_private.tenants;cfg jsonb;r platform_private.requests;v jsonb; changed boolean;
begin
 t:=platform_private.require_frontdesk_settings_access(p_actor,p_tenant_id,p_issued_at);
 if coalesce(p_login_channel,'') !~ '^[0-9]{5,30}$' or coalesce(p_liff_id,'') !~ '^[0-9]{5,30}-[A-Za-z0-9_-]+$'
  or split_part(p_liff_id,'-',1)<>p_login_channel or p_expected_version is null or p_request_id is null
  or coalesce(p_payload_hash,'') !~ '^[a-f0-9]{64}$' or p_enabled is null
 then raise exception 'PLATFORM_INVALID_INPUT';end if;
 perform pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));
 select * into r from platform_private.requests where request_id=p_request_id;
 if found then
  if r.actor<>p_actor or r.operation<>'frontdesk_borrowed:'||t.id or r.payload_hash<>p_payload_hash
  then raise exception 'FRONTDESK_REQUEST_CONFLICT';end if;
  return r.result;
 end if;
 if t.version<>p_expected_version then raise exception 'PLATFORM_CONFLICT';end if;
 if p_enabled then
  perform 1 from platform_private.frontdesk_notification_shares where source_tenant_id=p_source_tenant_id and recipient_tenant_id=t.id and active for share;
  if not found or platform_private.frontdesk_borrowable_route(p_source_tenant_id,t.id) is null
  then raise exception 'FRONTDESK_SHARE_UNAVAILABLE';end if;
 end if;
 if not p_enabled and not exists(select 1 from platform_private.frontdesk_notification_source
   where tenant_id=t.id and mode='borrowed' and source_tenant_id is not distinct from p_source_tenant_id)
 then raise exception 'FRONTDESK_SHARE_UNAVAILABLE';end if;
 cfg:=coalesce(t.module_line#>'{booking,frontdesk}','{}');
 if cfg->>'loginChannelId' is not null and cfg->>'loginChannelId'<>p_login_channel
 then raise exception 'PLATFORM_IMMUTABLE_IDENTITY';end if;
 if t.module_line->'booking' is null and t.credentials_configured then
  insert into platform_private.module_secrets(tenant_id,feature,envelope,credential_scope)
  select t.id,'booking',x.envelope,'tenant' from platform_private.tenant_secrets x where x.tenant_id=t.id
  on conflict(tenant_id,feature) do nothing;
 end if;
 changed:=not exists(select 1 from platform_private.frontdesk_notification_source x where x.tenant_id=t.id and x.mode='borrowed'
   and x.source_tenant_id is not distinct from p_source_tenant_id) or cfg->>'enabled' is distinct from p_enabled::text;
 cfg:=cfg||jsonb_build_object('loginChannelId',p_login_channel,'liffId',p_liff_id,'enabled',p_enabled,'revision',t.version+1);
 insert into platform_private.frontdesk_notification_source(tenant_id,mode,source_tenant_id,version)
  values(t.id,'borrowed',p_source_tenant_id,1)
  on conflict(tenant_id) do update set mode='borrowed',source_tenant_id=p_source_tenant_id,
   version=platform_private.frontdesk_notification_source.version+case when changed then 1 else 0 end;
 update platform_private.tenants set module_line=jsonb_set(coalesce(module_line,'{}'),'{booking}',
  coalesce(module_line->'booking',jsonb_build_object('line',line_config,'credentialsConfigured',credentials_configured))
  ||jsonb_build_object('frontdesk',cfg)),version=version+1,updated_at=clock_timestamp(),updated_by=p_actor where id=t.id;
 if changed then
  execute format('update %I.notice_outbox set status=''skipped'',last_error=''FRONTDESK_NOTIFICATION_SOURCE_CHANGED''
   where channel=''frontdesk'' and status in (''pending'',''sending'')',t.runtime_schema);
 end if;
 v:=public.platform_frontdesk_admin(p_actor,p_tenant_id,p_issued_at,'get','{}');
 insert into platform_private.requests(request_id,actor,operation,payload_hash,result)
 values(p_request_id,p_actor,'frontdesk_borrowed:'||t.id,p_payload_hash,v);
 insert into platform_private.audit_events(actor,tenant_id,action,detail) values(p_actor,t.id,'FRONTDESK_BORROWED_OPT_IN',
   jsonb_build_object('enabled',p_enabled,'sourceTenantId',p_source_tenant_id));
 return v;
end $fn$;

revoke all on function public.platform_frontdesk_share_save(text,uuid,timestamptz,text,boolean,uuid,text),
 platform_private.frontdesk_borrowable_route(uuid,uuid),
 public.platform_frontdesk_borrowed_opt_in(text,uuid,timestamptz,integer,uuid,text,text,text,boolean,uuid)
 from public,anon,authenticated;
grant execute on function public.platform_frontdesk_share_save(text,uuid,timestamptz,text,boolean,uuid,text),
 platform_private.frontdesk_borrowable_route(uuid,uuid),
 public.platform_frontdesk_borrowed_opt_in(text,uuid,timestamptz,integer,uuid,text,text,text,boolean,uuid) to service_role;
notify pgrst,'reload schema';

-- AC-FD-SHARE-003/004/006: explicit shared Messaging Channel is outbound-only.
-- The persisted route flag is authoritative for SQL triggers (not a client header).
-- Existing notification routes default to exclusive inbound ownership, preserving
-- both webhook routing and per-tenant staff authorization. No owner IDs are changed.
ALTER TABLE platform_private.module_notification_routes
 ADD COLUMN IF NOT EXISTS outbound_only_shared boolean NOT NULL DEFAULT false;

DO $check$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='platform_private.module_notification_routes'::regclass
  AND conname='module_notification_routes_outbound_only_shared_check')
 THEN
  ALTER TABLE platform_private.module_notification_routes ADD CONSTRAINT module_notification_routes_outbound_only_shared_check
   CHECK (NOT outbound_only_shared OR (feature='booking' AND purpose='frontdesk' AND mode='custom'));
 END IF;
END $check$;

CREATE OR REPLACE FUNCTION platform_private.sync_line_channel_owners(p_tenant_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare channels text[];channel text;
begin
 perform pg_advisory_xact_lock(hashtextextended('platform:line-channel-owners',0));
 select array_agg(distinct id order by id) into channels from (
  select t.line_config->>'messagingChannelId' id from platform_private.tenants t join platform_private.tenant_secrets ts on ts.tenant_id=t.id where t.id=p_tenant_id and t.credentials_configured
  union all select m.value->'line'->>'messagingChannelId' from platform_private.tenants t cross join lateral jsonb_each(t.module_line) m
   join platform_private.module_secrets ms on ms.tenant_id=t.id and ms.feature=m.key where t.id=p_tenant_id and m.value->>'credentialsConfigured'='true'
  union all select channel_id from platform_private.module_notification_routes where tenant_id=p_tenant_id and mode='custom' and verified_at is not null and envelope is not null and outbound_only_shared=false
 ) c where id ~ '^[0-9]{5,30}$';
 foreach channel in array coalesce(channels,array[]::text[]) loop
  insert into platform_private.line_channel_owners as existing(channel_id,tenant_id) values(channel,p_tenant_id)
   on conflict(channel_id) do update set tenant_id=excluded.tenant_id where existing.tenant_id=excluded.tenant_id;
  if not found then raise exception 'LINE_CHANNEL_IN_USE';end if;
 end loop;
 delete from platform_private.line_channel_owners where tenant_id=p_tenant_id and not(channel_id=any(coalesce(channels,array[]::text[])));
end $function$
;

CREATE OR REPLACE FUNCTION public.platform_frontdesk_admin(p_actor text, p_tenant_id uuid, p_issued_at timestamp with time zone, p_action text, p_body jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare t platform_private.tenants;s platform_private.frontdesk_staff;r platform_private.requests;v jsonb;hash text;rid uuid;cfg jsonb;pref jsonb;low_time integer;high_time integer;low_duration integer;high_duration integer;
begin
 t:=platform_private.require_merchant_access(p_actor,p_tenant_id,p_issued_at);
 if t.features->>'booking' is distinct from 'true' or t.features->>'frontdesk' is distinct from 'true' then raise exception 'FRONTDESK_UNAVAILABLE';end if;
 if p_action not in ('get','settings.save','preferences.save','rejection-settings.save','staff.save','staff.delete','staff.batch') or p_action is null then raise exception 'PLATFORM_INVALID_INPUT';end if;
 if p_action<>'get' then
  rid:=(p_body->>'requestId')::uuid;hash:=p_body->>'payloadHash';
  if rid is null or hash is null or hash!~'^[a-f0-9]{64}$' then raise exception 'PLATFORM_INVALID_INPUT';end if;
  perform pg_advisory_xact_lock(hashtextextended(rid::text,0));
  select * into r from platform_private.requests where request_id=rid;
  if found then
   if r.actor<>p_actor or r.operation<>'frontdesk:'||t.id||':'||p_action or r.payload_hash<>hash then raise exception 'FRONTDESK_REQUEST_CONFLICT';end if;
   return r.result;
  end if;
 end if;
 if p_action='settings.save' then
  if (p_body->>'expectedVersion')::integer is distinct from t.version then raise exception 'PLATFORM_CONFLICT';end if;
  cfg:=t.module_line->'booking'->'frontdesk';
  if cfg->>'loginChannelId' is not null and (cfg->>'loginChannelId' is distinct from p_body->>'loginChannelId' or cfg->>'liffId' is distinct from p_body->>'liffId') then raise exception 'PLATFORM_IMMUTABLE_IDENTITY';end if;
  if coalesce(p_body->>'loginChannelId','')!~'^[0-9]{5,30}$' or coalesce(p_body->>'liffId','')!~'^[0-9]{5,30}-[A-Za-z0-9_-]+$'
   or split_part(p_body->>'liffId','-',1)<>p_body->>'loginChannelId' or jsonb_typeof(p_body->'enabled') is distinct from 'boolean'
   then raise exception 'PLATFORM_INVALID_INPUT';end if;
  if cfg->>'messagingChannelId' is not null and cfg->>'messagingChannelId' is distinct from p_body->>'messagingChannelId'
   and exists(select 1 from platform_private.frontdesk_staff where tenant_id=t.id) then raise exception 'PLATFORM_IMMUTABLE_IDENTITY';end if;
  -- Every Messaging Channel has exactly one merchant owner, including custom routes.
  if p_body ? 'sharedNotificationOnly' and jsonb_typeof(p_body->'sharedNotificationOnly') is distinct from 'boolean' then raise exception 'PLATFORM_INVALID_INPUT';end if;
  -- Preserve unique inbound Webhook ownership. A merchant must opt in
  -- to reusing a channel as a validated outbound-only frontdesk destination.
  if exists(select 1 from platform_private.line_channel_owners where channel_id=p_body->>'messagingChannelId' and tenant_id<>t.id)
   and coalesce((p_body->>'sharedNotificationOnly')::boolean,false) is distinct from true
   then raise exception 'FRONTDESK_CHANNEL_CONFLICT';end if;
  cfg:=coalesce(cfg,'{}'::jsonb)||jsonb_build_object('loginChannelId',p_body->>'loginChannelId','liffId',p_body->>'liffId','messagingChannelId',p_body->>'messagingChannelId','oaId',coalesce(p_body->>'oaId',cfg->>'oaId'),'revision',t.version+1,'enabled',(p_body->>'enabled')::boolean,'sharedNotificationOnly',coalesce((p_body->>'sharedNotificationOnly')::boolean,false),'featureRevokedBefore',cfg->'featureRevokedBefore');
  if not(t.module_line ? 'booking') and t.credentials_configured then
   insert into platform_private.module_secrets(tenant_id,feature,envelope,credential_scope)
    select t.id,'booking',x.envelope,'tenant' from platform_private.tenant_secrets x where x.tenant_id=t.id
    on conflict(tenant_id,feature) do nothing;
  end if;
  insert into platform_private.module_notification_routes(tenant_id,feature,purpose,mode,channel_id,envelope,verified_at,outbound_only_shared)
   values(t.id,'booking','frontdesk',case when (p_body->>'enabled')::boolean then 'custom' else 'disabled' end,p_body->>'messagingChannelId',p_body->'envelope',clock_timestamp(),
   (p_body->>'enabled')::boolean and coalesce((p_body->>'sharedNotificationOnly')::boolean,false))
   on conflict(tenant_id,feature,purpose) do update set mode=excluded.mode,channel_id=excluded.channel_id,envelope=coalesce(nullif(excluded.envelope,'null'),module_notification_routes.envelope),verified_at=excluded.verified_at,outbound_only_shared=excluded.outbound_only_shared,updated_at=clock_timestamp();
  update platform_private.tenants set module_line=jsonb_set(module_line,'{booking}',coalesce(module_line->'booking',jsonb_build_object('line',line_config,'credentialsConfigured',credentials_configured))||jsonb_build_object('frontdesk',cfg,'notifications',coalesce(module_line->'booking'->'notifications','{}')||jsonb_build_object('frontdesk',jsonb_build_object('mode',case when (p_body->>'enabled')::boolean then 'custom' else 'disabled' end,'channelId',p_body->>'messagingChannelId','verifiedAt',clock_timestamp())))),version=version+1,updated_at=clock_timestamp(),updated_by=p_actor where id=t.id returning * into t;

 elsif p_action='preferences.save' then
  if (p_body->>'expectedVersion')::integer is distinct from t.version then raise exception 'PLATFORM_CONFLICT';end if;

  pref:=p_body->'preferences';
  if jsonb_typeof(pref) is distinct from 'object'
     or jsonb_typeof(pref->'pageTitle') is distinct from 'string'
     or length(pref->>'pageTitle')>60
     or (pref->>'pageTitle') ~ '[[:cntrl:]]'
  then raise exception 'PLATFORM_INVALID_INPUT';end if;
  pref:=jsonb_build_object('pageTitle',btrim(pref->>'pageTitle'));
  update platform_private.tenants
    set module_line=jsonb_set(coalesce(module_line,'{}'::jsonb),'{booking}',
      coalesce(module_line->'booking','{}'::jsonb)||jsonb_build_object(
        'frontdesk',coalesce(module_line#>'{booking,frontdesk}','{}'::jsonb)||pref),true),
      version=version+1,updated_at=clock_timestamp(),updated_by=p_actor
    where id=t.id and version=t.version returning * into t;
  if not found then raise exception 'PLATFORM_CONFLICT';end if;
 elsif p_action='rejection-settings.save' then
  if (p_body->>'expectedVersion')::integer is distinct from t.version then raise exception 'PLATFORM_CONFLICT';end if;
  pref:=platform_private.validate_frontdesk_rejection_settings(
   p_body->'rejectionSettings',
   coalesce(t.module_line#>'{booking,frontdesk,rejectionSettings}',platform_private.frontdesk_rejection_defaults())
  );
  update platform_private.tenants
    set module_line=jsonb_set(coalesce(module_line,'{}'::jsonb),'{booking}',
      coalesce(module_line->'booking','{}'::jsonb)||jsonb_build_object(
        'frontdesk',coalesce(module_line#>'{booking,frontdesk}','{}'::jsonb)||jsonb_build_object('rejectionSettings',pref)),true),
      version=version+1,updated_at=clock_timestamp(),updated_by=p_actor
    where id=t.id and version=t.version returning * into t;
  if not found then raise exception 'PLATFORM_CONFLICT';end if;
 elsif p_action='staff.delete' then
  -- Lock the existing application, validate its optimistic version and revoke
  -- every tenant-scoped frontdesk entitlement in the same transaction.
  select * into s from platform_private.frontdesk_staff
   where id=(p_body->>'staffId')::uuid and tenant_id=t.id for update;
  if not found then raise exception 'FRONTDESK_NOT_FOUND';end if;
  if s.version is distinct from (p_body->>'expectedVersion')::integer then raise exception 'PLATFORM_CONFLICT';end if;
  -- Delete frontdesk-specific deliveries and subscription; do not delete bookings.
  execute format('delete from %I.notice_outbox where channel=''frontdesk'' and recipient=$1',t.runtime_schema)
   using s.line_user_id;
  execute format('delete from %I.frontdesk_notice_recipients where line_user_id=$1',t.runtime_schema)
   using s.line_user_id;
  -- Remove applicant's sensitive booking-response replay cache, retaining
  -- immutable merchant booking and audit history.
  delete from platform_private.requests
   where actor=s.line_user_id and operation='frontdesk:booking:'||t.id;
  -- Historical merchant idempotency snapshots must not re-expose removed staff.
  update platform_private.requests pr
   set result=jsonb_set(pr.result,'{staff}',coalesce(
    (select jsonb_agg(item) from jsonb_array_elements(pr.result->'staff') item
      where item->>'id'<>s.id::text),'[]'::jsonb))
   where pr.operation like 'frontdesk:'||t.id::text||':%'
     and jsonb_typeof(pr.result->'staff')='array'
     and pr.result->'staff' @> jsonb_build_array(jsonb_build_object('id',s.id));
  delete from platform_private.frontdesk_staff where id=s.id and tenant_id=t.id;
 
 elsif p_action='staff.batch' then
  -- Local block declarations avoid dependency on historical function headers.
  declare item jsonb;
  begin
  if (p_body->>'expectedVersion')::integer is distinct from t.version then raise exception 'PLATFORM_CONFLICT';end if;
  if jsonb_typeof(p_body->'updates') is distinct from 'array'
   or jsonb_array_length(p_body->'updates') not between 1 and 100
  then raise exception 'PLATFORM_INVALID_INPUT';end if;
  if exists(select 1 from jsonb_array_elements(p_body->'updates') entry
   group by entry->>'staffId' having count(*)>1)
  then raise exception 'PLATFORM_INVALID_INPUT';end if;
  -- Lock rows in stable UUID order. A failure rolls back all prior updates,
  -- recipient synchronization, outbox skips and the audit event together.
  for item in select value from jsonb_array_elements(p_body->'updates') order by value->>'staffId' loop
   if jsonb_typeof(item) is distinct from 'object'
    or jsonb_typeof(item->'staffId') is distinct from 'string'
    or (item->>'staffId')!~'^[0-9a-fA-F-]{36}$'
    or jsonb_typeof(item->'expectedVersion') is distinct from 'number'
    or (item->>'expectedVersion')!~'^[0-9]{1,10}$'
    or coalesce(item->>'status','') not in ('approved','rejected','suspended')
    or coalesce(item->>'permissionMode','') not in ('notify_only','review')
    or jsonb_typeof(item->'allowNotificationToggle') is distinct from 'boolean'
   then raise exception 'PLATFORM_INVALID_INPUT';end if;
   select * into s from platform_private.frontdesk_staff
    where id=(item->>'staffId')::uuid and tenant_id=t.id for update;
   if not found then raise exception 'FRONTDESK_NOT_FOUND';end if;
   if s.version is distinct from (item->>'expectedVersion')::integer then raise exception 'PLATFORM_CONFLICT';end if;
   if item->>'status'='approved' and s.oa_verified_at is null then raise exception 'FRONTDESK_OA_REQUIRED';end if;
   update platform_private.frontdesk_staff set
    status=item->>'status',
    permission_mode=item->>'permissionMode',
    allow_notification_toggle=(item->>'allowNotificationToggle')::boolean,
    version=version+1,
    access_revoked_before=case when item->>'status'<>'approved' then clock_timestamp() else access_revoked_before end,
    reviewed_by=p_actor,reviewed_at=clock_timestamp(),updated_at=clock_timestamp()
    where id=s.id;
   if item->>'status'<>'approved' then
    execute format('update %I.notice_outbox set status=''skipped'',last_error=''FRONTDESK_ACCESS_REVOKED'' where channel=''frontdesk'' and recipient=$1 and status in (''pending'',''sending'')',t.runtime_schema)
     using s.line_user_id;
   end if;
  end loop;
  end;
 elsif p_action='staff.save' then
  select * into s from platform_private.frontdesk_staff where id=(p_body->>'staffId')::uuid and tenant_id=t.id for update;
  if not found then raise exception 'FRONTDESK_NOT_FOUND';end if;
  if s.version is distinct from (p_body->>'expectedVersion')::integer then raise exception 'PLATFORM_CONFLICT';end if;
  if coalesce(p_body->>'status','') not in ('approved','rejected','suspended') or coalesce(p_body->>'permissionMode','') not in ('notify_only','review') then raise exception 'PLATFORM_INVALID_INPUT';end if;
  if p_body ? 'allowNotificationToggle' and jsonb_typeof(p_body->'allowNotificationToggle') is distinct from 'boolean' then raise exception 'PLATFORM_INVALID_INPUT';end if;
   if p_body ? 'allowNotificationToggle' and jsonb_typeof(p_body->'allowNotificationToggle') is distinct from 'boolean' then raise exception 'PLATFORM_INVALID_INPUT';end if;
   if p_body->>'status'='approved' and s.oa_verified_at is null then raise exception 'FRONTDESK_OA_REQUIRED';end if;
  update platform_private.frontdesk_staff set status=p_body->>'status',permission_mode=p_body->>'permissionMode',allow_notification_toggle=coalesce((p_body->>'allowNotificationToggle')::boolean,allow_notification_toggle),version=version+1,
   access_revoked_before=case when p_body->>'status'<>'approved' then clock_timestamp() else access_revoked_before end,
   reviewed_by=p_actor,reviewed_at=clock_timestamp(),updated_at=clock_timestamp() where id=s.id;
 end if;
 if p_action='settings.save' and t.module_line->'booking'->'frontdesk'->>'enabled'='false' then
  execute format('update %I.notice_outbox set status=''skipped'',last_error=''FRONTDESK_CONFIGURATION_DISABLED'' where channel=''frontdesk'' and status in (''pending'',''sending'')',t.runtime_schema);
 elsif p_action='staff.save' and p_body->>'status'<>'approved' then
  execute format('update %I.notice_outbox set status=''skipped'',last_error=''FRONTDESK_ACCESS_REVOKED'' where channel=''frontdesk'' and recipient=$1 and status in (''pending'',''sending'')',t.runtime_schema) using s.line_user_id;
 end if;
 if p_action<>'get' then
  -- Supabase PostgREST safeupdate requires a WHERE condition on DELETE.
  -- Reconcile only actual access revocations, retaining approved recipients.
  if t.module_line->'booking'->'frontdesk'->>'enabled'='true' then
   execute format('delete from %I.frontdesk_notice_recipients r where not exists (select 1 from platform_private.frontdesk_staff s where s.tenant_id=$1 and s.login_channel_id=$2 and s.status=''approved'' and s.oa_verified_at is not null and s.receive_notifications and s.line_user_id=r.line_user_id)',t.runtime_schema) using t.id,t.module_line->'booking'->'frontdesk'->>'loginChannelId';
   execute format('insert into %I.frontdesk_notice_recipients(line_user_id) select distinct line_user_id from platform_private.frontdesk_staff where tenant_id=$1 and login_channel_id=$2 and status=''approved'' and oa_verified_at is not null and receive_notifications on conflict (line_user_id) do nothing',t.runtime_schema) using t.id,t.module_line->'booking'->'frontdesk'->>'loginChannelId';
  else
   execute format('delete from %I.frontdesk_notice_recipients where line_user_id is not null',t.runtime_schema);
  end if;
 end if;
 v:=jsonb_build_object('version',t.version,'frontdesk',coalesce(t.module_line->'booking'->'frontdesk','{}')||jsonb_build_object('rejectionSettings',coalesce(t.module_line#>'{booking,frontdesk,rejectionSettings}',platform_private.frontdesk_rejection_defaults())),'staff',
  coalesce((select jsonb_agg(platform_private.frontdesk_staff_json(x) order by x.requested_at) from platform_private.frontdesk_staff x where x.tenant_id=t.id),'[]'));
 if p_action<>'get' then
  insert into platform_private.requests(request_id,actor,operation,payload_hash,result)values(rid,p_actor,'frontdesk:'||t.id||':'||p_action,hash,v);
  insert into platform_private.audit_events(actor,tenant_id,action,detail)values(p_actor,t.id,'FRONTDESK_'||upper(replace(p_action,'.','_')),case when p_action='staff.batch' then jsonb_build_object('updates',p_body->'updates','result','success') else jsonb_build_object('staffId',s.id,'status',p_body->>'status','permissionMode',p_body->>'permissionMode','result','success') end);
 end if;return v;
end $function$
;

-- TEST only. Settings explicitly opt in; route changes invalidate the scope
-- rather than silently extending trust to new rooms. No schedule is started by
-- this migration. Existing transfer data, quotas and notification jobs stay intact.
create table platform_private.mobilerun_reply_settings(
 tenant_id uuid primary key references platform_private.tenants(id) on delete cascade,
 enabled boolean not null default false,
 interval_minutes integer not null default 60 check(interval_minutes between 1 and 1440),
 route_epoch uuid,
 destinations uuid[] not null default '{}',
 revision uuid not null default pg_catalog.gen_random_uuid(),
 next_check_at timestamptz not null default clock_timestamp(),
 check(cardinality(destinations)<=20),
 check(not enabled or (route_epoch is not null and cardinality(destinations)>0))
);
alter table platform_private.mobilerun_reply_settings enable row level security;
alter table platform_private.mobilerun_booking_relay_jobs add column reply_last_checked_at timestamptz;
revoke all on platform_private.mobilerun_reply_settings from public,anon,authenticated,service_role;

-- Internal helper: called only after the settings entry point has authenticated
-- the root or merchant operator. Bind selected room IDs to a current epoch.
create function platform_private.mobilerun_reply_settings_write(
 p_tenant uuid,p_enabled boolean,p_interval integer,p_destinations uuid[],p_revision uuid
) returns jsonb language plpgsql set search_path='' as $$
declare current_setting platform_private.mobilerun_reply_settings; epoch uuid;
begin
 if p_tenant is null or p_enabled is null or p_interval is null or p_interval not between 1 and 1440
 or p_destinations is null or cardinality(p_destinations)>20
 or cardinality(p_destinations)<>(select count(distinct d) from unnest(p_destinations) d)
 or (p_enabled and cardinality(p_destinations)=0) then raise exception 'RELAY_REPLY_INVALID'; end if;
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 perform 1 from platform_private.tenants t where t.id=p_tenant and t.status='active'
  and t.features->>'booking'='true' and (t.expires_at is null or t.expires_at>clock_timestamp()) for share;
 if not found then raise exception 'BUSINESS_FORBIDDEN'; end if;
 select m.epoch into epoch from platform_private.mobilerun_route_modes m where m.tenant_id=p_tenant and m.mode='dedicated';
 if p_enabled and epoch is null then raise exception 'RELAY_REPLY_INVALID';end if;
 if exists(select 1 from unnest(p_destinations) d
   where not exists(select 1 from platform_private.mobilerun_destination_targets(p_tenant) t
    where t.destination_id=d and t.route_epoch=epoch and t.route_mode='dedicated'))
 then raise exception 'RELAY_REPLY_INVALID';end if;
 select * into current_setting from platform_private.mobilerun_reply_settings where tenant_id=p_tenant for update;
 if current_setting.revision is distinct from p_revision then raise exception 'RELAY_CONFIG_CONFLICT';end if;
 insert into platform_private.mobilerun_reply_settings(tenant_id,enabled,interval_minutes,route_epoch,destinations,next_check_at)
 values(p_tenant,p_enabled,p_interval,epoch,p_destinations,clock_timestamp()+make_interval(mins=>p_interval))
 on conflict(tenant_id) do update set enabled=excluded.enabled,interval_minutes=excluded.interval_minutes,
  route_epoch=excluded.route_epoch,destinations=excluded.destinations,revision=pg_catalog.gen_random_uuid(),next_check_at=excluded.next_check_at
 returning * into current_setting;
 return jsonb_build_object('enabled',current_setting.enabled,'intervalMinutes',current_setting.interval_minutes,
  'destinations',current_setting.destinations,'revision',current_setting.revision);
end $$;
revoke all on function platform_private.mobilerun_reply_settings_write(uuid,boolean,integer,uuid[],uuid) from public,anon,authenticated,service_role;

-- Read only sent originals still pending and unchanged, for the exact tenant and
-- bound current chat. Avoid returning booking contact data or unrelated chat data.
create function platform_private.mobilerun_reply_candidates(p_tenant uuid,p_destination uuid,p_limit integer default 20)
returns table(reference uuid,booking_id uuid,booking_version timestamptz)
language plpgsql set search_path='' as $$
declare s text;
begin
 if p_tenant is null or p_destination is null or p_limit is null or p_limit not between 1 and 20 then return;end if;
 select t.runtime_schema into s from platform_private.tenants t
 join platform_private.mobilerun_reply_settings cfg on cfg.tenant_id=t.id
 join platform_private.mobilerun_booking_relay_lanes l on l.tenant_id=t.id
 where t.id=p_tenant and t.status='active' and t.features->>'booking'='true'
 and (t.expires_at is null or t.expires_at>clock_timestamp()) and l.enabled and cfg.enabled
 and p_destination=any(cfg.destinations)
 and platform_private.mobilerun_destination_is_current(p_tenant,cfg.route_epoch,p_destination)
 and (t.runtime_schema='business_'||replace(t.id::text,'-','') or
  (t.id=public.mobilerun_relay_test_tenant() and t.runtime_schema='business_0870f970075f444dba5388374ffc2706'));
 if s is null then return;end if;
 return query execute format($query$
 select e.reply_reference,j.booking_id,j.booking_version
 from platform_private.mobilerun_booking_relay_jobs j
 join platform_private.mobilerun_dispatch_events e on e.tenant_id=j.tenant_id and e.booking_id=j.booking_id and e.event_kind='created'
 join platform_private.mobilerun_reply_settings cfg on cfg.tenant_id=j.tenant_id and cfg.route_epoch=j.route_epoch
 join %I.bookings b on b.id=j.booking_id
 where j.tenant_id=$1 and j.destination_id=$2 and j.event_kind='created' and j.status='sent'
 and j.provider_task_id is not null and e.reply_reference is not null
 and platform_private.mobilerun_current_contact_grant(j.tenant_id,j.destination_id,j.route_epoch,j.booking_id,j.created_at)
 and b.status='pending' and b.contact_source='member' and b.member_id is not null
 and left(b.request_id,5)='BOOK-' and to_jsonb(b)->>'receipt_submission_id' is null
 and b.updated_at=j.booking_version and b.start_at>timezone('Asia/Taipei',clock_timestamp())
 and (b.cancellation_requested_at is null or b.cancellation_reviewed_at is not null)
 order by j.reply_last_checked_at nulls first,b.start_at,j.id limit $3
 $query$,s) using p_tenant,p_destination,p_limit;
exception when undefined_table or undefined_column or invalid_schema_name then return;
end $$;
revoke all on function platform_private.mobilerun_reply_candidates(uuid,uuid,integer) from public,anon,authenticated,service_role;

-- Service-facing settings endpoint. The API layer must supply an already
-- verified actor and choose the root/ordinary route, never caller-provided ID.
create function public.platform_mobilerun_reply_settings(
 p_actor text,p_tenant uuid,p_issued_at timestamptz,p_root boolean,p_action text,
 p_enabled boolean default null,p_interval integer default null,p_destinations uuid[] default null,p_revision uuid default null
) returns jsonb language plpgsql security definer set search_path='' as $$
declare t platform_private.tenants; cfg platform_private.mobilerun_reply_settings; rooms jsonb; active boolean; checked boolean;
begin
 if p_tenant is null or p_root is null or p_action is null or p_action not in ('read','save') then raise exception 'RELAY_REPLY_INVALID';end if;
 if p_action='save' then perform pg_catalog.pg_advisory_xact_lock(1936588913,1);end if;
 if p_root then
  perform platform_private.mobilerun_require_platform_root(p_actor);
 else
  if coalesce(p_actor,'') !~ '^U[0-9a-f]{32}$' or p_issued_at is null or not isfinite(p_issued_at)
    or p_issued_at>clock_timestamp()+interval '60 seconds' then raise exception 'ADMIN_REQUIRED';end if;
  select * into t from platform_private.tenants where id=p_tenant for share;
  if not found or t.status<>'active' or t.features->>'booking' is distinct from 'true'
   or (t.expires_at is not null and t.expires_at<=clock_timestamp())
   or p_issued_at<=coalesce(t.access_revoked_before,'-infinity')
   or t.runtime_schema is distinct from ('business_'||replace(t.id::text,'-',''))
  then raise exception 'BUSINESS_FORBIDDEN';end if;
  if t.owner_line_user_id=p_actor then
   t:=platform_private.require_merchant_access(p_actor,t.id,p_issued_at);
  elsif public.platform_operator_authorization(p_actor,t.id,p_issued_at)->'booking' is distinct from 'true'::jsonb then
   raise exception 'BUSINESS_FORBIDDEN';
  end if;
  perform platform_private.require_operator_action(p_actor,t.id,p_issued_at,'booking.settings');
  execute format('select true from %I.admins where line_user_id=$1 and status=''active'' and role=''admin'' for share',t.runtime_schema)
   into checked using p_actor;
  if not coalesce(checked,false) then raise exception 'ADMIN_REQUIRED';end if;
 end if;
 if not exists(select 1 from platform_private.tenants where id=p_tenant) then raise exception 'BUSINESS_FORBIDDEN';end if;
 if p_action='save' then
  perform platform_private.mobilerun_reply_settings_write(p_tenant,p_enabled,p_interval,p_destinations,p_revision);
 end if;
 select * into cfg from platform_private.mobilerun_reply_settings where tenant_id=p_tenant;
 select coalesce(jsonb_agg(jsonb_build_object('id',d.destination_id,'name',d.chat_name,
  'selected',coalesce(d.destination_id=any(cfg.destinations) and d.route_epoch=cfg.route_epoch,false)) order by d.chat_name),'[]'::jsonb)
 into rooms from platform_private.mobilerun_destination_targets(p_tenant) d where d.route_mode='dedicated';
 active:=coalesce(cfg.enabled,false) and exists(select 1 from platform_private.tenants merchant where merchant.id=p_tenant and merchant.status='active' and merchant.features->>'booking'='true' and (merchant.expires_at is null or merchant.expires_at>clock_timestamp())) and exists(select 1 from platform_private.mobilerun_booking_relay_lanes l where l.tenant_id=p_tenant and l.enabled)
  and exists(select 1 from platform_private.mobilerun_route_modes m where m.tenant_id=p_tenant and m.mode='dedicated' and m.epoch=cfg.route_epoch)
  and not exists(select 1 from unnest(cfg.destinations) d where not platform_private.mobilerun_destination_is_current(p_tenant,cfg.route_epoch,d));
 return jsonb_build_object('enabled',active,'intervalMinutes',coalesce(cfg.interval_minutes,60),'revision',cfg.revision,'rooms',rooms);
end $$;
revoke all on function public.platform_mobilerun_reply_settings(text,uuid,timestamptz,boolean,text,boolean,integer,uuid[],uuid) from public,anon,authenticated;
grant execute on function public.platform_mobilerun_reply_settings(text,uuid,timestamptz,boolean,text,boolean,integer,uuid[],uuid) to service_role;

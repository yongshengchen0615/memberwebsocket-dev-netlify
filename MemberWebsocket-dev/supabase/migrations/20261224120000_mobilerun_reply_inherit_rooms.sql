-- TEST only. Inherit the current merchant's existing forwarding rooms. The
-- operator's opt-in and interval remain separate, but no room allowlist is
-- maintained here. An old request may supply a well-formed list of *current*
-- rooms, never granting access; new callers omit it. Existing revisions,
-- historical receipts, forwarding quotas and the native verification gate stay.
-- All replaced functions retain their original ownership and EXECUTE grants.
create or replace function platform_private.mobilerun_reply_settings_write(
 p_tenant uuid,p_enabled boolean,p_interval integer,p_destinations uuid[],p_revision uuid
) returns jsonb language plpgsql set search_path='' as $$
declare current_setting platform_private.mobilerun_reply_settings; epoch uuid; rooms uuid[];
begin
 if p_tenant is null or p_enabled is null or p_interval is null or p_interval not between 1 and 1440
 or (p_destinations is not null and (cardinality(p_destinations)>20
 or cardinality(p_destinations)<>(select count(distinct d) from unnest(p_destinations) d))) then raise exception 'RELAY_REPLY_INVALID'; end if;
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 perform 1 from platform_private.tenants t where t.id=p_tenant and t.status='active'
  and t.features->>'booking'='true' and (t.expires_at is null or t.expires_at>clock_timestamp()) for share;
 if not found then raise exception 'BUSINESS_FORBIDDEN'; end if;
 select m.epoch into epoch from platform_private.mobilerun_route_modes m where m.tenant_id=p_tenant and m.mode='dedicated';
 if exists(select 1 from unnest(p_destinations) d
   where not exists(select 1 from platform_private.mobilerun_destination_targets(p_tenant) t
    where t.destination_id=d and t.route_epoch=epoch and t.route_mode='dedicated'))
 then raise exception 'RELAY_REPLY_INVALID';end if;
 select * into current_setting from platform_private.mobilerun_reply_settings where tenant_id=p_tenant for update;
 if current_setting.revision is distinct from p_revision then raise exception 'RELAY_CONFIG_CONFLICT';end if;
 select coalesce(array_agg(t.destination_id),'{}'::uuid[]) into rooms
 from platform_private.mobilerun_destination_targets(p_tenant) t where t.route_mode='dedicated';
 if p_enabled and cardinality(rooms)=0 and not coalesce(current_setting.enabled,false) then raise exception 'RELAY_REPLY_INVALID';end if;
 -- Keep legacy snapshot columns compatible with their original constraints.
 -- They are no longer consulted for planning, reading, or confirmation.
 if p_enabled and cardinality(rooms)=0 then
  rooms:=current_setting.destinations;epoch:=current_setting.route_epoch;
 end if;
 insert into platform_private.mobilerun_reply_settings(tenant_id,enabled,interval_minutes,route_epoch,destinations,next_check_at)
 values(p_tenant,p_enabled,p_interval,epoch,rooms,clock_timestamp()+make_interval(mins=>p_interval))
 on conflict(tenant_id) do update set enabled=excluded.enabled,interval_minutes=excluded.interval_minutes,
  route_epoch=excluded.route_epoch,destinations=excluded.destinations,revision=pg_catalog.gen_random_uuid(),next_check_at=excluded.next_check_at
 returning * into current_setting;
 return jsonb_build_object('enabled',current_setting.enabled,'intervalMinutes',current_setting.interval_minutes,
  'destinations',current_setting.destinations,'revision',current_setting.revision);
end $$;

create or replace function platform_private.mobilerun_reply_candidates(p_tenant uuid,p_destination uuid,p_limit integer default 20)
returns table(reference uuid,booking_id uuid,booking_version timestamptz)
language plpgsql set search_path='' as $$
declare s text; current_epoch uuid;
begin
 if p_tenant is null or p_destination is null or p_limit is null or p_limit not between 1 and 20 then return;end if;
 select t.runtime_schema,d.route_epoch into s,current_epoch from platform_private.tenants t
 join platform_private.mobilerun_reply_settings cfg on cfg.tenant_id=t.id
 join platform_private.mobilerun_booking_relay_lanes l on l.tenant_id=t.id
 join lateral platform_private.mobilerun_destination_targets(p_tenant) d
  on d.destination_id=p_destination and d.route_mode='dedicated'
 where t.id=p_tenant and t.status='active' and t.features->>'booking'='true'
 and (t.expires_at is null or t.expires_at>clock_timestamp()) and l.enabled and cfg.enabled

 and (t.runtime_schema='business_'||replace(t.id::text,'-','') or
  (t.id=public.mobilerun_relay_test_tenant() and t.runtime_schema='business_0870f970075f444dba5388374ffc2706'));
 if s is null then return;end if;
 return query execute format($query$
 select e.reply_reference,j.booking_id,j.booking_version
 from platform_private.mobilerun_booking_relay_jobs j
 join platform_private.mobilerun_dispatch_events e on e.tenant_id=j.tenant_id and e.booking_id=j.booking_id and e.event_kind='created'
 join %I.bookings b on b.id=j.booking_id
 where j.tenant_id=$1 and j.destination_id=$2 and j.event_kind='created' and j.status='sent'
 and j.provider_task_id is not null and e.reply_reference is not null
 and j.route_mode='dedicated' and j.route_epoch=$4
 and platform_private.mobilerun_current_contact_grant(j.tenant_id,j.destination_id,j.route_epoch,j.booking_id,j.created_at)
 and b.status='pending' and b.contact_source='member' and b.member_id is not null
 and left(b.request_id,5)='BOOK-' and to_jsonb(b)->>'receipt_submission_id' is null
 and b.updated_at=j.booking_version and b.start_at>timezone('Asia/Taipei',clock_timestamp())
 and (b.cancellation_requested_at is null or b.cancellation_reviewed_at is not null)
 order by j.reply_last_checked_at nulls first,b.start_at,j.id limit $3
 $query$,s) using p_tenant,p_destination,p_limit,current_epoch;
exception when undefined_table or undefined_column or invalid_schema_name then return;
end $$;

create or replace function public.platform_mobilerun_reply_settings(
 p_actor text,p_tenant uuid,p_issued_at timestamptz,p_root boolean,p_action text,
 p_enabled boolean default null,p_interval integer default null,p_destinations uuid[] default null,p_revision uuid default null
) returns jsonb language plpgsql security definer set search_path='' as $$
declare t platform_private.tenants; cfg platform_private.mobilerun_reply_settings; rooms jsonb; checked boolean;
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
  'selected',true) order by d.chat_name),'[]'::jsonb)
 into rooms from platform_private.mobilerun_destination_targets(p_tenant) d where d.route_mode='dedicated';
 return jsonb_build_object('enabled',coalesce(cfg.enabled,false),'intervalMinutes',coalesce(cfg.interval_minutes,60),'revision',cfg.revision,'rooms',rooms,'reviews',platform_private.mobilerun_reply_review_summary(p_tenant));
end $$;

create or replace function platform_private.mobilerun_reply_plan_due()
returns integer language plpgsql set search_path='' as $$
declare cfg platform_private.mobilerun_reply_settings; d record; n integer:=0; inserted integer; ids uuid[];
begin
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 for cfg in select * from platform_private.mobilerun_reply_settings
  where enabled and next_check_at<=clock_timestamp() order by next_check_at,tenant_id limit 20 for update
 loop
  update platform_private.mobilerun_reply_settings set next_check_at=clock_timestamp()+make_interval(mins=>cfg.interval_minutes)
   where tenant_id=cfg.tenant_id;
  for d in select destination_id,route_epoch from platform_private.mobilerun_destination_targets(cfg.tenant_id) where route_mode='dedicated' loop
   if exists(select 1 from platform_private.mobilerun_reply_scans
    where tenant_id=cfg.tenant_id and destination_id=d.destination_id and status in('queued','submitting','running')) then continue;end if;
   select array_agg(c.reference) into ids from platform_private.mobilerun_reply_candidates(cfg.tenant_id,d.destination_id,20) c;
   if cardinality(ids)>0 then
    insert into platform_private.mobilerun_reply_scans(tenant_id,destination_id,revision,route_epoch,refs)
     values(cfg.tenant_id,d.destination_id,cfg.revision,d.route_epoch,ids) on conflict do nothing;
    get diagnostics inserted=row_count;n:=n+inserted;
   end if;
  end loop;
 end loop;
 -- Bounded metadata retention. No sensitive content is stored.
 delete from platform_private.mobilerun_reply_scans where id in (
  select id from platform_private.mobilerun_reply_scans where status in('done','review','cancelled')
    and updated_at<clock_timestamp()-interval '30 days' limit 100);
 return n;
end $$;

create or replace function platform_private.mobilerun_reply_scan_scope(p_scan uuid)
returns jsonb language plpgsql set search_path='' as $$
declare r platform_private.mobilerun_reply_scans; target text; refs uuid[];
begin
 select * into r from platform_private.mobilerun_reply_scans where id=p_scan and status in('queued','submitting','running');
 if not found then return null;end if;
 select d.chat_name into target
 from platform_private.mobilerun_reply_settings cfg
 join lateral platform_private.mobilerun_destination_targets(cfg.tenant_id) d on d.destination_id=r.destination_id and d.route_epoch=r.route_epoch and d.route_mode='dedicated'
 where cfg.tenant_id=r.tenant_id and cfg.enabled and cfg.revision=r.revision;
 if target is null then return null;end if;
 select array_agg(c.reference) into refs from platform_private.mobilerun_reply_candidates(r.tenant_id,r.destination_id,20) c
  where c.reference=any(r.refs);
 if cardinality(refs)>0 then return jsonb_build_object('chat',target,'references',refs);end if;
 return null;
end $$;

notify pgrst,'reload schema';

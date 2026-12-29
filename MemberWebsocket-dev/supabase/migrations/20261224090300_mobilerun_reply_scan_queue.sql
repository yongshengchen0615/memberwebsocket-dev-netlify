-- TEST only. Reply checks share the existing phone/relay lease. The record
-- contains only scoped IDs/status; no reply text, screenshots or contact info.
create table platform_private.mobilerun_reply_scans(
 id uuid primary key default pg_catalog.gen_random_uuid(),
 tenant_id uuid not null references platform_private.tenants(id) on delete cascade,
 destination_id uuid not null references platform_private.mobilerun_destination_bindings(id),
 revision uuid not null,
 route_epoch uuid not null,
 refs uuid[] not null check(cardinality(refs) between 1 and 20),
 status text not null default 'queued' check(status in('queued','submitting','running','done','review','cancelled')),
 provider_task_id text unique check(provider_task_id is null or provider_task_id ~ '^[A-Za-z0-9-]{1,100}$'),
 results jsonb check(results is null or jsonb_typeof(results)='array'),
 created_at timestamptz not null default clock_timestamp(),
 updated_at timestamptz not null default clock_timestamp()
);
create unique index mobilerun_reply_scan_one_room_pending
 on platform_private.mobilerun_reply_scans(tenant_id,destination_id) where status in('queued','submitting','running');
create unique index mobilerun_reply_scan_one_active_phone
 on platform_private.mobilerun_reply_scans((true)) where status in('submitting','running');
alter table platform_private.mobilerun_reply_scans enable row level security;
revoke all on platform_private.mobilerun_reply_scans from public,anon,authenticated,service_role;

-- Called under the same global queue lock as normal transfer. A due shop
-- with no eligible pending delivered original produces no work or boot.
create function platform_private.mobilerun_reply_plan_due()
returns integer language plpgsql set search_path='' as $$
declare cfg platform_private.mobilerun_reply_settings; d uuid; n integer:=0; inserted integer; ids uuid[];
begin
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 for cfg in select * from platform_private.mobilerun_reply_settings
  where enabled and next_check_at<=clock_timestamp() order by next_check_at,tenant_id limit 20 for update
 loop
  update platform_private.mobilerun_reply_settings set next_check_at=clock_timestamp()+make_interval(mins=>cfg.interval_minutes)
   where tenant_id=cfg.tenant_id;
  foreach d in array cfg.destinations loop
   if exists(select 1 from platform_private.mobilerun_reply_scans
    where tenant_id=cfg.tenant_id and destination_id=d and status in('queued','submitting','running')) then continue;end if;
   select array_agg(c.reference) into ids from platform_private.mobilerun_reply_candidates(cfg.tenant_id,d,20) c;
   if cardinality(ids)>0 then
    insert into platform_private.mobilerun_reply_scans(tenant_id,destination_id,revision,route_epoch,refs)
     values(cfg.tenant_id,d,cfg.revision,cfg.route_epoch,ids) on conflict do nothing;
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
revoke all on function platform_private.mobilerun_reply_plan_due() from public,anon,authenticated,service_role;

-- Current candidate subset; never scan a revoked room or old settings revision.
create function platform_private.mobilerun_reply_scan_scope(p_scan uuid)
returns jsonb language plpgsql set search_path='' as $$
declare r platform_private.mobilerun_reply_scans; target text; refs uuid[];
begin
 select * into r from platform_private.mobilerun_reply_scans where id=p_scan and status in('queued','submitting','running');
 if not found then return null;end if;
 select d.chat_name into target
 from platform_private.mobilerun_reply_settings cfg
 join lateral platform_private.mobilerun_destination_targets(cfg.tenant_id) d on d.destination_id=r.destination_id and d.route_epoch=r.route_epoch
 where cfg.tenant_id=r.tenant_id and cfg.enabled and cfg.revision=r.revision and cfg.route_epoch=r.route_epoch
  and r.destination_id=any(cfg.destinations);
 if target is null then return null;end if;
 select array_agg(c.reference) into refs from platform_private.mobilerun_reply_candidates(r.tenant_id,r.destination_id,20) c
  where c.reference=any(r.refs);
 if cardinality(refs)>0 then return jsonb_build_object('chat',target,'references',refs);end if;
 return null;
end $$;
revoke all on function platform_private.mobilerun_reply_scan_scope(uuid) from public,anon,authenticated,service_role;

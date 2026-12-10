-- Forward only the existing committed private booking invalidation. The
-- Broadcast is a hint, never a row change, permission grant, or public feed.
create function platform_private.frontdesk_alert_publish()
returns trigger language plpgsql security definer
set search_path='' set lock_timeout='40ms' as $publish$
begin
 if tg_table_schema !~ '^business_[0-9a-f]{32}$' or tg_table_name <> 'realtime_events'
  or not exists (select 1 from inserted_events where scope='admin'
      and event_type in ('booking.db.bookings.insert','booking.db.bookings.update','booking.db.bookings.delete'))
 then return null;end if;
 -- Keep the auxiliary signal in a subtransaction. If the separate Realtime
 -- relation is not available or briefly locked, keep the booking and old
 -- invalidation; browser reconnect performs a fresh authorized snapshot.
 begin
  perform realtime.send('{}'::jsonb,'invalidate',
    'frontdesk-alert:'||encode(sha256(convert_to(tg_table_schema,'UTF8')),'hex'),true);
 exception when others then
  -- No payload, tenant identifier or SQL error details should enter logs.
  raise log 'FRONTDESK_ALERT_BROADCAST_SKIPPED';
 end;
 return null;
end $publish$;
revoke all on function platform_private.frontdesk_alert_publish() from public,anon,authenticated,service_role;

create function platform_private.frontdesk_alert_install(p_tenant uuid,p_schema text)
returns void language plpgsql security definer set search_path='' as $install$
declare relation regclass;
begin
 if p_tenant is null or p_schema is null or p_schema is distinct from
    ('business_'||replace(p_tenant::text,'-','')) then return;end if;
 relation:=to_regclass(format('%I.realtime_events',p_schema));
 if relation is null then return;end if;
 if exists(select 1 from pg_trigger where tgrelid=relation and tgname='frontdesk_alert_broadcast'
    and tgfoid='platform_private.frontdesk_alert_publish()'::regprocedure
    and not tgisinternal) then return;end if;
 execute format('create trigger frontdesk_alert_broadcast after insert on %I.realtime_events
  referencing new table as inserted_events for each statement
  execute function platform_private.frontdesk_alert_publish()',p_schema);
end $install$;
revoke all on function platform_private.frontdesk_alert_install(uuid,text) from public,anon,authenticated,service_role;

create function platform_private.frontdesk_alert_install_for_tenant()
returns trigger language plpgsql security definer set search_path='' as $tenant$
begin
 if tg_op='UPDATE' then
  if old.runtime_schema is not distinct from new.runtime_schema then return null;end if;
 end if;
 perform platform_private.frontdesk_alert_install(new.id,new.runtime_schema);
 return null;
end $tenant$;
revoke all on function platform_private.frontdesk_alert_install_for_tenant() from public,anon,authenticated,service_role;

-- Provisioning populates runtime_schema after it clones and verifies the
-- private tables, so both existing and newly approved merchants are covered.
create trigger install_frontdesk_alert_after_tenant_provision
 after insert or update of runtime_schema on platform_private.tenants
 for each row execute function platform_private.frontdesk_alert_install_for_tenant();

do $backfill$
declare t record;
begin
 for t in select id,runtime_schema from platform_private.tenants where runtime_schema is not null order by id
 loop perform platform_private.frontdesk_alert_install(t.id,t.runtime_schema); end loop;
end $backfill$;

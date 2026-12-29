-- AC-LINE-406..410: a root-managed booking/admin notification is an
-- outbound-only Messaging API destination, not an inbound webhook owner.
-- The established booking_admin_notice_outbound_only trigger sets
-- outbound_only_shared for verified custom booking/admin notification routes.
-- Do not bypass exclusive Login Channel assignments or member/webhook owners.
DO $root_admin_outbound_only$
DECLARE
 definition text;
 existing text:=$old$ if p_notification_mode='custom' then
   insert into platform_private.line_channel_owners(channel_id,tenant_id)
   values(p_notification_channel_id,t.id)
   on conflict(channel_id) do update set tenant_id=excluded.tenant_id
     where platform_private.line_channel_owners.tenant_id=excluded.tenant_id;
   if not found then raise exception 'LINE_CHANNEL_IN_USE'; end if;
 end if;
$old$;
 replacement text:=$new$ -- Booking administrator notifications use the existing
 -- per-tenant verified outbound-only route, not line_channel_owners.
 -- Exclusive webhook ownership is enforced independently for inbound routes.
$new$;
BEGIN
 IF NOT EXISTS(select 1 from pg_attribute a
   join pg_class c on c.oid=a.attrelid
   join pg_namespace n on n.oid=c.relnamespace
   where n.nspname='platform_private' and c.relname='module_notification_routes'
     and a.attname='outbound_only_shared' and not a.attisdropped)
   OR NOT EXISTS(select 1 from pg_trigger
      where tgname='booking_admin_notice_outbound_only_trigger' and not tgisinternal)
 THEN RAISE EXCEPTION 'ROOT_ADMIN_OUTBOUND_ONLY_PREREQUISITE_MISSING'; END IF;
 SELECT pg_get_functiondef('public.platform_root_configure_admin_line(text,uuid,integer,uuid,text,text,text,text,jsonb)'::regprocedure)
 INTO definition;
 IF definition IS NULL OR position(existing IN definition)=0
 THEN RAISE EXCEPTION 'ROOT_ADMIN_NOTIFICATION_OWNERSHIP_DRIFT'; END IF;
 EXECUTE replace(definition,existing,replacement);
END $root_admin_outbound_only$;

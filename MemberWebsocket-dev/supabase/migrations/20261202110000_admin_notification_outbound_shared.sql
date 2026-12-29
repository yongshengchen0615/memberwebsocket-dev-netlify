-- AC-LINE-406..410: booking administrator notifications are an outbound-only
-- Messaging API destination, independently selected from administrator LIFF.
-- A validated merchant-scoped Token authorizes outgoing push, NOT inbound
-- webhook routing or any other merchant's resources.
--
-- This extends (never removes) the existing frontdesk-only shared route rule.
-- Non-admin membership/booking member routes and all Login credentials keep
-- their original single-tenant ownership and privileges.
ALTER TABLE platform_private.module_notification_routes
  ADD COLUMN IF NOT EXISTS outbound_only_shared boolean NOT NULL DEFAULT false;

ALTER TABLE platform_private.module_notification_routes
  DROP CONSTRAINT IF EXISTS module_notification_routes_outbound_only_shared_check;
ALTER TABLE platform_private.module_notification_routes
  ADD CONSTRAINT module_notification_routes_outbound_only_shared_check
  CHECK (
    NOT outbound_only_shared OR (
      feature = 'booking' AND purpose IN ('frontdesk','admin') AND mode = 'custom'
    )
  );

-- The server RPC validates the Channel token and merchant identity before it
-- writes. Do not expose a caller-controlled "shared" flag for admin routes:
-- admin notices are always outbound-only; all other routes retain their rules.
CREATE OR REPLACE FUNCTION platform_private.booking_admin_notice_outbound_only()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path TO ''
AS $function$
BEGIN
  IF NEW.feature = 'booking' AND NEW.purpose = 'admin' THEN
    NEW.outbound_only_shared := (NEW.mode = 'custom');
  END IF;
  RETURN NEW;
END
$function$;

DROP TRIGGER IF EXISTS booking_admin_notice_outbound_only_trigger
  ON platform_private.module_notification_routes;
CREATE TRIGGER booking_admin_notice_outbound_only_trigger
  BEFORE INSERT OR UPDATE ON platform_private.module_notification_routes
  FOR EACH ROW
  EXECUTE FUNCTION platform_private.booking_admin_notice_outbound_only();

-- Reuse the existing outbound-only ownership exclusion. Restate its current
-- implementation so isolated integration fixtures (predating frontdesk sharing)
-- enforce the same one-owner webhook invariant as the live database.
CREATE OR REPLACE FUNCTION platform_private.sync_line_channel_owners(p_tenant_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path TO ''
AS $function$
DECLARE channels text[]; channel text;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('platform:line-channel-owners',0));
  SELECT array_agg(DISTINCT id ORDER BY id) INTO channels FROM (
    SELECT t.line_config->>'messagingChannelId' id
    FROM platform_private.tenants t
    JOIN platform_private.tenant_secrets ts ON ts.tenant_id=t.id
    WHERE t.id=p_tenant_id AND t.credentials_configured
    UNION ALL
    SELECT m.value->'line'->>'messagingChannelId'
    FROM platform_private.tenants t
    CROSS JOIN LATERAL jsonb_each(t.module_line) m
    JOIN platform_private.module_secrets ms
      ON ms.tenant_id=t.id AND ms.feature=m.key
    WHERE t.id=p_tenant_id AND m.value->>'credentialsConfigured'='true'
    UNION ALL
    SELECT channel_id
    FROM platform_private.module_notification_routes
    WHERE tenant_id=p_tenant_id AND mode='custom'
      AND verified_at IS NOT NULL AND envelope IS NOT NULL
      AND outbound_only_shared=false
  ) c WHERE id ~ '^[0-9]{5,30}$';

  FOREACH channel IN ARRAY coalesce(channels,ARRAY[]::text[]) LOOP
    INSERT INTO platform_private.line_channel_owners AS existing(channel_id,tenant_id)
    VALUES (channel,p_tenant_id)
    ON CONFLICT(channel_id) DO UPDATE SET tenant_id=excluded.tenant_id
      WHERE existing.tenant_id=excluded.tenant_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'LINE_CHANNEL_IN_USE'; END IF;
  END LOOP;
  DELETE FROM platform_private.line_channel_owners
    WHERE tenant_id=p_tenant_id
      AND NOT(channel_id=ANY(coalesce(channels,ARRAY[]::text[])));
END
$function$;

-- SECURITY INVOKER; this routine is invoked only by the existing table
-- triggers with their current privileges. Never grant anonymous RPC access.
REVOKE ALL ON FUNCTION platform_private.booking_admin_notice_outbound_only()
  FROM PUBLIC, anon, authenticated;
COMMENT ON COLUMN platform_private.module_notification_routes.outbound_only_shared
IS 'Verified outbound-only route: no webhook/channel ownership claim. Booking admin and frontdesk only.';

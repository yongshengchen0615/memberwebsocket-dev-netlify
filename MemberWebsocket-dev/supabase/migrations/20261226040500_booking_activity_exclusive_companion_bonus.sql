-- #505: the companion bonus follows the original owner's actual configured
-- designation, not merely the first entry of the merchant's ordered roster.
-- Keep existing owner/participant identity, consent, friendship, tier-before-
-- settlement, saved rate, adjustment and lock rules unchanged.
DO $exclusive_companion$
DECLARE d text;
BEGIN
 d:=pg_get_functiondef('platform_private.persist_booking_companions(text,uuid,uuid,jsonb,boolean)'::regprocedure);
 d:=platform_private.friend_booking_bonus_replace_once(d,
  'SELECT cfg.primary_technician_id,first.id FROM %1$I.booking_settings cfg',
  'SELECT first.technician_id,first.id FROM %1$I.booking_settings cfg');
 d:=platform_private.friend_booking_bonus_replace_once(d,
  'AND first.technician_id=cfg.primary_technician_id WHERE cfg.id=1)',
  'AND first.technician_id=ANY(cfg.primary_technician_ids) WHERE cfg.id=1)');
 EXECUTE d;

 d:=pg_get_functiondef('platform_private.post_companion_booking_credit()'::regprocedure);
 d:=platform_private.friend_booking_bonus_replace_once(d,
  'SELECT cfg.primary_technician_id,b.member_id',
  'SELECT b.companion_reserved_primary_id,b.member_id');
 d:=platform_private.friend_booking_bonus_replace_once(d,
  'AND cfg.primary_technician_id=b.companion_reserved_primary_id AND p.technician_id=cfg.primary_technician_id',
  'AND b.companion_reserved_primary_id=ANY(cfg.primary_technician_ids) AND p.technician_id=b.companion_reserved_primary_id');
 EXECUTE d;
END;
$exclusive_companion$;
REVOKE ALL ON FUNCTION platform_private.persist_booking_companions(text,uuid,uuid,jsonb,boolean)
 FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION platform_private.post_companion_booking_credit()
 FROM PUBLIC,anon,authenticated,service_role;
NOTIFY pgrst,'reload schema';

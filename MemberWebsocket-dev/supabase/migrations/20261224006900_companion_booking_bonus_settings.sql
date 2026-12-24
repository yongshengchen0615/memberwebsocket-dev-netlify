-- Separate companion-booking rate; never overwrite the existing referral rate.
CREATE FUNCTION platform_private.install_companion_booking_bonus_settings(p_schema text)
RETURNS void LANGUAGE plpgsql SET search_path='' AS $install$
DECLARE src text; anchor text;
BEGIN
 IF p_schema IS NULL OR (p_schema<>'public' AND (p_schema !~ '^business_[a-f0-9]{32}$'
  OR NOT EXISTS(SELECT 1 FROM platform_private.tenants WHERE runtime_schema=p_schema)))
 THEN RAISE EXCEPTION 'FRIEND_SCHEMA_INVALID'; END IF;
 EXECUTE format('ALTER TABLE %I.membership_tier_settings ADD COLUMN IF NOT EXISTS companion_booking_bonus_percent
   integer NOT NULL DEFAULT 0 CHECK (companion_booking_bonus_percent BETWEEN 0 AND 100)',p_schema);
 SELECT pg_get_functiondef(to_regprocedure(format('%I.save_tier_settings_with_privileges(text,jsonb)',p_schema))) INTO src;
 IF strpos(src,'companion_booking_bonus_percent =')>0 THEN RETURN; END IF;
 anchor:='          FOREACH field IN ARRAY';
 src:=platform_private.friend_booking_bonus_replace_once(src,anchor,$a$
          IF item ? 'companionBookingBonusPercent' THEN
            IF jsonb_typeof(item->'companionBookingBonusPercent') IS DISTINCT FROM 'number'
              OR coalesce(item->>'companionBookingBonusPercent','') !~ '^(0|[1-9][0-9]?|100)$'
            THEN RAISE EXCEPTION 'INVALID_TIER_PRIVILEGES'; END IF;
          END IF;
          FOREACH field IN ARRAY$a$);
 anchor:='              friend_booking_bonus_percent =';
 src:=platform_private.friend_booking_bonus_replace_once(src,anchor,$a$
              companion_booking_bonus_percent = CASE WHEN item ? 'companionBookingBonusPercent'
                THEN (item->>'companionBookingBonusPercent')::integer ELSE companion_booking_bonus_percent END,
              friend_booking_bonus_percent =$a$);
 EXECUTE src;
END $install$;
REVOKE ALL ON FUNCTION platform_private.install_companion_booking_bonus_settings(text) FROM PUBLIC,anon,authenticated,service_role;

DO $root_and_rollout$
DECLARE src text; s text; anchor text;
BEGIN
 SELECT pg_get_functiondef('public.platform_root_merchant_membership_tiers(text,text,timestamptz,jsonb)'::regprocedure) INTO STRICT src;
 anchor:=$a$'friendBookingBonusPercent',friend_booking_bonus_percent,$a$;
 src:=platform_private.friend_booking_bonus_replace_once(src,anchor,
   $a$'companionBookingBonusPercent',companion_booking_bonus_percent,'friendBookingBonusPercent',friend_booking_bonus_percent,$a$);
 src:=platform_private.friend_booking_bonus_replace_once(src,
   $a$'activityBonusPoints','friendBookingBonusPercent','showMonthlyPrivileges']<>'{}'::jsonb$a$,
   $a$'activityBonusPoints','friendBookingBonusPercent','companionBookingBonusPercent','showMonthlyPrivileges']<>'{}'::jsonb$a$);
 EXECUTE src;
 SELECT pg_get_functiondef('platform_private.root_closed_member_tiers(platform_private.tenants,jsonb,jsonb)'::regprocedure) INTO STRICT src;
 src:=platform_private.friend_booking_bonus_replace_once(src,anchor,
   $a$'companionBookingBonusPercent',companion_booking_bonus_percent,'friendBookingBonusPercent',friend_booking_bonus_percent,$a$);
 anchor:=$a$'activityBonusPoints','friendBookingBonusPercent','showMonthlyPrivileges']<>'{}'::jsonb$a$;
 src:=platform_private.friend_booking_bonus_replace_once(src,anchor,
   $a$'activityBonusPoints','friendBookingBonusPercent','companionBookingBonusPercent','showMonthlyPrivileges']<>'{}'::jsonb$a$);
 anchor:=$a$   FOREACH field IN ARRAY ARRAY['usableTicketsPerBooking'$a$;
 src:=platform_private.friend_booking_bonus_replace_once(src,anchor,$a$
   IF item ? 'companionBookingBonusPercent' AND
    (jsonb_typeof(item->'companionBookingBonusPercent') IS DISTINCT FROM 'number'
     OR coalesce(item->>'companionBookingBonusPercent','') !~ '^(0|[1-9][0-9]?|100)$')
   THEN RAISE EXCEPTION 'INVALID_TIER_PRIVILEGES'; END IF;
   FOREACH field IN ARRAY ARRAY['usableTicketsPerBooking'$a$);
 anchor:=$a$      'friendBookingBonusPercent',CASE WHEN item ? 'friendBookingBonusPercent'$a$;
 src:=platform_private.friend_booking_bonus_replace_once(src,anchor,$a$
      'companionBookingBonusPercent',CASE WHEN item ? 'companionBookingBonusPercent'
        THEN (item->>'companionBookingBonusPercent')::int
        ELSE (visible_rows->i->>'companionBookingBonusPercent')::int END,
      'friendBookingBonusPercent',CASE WHEN item ? 'friendBookingBonusPercent'$a$);
 EXECUTE src;
 PERFORM platform_private.install_companion_booking_bonus_settings('public');
 FOR s IN SELECT runtime_schema FROM platform_private.tenants WHERE runtime_schema IS NOT NULL ORDER BY runtime_schema
 LOOP
  PERFORM platform_private.install_companion_booking_bonus_settings(s);
 END LOOP;
END $root_and_rollout$;

ALTER FUNCTION public.platform_provision_business(uuid) RENAME TO platform_provision_before_companion_bonus_settings;
REVOKE ALL ON FUNCTION public.platform_provision_before_companion_bonus_settings(uuid) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.platform_provision_business(p_tenant_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $provision$
DECLARE s text;
BEGIN
 PERFORM public.platform_provision_before_companion_bonus_settings(p_tenant_id);
 SELECT runtime_schema INTO STRICT s FROM platform_private.tenants WHERE id=p_tenant_id;
 PERFORM platform_private.install_companion_booking_bonus_settings(s);
END $provision$;
REVOKE ALL ON FUNCTION public.platform_provision_business(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_provision_business(uuid) TO service_role;
NOTIFY pgrst,'reload schema';

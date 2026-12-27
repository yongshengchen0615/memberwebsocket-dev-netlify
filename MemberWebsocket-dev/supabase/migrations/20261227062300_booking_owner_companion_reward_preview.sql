-- #448 owner-only prospective companion rate; no friend identity or reward authority in quote.
CREATE FUNCTION platform_private.install_booking_owner_companion_reward_preview(p_schema text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
BEGIN
 IF p_schema IS NULL OR p_schema !~ '^business_[0-9a-f]{32}$' OR NOT EXISTS(
   SELECT 1 FROM platform_private.tenants t WHERE t.runtime_schema=p_schema
    AND p_schema=('business_'||replace(t.id::text,'-','')))
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_BUSINESS_SCHEMA'; END IF;
 EXECUTE format($ddl$
  CREATE OR REPLACE FUNCTION %1$I.booking_owner_rewards_preview(
    p_owner uuid,p_technician uuid,p_date date,p_party integer,p_items jsonb,p_service_minutes integer,p_booking uuid)
  RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $body$
  DECLARE activity jsonb; friends jsonb; companion_rate integer;
  BEGIN
   IF p_booking IS NOT NULL AND NOT EXISTS(
    SELECT 1 FROM %1$I.bookings b WHERE b.id=p_booking AND b.member_id=p_owner
      AND b.status IN ('pending','confirmed') AND b.service_recipient_member_id IS NULL
   ) THEN RETURN '{}'::jsonb; END IF;
   SELECT %1$I.booking_owner_activity_reward_preview(p_owner,p_technician,p_date,p_party,p_items) INTO activity;
   SELECT %1$I.booking_owner_friend_reward_preview(p_owner,p_technician,p_service_minutes,p_booking) INTO friends;
   IF p_party>1 AND jsonb_typeof(p_items)='array' AND p_date IS NOT NULL AND EXISTS(
     SELECT 1 FROM platform_private.tenants t WHERE t.runtime_schema=%2$L
      AND t.status='active' AND (t.expires_at IS NULL OR t.expires_at>statement_timestamp())
      AND t.features @> '{"membership":true,"booking":true}'::jsonb
      AND t.entitlements->'membershipTierEnabled' IS DISTINCT FROM 'false'::jsonb
   ) AND EXISTS(
     SELECT 1 FROM %1$I.booking_settings cfg JOIN %1$I.booking_technicians bt ON bt.id=p_technician
     WHERE cfg.id=1 AND p_party<=cfg.max_party_size AND bt.id=ANY(cfg.primary_technician_ids)
      AND bt.is_active AND (to_jsonb(bt)->>'removed_at') IS NULL
   ) AND EXISTS(
     SELECT 1 FROM %1$I.members m WHERE m.id=p_owner AND m.status='active' AND m.membership_status='active'
      AND %1$I.has_current_membership_terms_consent(m.id)
   ) AND EXISTS(
     SELECT 1 FROM jsonb_to_recordset(p_items) i(service_id uuid,quantity integer,duration_minutes integer)
     JOIN %1$I.booking_services bs ON bs.id=i.service_id
     WHERE bs.is_active AND i.service_id<>'00000000-0000-4000-8000-000000000010'::uuid
       AND i.quantity BETWEEN 1 AND 2 AND i.duration_minutes>0 AND bs.duration_minutes=i.duration_minutes
   ) THEN
     SELECT t.companion_booking_bonus_percent INTO companion_rate
     FROM %1$I.membership_tier_settings t
     WHERE t.required_service_minutes<=greatest(0,(SELECT coalesce(sum(e.minutes),0) FROM %1$I.service_time_entries e WHERE e.member_id=p_owner))
     ORDER BY t.required_service_minutes DESC LIMIT 1;
   END IF;
   RETURN (CASE WHEN companion_rate>0 AND companion_rate<=100 THEN jsonb_build_object('companionRate',companion_rate)
      ELSE '{}'::jsonb END) || coalesce(activity,'{}'::jsonb) || CASE WHEN jsonb_array_length(coalesce(friends,'[]'::jsonb))>0
     THEN jsonb_build_object('friendRewards',friends) ELSE '{}'::jsonb END;
  END;
  $body$;
  REVOKE ALL ON FUNCTION %1$I.booking_owner_rewards_preview(uuid,uuid,date,integer,jsonb,integer,uuid) FROM PUBLIC,anon,authenticated,service_role;
  GRANT EXECUTE ON FUNCTION %1$I.booking_owner_rewards_preview(uuid,uuid,date,integer,jsonb,integer,uuid) TO service_role;
 $ddl$,p_schema,p_schema);
END;
$fn$;
REVOKE ALL ON FUNCTION platform_private.install_booking_owner_companion_reward_preview(text) FROM PUBLIC,anon,authenticated,service_role;
DO $install$
DECLARE s text;
BEGIN
 FOR s IN SELECT runtime_schema FROM platform_private.tenants WHERE runtime_schema IS NOT NULL ORDER BY runtime_schema LOOP
  PERFORM platform_private.install_booking_owner_companion_reward_preview(s);
 END LOOP;
END;
$install$;
ALTER FUNCTION public.platform_provision_business(uuid) RENAME TO platform_provision_before_owner_companion_preview;
REVOKE ALL ON FUNCTION public.platform_provision_before_owner_companion_preview(uuid) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.platform_provision_business(p_tenant_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE s text;
BEGIN
 PERFORM public.platform_provision_before_owner_companion_preview(p_tenant_id);
 SELECT runtime_schema INTO STRICT s FROM platform_private.tenants WHERE id=p_tenant_id;
 PERFORM platform_private.install_booking_owner_companion_reward_preview(s);
END;
$fn$;
REVOKE ALL ON FUNCTION public.platform_provision_business(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_provision_business(uuid) TO service_role;
NOTIFY pgrst,'reload schema';

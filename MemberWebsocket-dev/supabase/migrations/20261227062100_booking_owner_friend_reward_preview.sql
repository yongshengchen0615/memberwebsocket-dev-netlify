-- #448 read-only preview for the verified booking owner. The existing
-- completion trigger remains the only authority that writes friend credits.
-- No direct user grants, no historical recalculation and no recipient identifiers.
CREATE FUNCTION platform_private.install_booking_owner_friend_reward_preview(p_schema text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
BEGIN
 IF p_schema IS NULL OR p_schema !~ '^business_[0-9a-f]{32}$' OR NOT EXISTS(
   SELECT 1 FROM platform_private.tenants t WHERE t.runtime_schema=p_schema
    AND p_schema=('business_'||replace(t.id::text,'-','')))
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_BUSINESS_SCHEMA'; END IF;
 EXECUTE format($ddl$
  CREATE OR REPLACE FUNCTION %1$I.booking_owner_friend_reward_preview(
    p_owner uuid,p_technician uuid,p_service_minutes integer,p_booking uuid)
  RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $body$
  DECLARE cutoff timestamptz:=statement_timestamp(); result jsonb;
  BEGIN
   IF p_owner IS NULL OR p_technician IS NULL OR p_service_minutes IS NULL
      OR p_service_minutes<=0 OR p_service_minutes>1440 OR NOT EXISTS(
    SELECT 1 FROM platform_private.tenants t WHERE t.runtime_schema=%2$L
      AND t.status='active' AND (t.expires_at IS NULL OR t.expires_at>statement_timestamp())
      AND t.features->'membership'='true'::jsonb AND t.features->'booking'='true'::jsonb
      AND t.entitlements->'membershipTierEnabled' IS DISTINCT FROM 'false'::jsonb
   ) OR NOT EXISTS(
    SELECT 1 FROM %1$I.booking_settings cfg
    JOIN %1$I.booking_technicians bt ON bt.id=p_technician
    WHERE cfg.id=1 AND bt.id=ANY(cfg.primary_technician_ids)
      AND bt.is_active AND (to_jsonb(bt)->>'removed_at') IS NULL
   ) THEN RETURN '[]'::jsonb; END IF;
   IF p_booking IS NOT NULL THEN
    SELECT b.created_at INTO cutoff FROM %1$I.bookings b
    WHERE b.id=p_booking AND b.member_id=p_owner AND b.status IN ('pending','confirmed')
      AND b.request_id ~ '^BOOK-[A-Za-z0-9-]{8,95}$'
      AND b.service_recipient_member_id IS NULL;
    IF NOT FOUND THEN RETURN '[]'::jsonb; END IF;
   END IF;
   -- Match the existing completion recipient rule and rate. Grouping is
   -- private: return only visible names and each person's estimated minutes.
   WITH qualified AS (
    SELECT a.id,coalesce(nullif(btrim(a.display_name),''),'好友') name,
      tier.tier_key,floor(p_service_minutes::numeric*tier.friend_booking_bonus_percent/100)::integer minutes
    FROM %1$I.members b
    JOIN %1$I.member_friendships f ON b.id IN (f.member_a,f.member_b)
    JOIN %1$I.members a ON a.id=f.requested_by
    JOIN %1$I.membership_tier_settings tier ON tier.tier_key=%1$I.current_tier_key(a.id)
    WHERE b.id=p_owner AND a.id<>b.id
      AND f.status='accepted' AND f.updated_at<=cutoff
      AND a.is_test_account=b.is_test_account
      AND b.status='active' AND b.membership_status='active'
      AND a.status='active' AND a.membership_status='active'
      AND %1$I.has_current_membership_terms_consent(a.id)
      AND %1$I.has_current_membership_terms_consent(b.id)
      AND tier.friend_booking_bonus_percent>0
   ), groups AS (
    SELECT tier_key,minutes,jsonb_agg(name ORDER BY name,id) names
    FROM qualified WHERE minutes>0 GROUP BY tier_key,minutes
   )
   SELECT coalesce(jsonb_agg(jsonb_build_object('minutes',minutes,'names',names)
     ORDER BY minutes,tier_key),'[]'::jsonb) INTO result FROM groups;
   RETURN result;
  END;
  $body$;
  REVOKE ALL ON FUNCTION %1$I.booking_owner_friend_reward_preview(uuid,uuid,integer,uuid)
    FROM PUBLIC,anon,authenticated,service_role;
  GRANT EXECUTE ON FUNCTION %1$I.booking_owner_friend_reward_preview(uuid,uuid,integer,uuid) TO service_role;
 $ddl$,p_schema,p_schema);
END;
$fn$;
REVOKE ALL ON FUNCTION platform_private.install_booking_owner_friend_reward_preview(text)
 FROM PUBLIC,anon,authenticated,service_role;
DO $install$
DECLARE s text;
BEGIN
 FOR s IN SELECT runtime_schema FROM platform_private.tenants WHERE runtime_schema IS NOT NULL ORDER BY runtime_schema LOOP
  PERFORM platform_private.install_booking_owner_friend_reward_preview(s);
 END LOOP;
END;
$install$;
ALTER FUNCTION public.platform_provision_business(uuid) RENAME TO platform_provision_before_owner_friend_preview;
REVOKE ALL ON FUNCTION public.platform_provision_before_owner_friend_preview(uuid) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.platform_provision_business(p_tenant_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE s text;
BEGIN
 PERFORM public.platform_provision_before_owner_friend_preview(p_tenant_id);
 SELECT runtime_schema INTO STRICT s FROM platform_private.tenants WHERE id=p_tenant_id;
 PERFORM platform_private.install_booking_owner_friend_reward_preview(s);
END;
$fn$;
REVOKE ALL ON FUNCTION public.platform_provision_business(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_provision_business(uuid) TO service_role;
NOTIFY pgrst,'reload schema';

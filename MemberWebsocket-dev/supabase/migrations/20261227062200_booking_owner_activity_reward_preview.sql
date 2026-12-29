-- #448 read-only preview of the owner's existing tier-activity rule.
-- The draft facts are derived from the already-validated, dated booking quote
-- in the trusted Edge handler, never accepted from a user as reward authority.
-- No settlement function, award formula or historical row is changed.
CREATE FUNCTION platform_private.install_booking_owner_activity_reward_preview(p_schema text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
BEGIN
 IF p_schema IS NULL OR p_schema !~ '^business_[0-9a-f]{32}$' OR NOT EXISTS(
   SELECT 1 FROM platform_private.tenants t WHERE t.runtime_schema=p_schema
    AND p_schema=('business_'||replace(t.id::text,'-','')))
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_BUSINESS_SCHEMA'; END IF;
 EXECUTE format($ddl$
  CREATE OR REPLACE FUNCTION %1$I.booking_owner_activity_reward_preview(
    p_owner uuid,p_technician uuid,p_date date,p_party integer,p_items jsonb)
  RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $body$
  DECLARE owner_ids uuid[]; service_minutes integer; tier record;
   points integer; bonus integer; cards jsonb; points_allowed boolean;
  BEGIN
   IF p_owner IS NULL OR p_technician IS NULL OR p_date IS NULL OR p_party IS NULL OR p_party<1
      OR jsonb_typeof(p_items) IS DISTINCT FROM 'array'
      OR NOT EXISTS(SELECT 1 FROM platform_private.tenants t WHERE t.runtime_schema=%2$L
       AND t.status='active' AND (t.expires_at IS NULL OR t.expires_at>statement_timestamp())
       AND t.features @> '{"membership":true,"booking":true,"calendar":true}'::jsonb
       AND t.entitlements->'membershipTierEnabled' IS DISTINCT FROM 'false'::jsonb)
      OR NOT EXISTS(
        SELECT 1 FROM %1$I.booking_settings cfg JOIN %1$I.booking_technicians bt ON bt.id=p_technician
        WHERE cfg.id=1 AND p_party<=cfg.max_party_size AND bt.id=ANY(cfg.primary_technician_ids)
          AND bt.is_active AND (to_jsonb(bt)->>'removed_at') IS NULL)
      OR NOT EXISTS(SELECT 1 FROM %1$I.members m WHERE m.id=p_owner
       AND m.status='active' AND m.membership_status='active'
       AND %1$I.has_current_membership_terms_consent(m.id))
   THEN RETURN '{}'::jsonb; END IF;
   IF jsonb_array_length(p_items)<1 OR jsonb_array_length(p_items)>20 THEN RETURN '{}'::jsonb; END IF;
   -- A foreign/disabled or no-longer matching service fact makes the preview
   -- unknown. The dated published unit price is already verified by the Edge
   -- quote and is not replaced by a stale base price here.
   IF EXISTS(
    SELECT 1 FROM jsonb_to_recordset(p_items) i(service_id uuid,quantity integer,unit_price integer,duration_minutes integer,service_type text,counts_toward_membership boolean)
    LEFT JOIN %1$I.booking_services bs ON bs.id=i.service_id
    WHERE i.service_id IS NULL OR i.service_id='00000000-0000-4000-8000-000000000010'::uuid
       OR i.quantity IS NULL OR i.quantity<1 OR i.quantity>2
       OR i.unit_price IS NULL OR i.unit_price<0 OR i.duration_minutes IS NULL OR i.duration_minutes<=0 OR i.duration_minutes>1440
       OR i.service_type IS NULL OR i.counts_toward_membership IS NULL
       OR bs.id IS NULL OR bs.is_active IS DISTINCT FROM true
       OR bs.duration_minutes IS DISTINCT FROM i.duration_minutes
       OR coalesce(bs.service_type,'') IS DISTINCT FROM i.service_type
       OR bs.counts_toward_membership IS DISTINCT FROM i.counts_toward_membership
   ) THEN RETURN '{}'::jsonb; END IF;
   SELECT array_agg(service_id),coalesce(sum(duration_minutes*quantity) FILTER(WHERE counts_toward_membership),0)
    INTO owner_ids,service_minutes
    FROM jsonb_to_recordset(p_items) i(service_id uuid,quantity integer,duration_minutes integer,counts_toward_membership boolean);
   IF cardinality(owner_ids) IS DISTINCT FROM (SELECT count(DISTINCT id)::integer FROM unnest(owner_ids) id)
      OR service_minutes<=0 OR service_minutes>1440 THEN RETURN '{}'::jsonb; END IF;
   SELECT t.* INTO tier FROM %1$I.membership_tier_settings t
   WHERE t.required_service_minutes<=greatest(0,(SELECT coalesce(sum(e.minutes),0) FROM %1$I.service_time_entries e WHERE e.member_id=p_owner))
   ORDER BY t.required_service_minutes DESC LIMIT 1;
   IF NOT FOUND OR (tier.activity_bonus_percent=0 AND tier.activity_bonus_points=0) THEN RETURN '{}'::jsonb; END IF;
   -- Mirror the established settlement activity filtering on validated draft
   -- owner items. Actual booking_meets_activity_usage still evaluates stored
   -- rows at completion and remains authoritative.
   IF NOT EXISTS(
    SELECT 1 FROM %1$I.calendar_items c
    WHERE c.item_type='event' AND c.status='active'
      AND c.source_event_ticket_id IS NULL
      AND coalesce(c.link_url,'') NOT LIKE '%%source=event-ticket-calendar%%'
      AND coalesce(c.audience_type,'all')='all'
      AND c.starts_on<=p_date AND coalesce(c.ends_on,c.starts_on)>=p_date
      AND (coalesce(cardinality(c.allowed_tier_keys),0)=0 OR coalesce(
        array_position(array['general','silver','gold','platinum'],tier.tier_key)>=
          (SELECT min(array_position(array['general','silver','gold','platinum'],k))
           FROM unnest(c.allowed_tier_keys) k WHERE k=any(array['general','silver','gold','platinum'])),false))
      AND (coalesce(c.min_booking_party_size,0)=0 OR p_party>=c.min_booking_party_size)
      AND (coalesce(c.max_booking_party_size,0)=0 OR p_party<=c.max_booking_party_size)
      AND CASE WHEN jsonb_array_length(coalesce(c.required_service_groups,'[]'::jsonb))>0 THEN
        EXISTS(SELECT 1 FROM jsonb_array_elements(c.required_service_groups) grp(items)
          WHERE jsonb_typeof(grp.items)='array' AND jsonb_array_length(grp.items)>0
          AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements_text(grp.items) req(id)
             WHERE NOT EXISTS(SELECT 1 FROM unnest(owner_ids) b(id) WHERE b.id::text=req.id)))
       WHEN coalesce(cardinality(c.required_service_ids),0)=0 THEN true
       WHEN coalesce(c.required_service_match_mode,'any')='all' THEN c.required_service_ids<@owner_ids
       ELSE c.required_service_ids&&owner_ids END
      AND (coalesce(c.min_booking_amount_mode,'none')='none' OR
        (SELECT coalesce(sum(i.unit_price::bigint*i.quantity::bigint),0)
         FROM jsonb_to_recordset(p_items) i(service_id uuid,quantity integer,unit_price integer)
         WHERE c.min_booking_amount_mode='total' OR i.service_id=ANY(coalesce(c.min_booking_service_ids,'{}'::uuid[])))
        >=coalesce(c.min_booking_amount,0))
   ) THEN RETURN '{}'::jsonb; END IF;
   bonus:=round(service_minutes::numeric*tier.activity_bonus_percent/100)::integer;
   SELECT t.features->'points'='true'::jsonb INTO points_allowed FROM platform_private.tenants t WHERE t.runtime_schema=%2$L;
   points:=tier.activity_bonus_points;
   IF points>0 AND points_allowed IS TRUE THEN
    SELECT coalesce(jsonb_agg(jsonb_build_object('pointCardTitle',q.title,'points',points) ORDER BY q.id),'[]'::jsonb)
     INTO cards FROM (
       SELECT DISTINCT pc.id,pc.title
       FROM jsonb_to_recordset(p_items) i(service_type text,counts_toward_membership boolean)
       JOIN %1$I.booking_service_types bst ON lower(btrim(bst.name))=lower(btrim(i.service_type))
       JOIN %1$I.booking_service_type_rewards r ON r.service_type_id=bst.id
       JOIN %1$I.point_cards pc ON pc.id=r.point_card_id
       WHERE i.counts_toward_membership AND pc.status='active' AND (pc.expiry_mode='unlimited' OR pc.expires_on>=p_date)
     ) q;
   END IF;
   RETURN jsonb_strip_nulls(jsonb_build_object(
    'activityMinutes',CASE WHEN bonus>0 THEN bonus ELSE NULL END,
    'activityPoints',CASE WHEN jsonb_array_length(coalesce(cards,'[]'::jsonb))>0 THEN cards ELSE NULL END));
  END;
  $body$;
  REVOKE ALL ON FUNCTION %1$I.booking_owner_activity_reward_preview(uuid,uuid,date,integer,jsonb) FROM PUBLIC,anon,authenticated,service_role;
  GRANT EXECUTE ON FUNCTION %1$I.booking_owner_activity_reward_preview(uuid,uuid,date,integer,jsonb) TO service_role;

  -- One request for both owner previews. The existing friend scope and
  -- settlement remain unchanged; a formerly owned edit is rechecked.
  CREATE OR REPLACE FUNCTION %1$I.booking_owner_rewards_preview(
    p_owner uuid,p_technician uuid,p_date date,p_party integer,p_items jsonb,p_service_minutes integer,p_booking uuid)
  RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $body$
  DECLARE activity jsonb; friends jsonb;
  BEGIN
   IF p_booking IS NOT NULL AND NOT EXISTS(
    SELECT 1 FROM %1$I.bookings b WHERE b.id=p_booking AND b.member_id=p_owner
      AND b.status IN ('pending','confirmed') AND b.service_recipient_member_id IS NULL
   ) THEN RETURN '{}'::jsonb; END IF;
   SELECT %1$I.booking_owner_activity_reward_preview(p_owner,p_technician,p_date,p_party,p_items) INTO activity;
   SELECT %1$I.booking_owner_friend_reward_preview(p_owner,p_technician,p_service_minutes,p_booking) INTO friends;
   RETURN coalesce(activity,'{}'::jsonb) || CASE WHEN jsonb_array_length(coalesce(friends,'[]'::jsonb))>0
     THEN jsonb_build_object('friendRewards',friends) ELSE '{}'::jsonb END;
  END;
  $body$;
  REVOKE ALL ON FUNCTION %1$I.booking_owner_rewards_preview(uuid,uuid,date,integer,jsonb,integer,uuid) FROM PUBLIC,anon,authenticated,service_role;
  GRANT EXECUTE ON FUNCTION %1$I.booking_owner_rewards_preview(uuid,uuid,date,integer,jsonb,integer,uuid) TO service_role;
 $ddl$,p_schema,p_schema);
END;
$fn$;
REVOKE ALL ON FUNCTION platform_private.install_booking_owner_activity_reward_preview(text) FROM PUBLIC,anon,authenticated,service_role;
DO $install$
DECLARE s text;
BEGIN
 FOR s IN SELECT runtime_schema FROM platform_private.tenants WHERE runtime_schema IS NOT NULL ORDER BY runtime_schema LOOP
  PERFORM platform_private.install_booking_owner_activity_reward_preview(s);
 END LOOP;
END;
$install$;
ALTER FUNCTION public.platform_provision_business(uuid) RENAME TO platform_provision_before_owner_activity_preview;
REVOKE ALL ON FUNCTION public.platform_provision_before_owner_activity_preview(uuid) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.platform_provision_business(p_tenant_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE s text;
BEGIN
 PERFORM public.platform_provision_before_owner_activity_preview(p_tenant_id);
 SELECT runtime_schema INTO STRICT s FROM platform_private.tenants WHERE id=p_tenant_id;
 PERFORM platform_private.install_booking_owner_activity_reward_preview(s);
END;
$fn$;
REVOKE ALL ON FUNCTION public.platform_provision_business(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_provision_business(uuid) TO service_role;
NOTIFY pgrst,'reload schema';

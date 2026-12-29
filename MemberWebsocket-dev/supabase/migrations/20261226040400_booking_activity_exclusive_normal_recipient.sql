-- #505 normal reward recipient selection for the existing single-recipient
-- settlement path. Owner/first actual configured staff takes precedence;
-- otherwise retain the legacy scalar assignment or a qualifying linked friend
-- with an additional designation. No ticket, referral, companion bonus rate,
-- multi-recipient allocation or historical correction rule is rewritten here.
CREATE FUNCTION platform_private.booking_activity_exclusive_normal_primary(p_schema text,p_booking uuid)
RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE owner_id uuid; delegated_id uuid; legacy_id uuid; first_id uuid; ids uuid[];
 legacy_assigned boolean; candidate record; linked record;
BEGIN
 IF p_schema IS NULL OR p_schema !~ '^business_[0-9a-f]{32}$' OR NOT EXISTS(
  SELECT 1 FROM platform_private.tenants t WHERE t.runtime_schema=p_schema
   AND p_schema=('business_'||replace(t.id::text,'-','')))
 THEN RAISE EXCEPTION 'INVALID_BOOKING_COMPANION'; END IF;
 EXECUTE format($read$SELECT b.member_id,b.service_recipient_member_id,cfg.primary_technician_id,
   cfg.primary_technician_ids,(SELECT p.technician_id FROM %1$I.booking_participants p WHERE p.booking_id=b.id AND p.position=1)
  FROM %1$I.bookings b JOIN %1$I.booking_settings cfg ON cfg.id=1 WHERE b.id=$1$read$,p_schema)
 INTO owner_id,delegated_id,legacy_id,ids,first_id USING p_booking;
 IF owner_id IS NULL OR coalesce(cardinality(ids),0)=0 THEN RETURN legacy_id; END IF;
 IF first_id=ANY(ids) THEN RETURN first_id; END IF;
 -- Keep existing scalar-selected companions/unnamed guests and delegated
 -- records on their original path, without adding delegated or guest awards.
 EXECUTE format('SELECT EXISTS(SELECT 1 FROM %I.booking_participants WHERE booking_id=$1 AND technician_id=$2)',p_schema)
 INTO legacy_assigned USING p_booking,legacy_id;
 IF legacy_assigned OR delegated_id IS NOT NULL THEN RETURN legacy_id; END IF;
 FOR candidate IN EXECUTE format($c$SELECT technician_id FROM %I.booking_participants
  WHERE booking_id=$1 AND position>1 AND companion_selected AND friend_member_id IS NOT NULL
   AND technician_id=ANY($2) ORDER BY position$c$,p_schema) USING p_booking,ids
 LOOP
  SELECT * INTO linked FROM platform_private.companion_primary_recipient(p_schema,p_booking,owner_id,candidate.technician_id,false);
  IF linked.eligible IS TRUE THEN RETURN candidate.technician_id; END IF;
 END LOOP;
 RETURN legacy_id;
END;
$fn$;
REVOKE ALL ON FUNCTION platform_private.booking_activity_exclusive_normal_primary(text,uuid)
 FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION platform_private.install_booking_activity_exclusive_normal_recipient(p_schema text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE d text; anchor text;
BEGIN
 IF p_schema IS NULL OR p_schema !~ '^business_[0-9a-f]{32}$' OR NOT EXISTS(
  SELECT 1 FROM platform_private.tenants t WHERE t.runtime_schema=p_schema
   AND p_schema=('business_'||replace(t.id::text,'-','')))
 THEN RAISE EXCEPTION 'INVALID_BOOKING_COMPANION'; END IF;
 d:=pg_get_functiondef(format('%I.complete_booking_with_rewards_base(uuid,timestamptz,text,text)',p_schema)::regprocedure);
 IF strpos(d,'booking_activity_exclusive_normal_primary')=0 THEN
  anchor:=format('select primary_technician_id into v_primary_technician_id from %I.booking_settings where id=1;',p_schema);
  d:=platform_private.friend_booking_bonus_replace_once(d,anchor,
   format('select platform_private.booking_activity_exclusive_normal_primary(%L,p_booking_id) into v_primary_technician_id;',p_schema));
  anchor:=format($old$  select primary_technician_id
    into v_primary_technician_id
  from %I.booking_settings
  where id = 1;$old$,p_schema);
  -- Existing recipient and relationship checks/locks precede this nonwaiting
  -- settings lock. A changed designation causes a conflict instead of silently
  -- awarding against a different selection. Existing ineligible friend
  -- handling below still completes without reward rather than crediting owner.
  d:=platform_private.friend_booking_bonus_replace_once(d,anchor,format($new$  IF NOT v_companion_blocked THEN
    BEGIN
     PERFORM 1 FROM %1$I.booking_settings WHERE id=1 FOR SHARE NOWAIT;
     IF v_primary_technician_id IS DISTINCT FROM platform_private.booking_activity_exclusive_normal_primary(%2$L,p_booking_id)
     THEN RAISE EXCEPTION 'BOOKING_CONFLICT'; END IF;
    EXCEPTION WHEN lock_not_available THEN RAISE EXCEPTION 'BOOKING_CONFLICT';
    END;
  END IF;$new$,p_schema,p_schema));
  EXECUTE d;
 END IF;
 d:=pg_get_functiondef(format('%I.booking_companion_primary_preview(uuid[])',p_schema)::regprocedure);
 IF strpos(d,'booking_activity_exclusive_normal_primary')=0 THEN
  d:=platform_private.friend_booking_bonus_replace_once(d,'cfg.primary_technician_id,false)',
   format('platform_private.booking_activity_exclusive_normal_primary(%L,b.id),false)',p_schema));
  EXECUTE d;
 END IF;
END;
$fn$;
REVOKE ALL ON FUNCTION platform_private.install_booking_activity_exclusive_normal_recipient(text)
 FROM PUBLIC,anon,authenticated,service_role;
DO $install$
DECLARE s text;
BEGIN
 FOR s IN SELECT runtime_schema FROM platform_private.tenants WHERE runtime_schema IS NOT NULL ORDER BY runtime_schema LOOP
  PERFORM platform_private.install_booking_activity_exclusive_normal_recipient(s);
 END LOOP;
END;
$install$;
ALTER FUNCTION public.platform_provision_business(uuid) RENAME TO platform_provision_before_exclusive_normal_recipient;
REVOKE ALL ON FUNCTION public.platform_provision_before_exclusive_normal_recipient(uuid) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.platform_provision_business(p_tenant_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE s text;
BEGIN
 PERFORM public.platform_provision_before_exclusive_normal_recipient(p_tenant_id);
 SELECT runtime_schema INTO STRICT s FROM platform_private.tenants WHERE id=p_tenant_id;
 PERFORM platform_private.install_booking_activity_exclusive_normal_recipient(s);
END;
$fn$;
REVOKE ALL ON FUNCTION public.platform_provision_business(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_provision_business(uuid) TO service_role;
NOTIFY pgrst,'reload schema';

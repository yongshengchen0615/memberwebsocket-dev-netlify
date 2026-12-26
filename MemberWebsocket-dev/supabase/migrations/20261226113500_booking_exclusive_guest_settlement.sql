-- #448. A technician in the legacy first slot may be serving an unnamed
-- guest. Such a service has no member recipient and cannot generate the
-- owner's points or an inviter credit. No historical rows are recalculated.
-- Existing completion, preview and tier bonus functions share this helper.
CREATE OR REPLACE FUNCTION platform_private.booking_activity_exclusive_normal_primary(p_schema text,p_booking uuid)
RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE owner_id uuid; delegated_id uuid; legacy_id uuid; first_id uuid; ids uuid[];
 candidate record; linked record;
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
 IF delegated_id IS NOT NULL THEN RETURN legacy_id; END IF;

 -- Retain the existing scalar-linked preview and locked eligibility check
 -- (including blocked/deleted friends). Other designations keep participant
 -- order. Never fall back to an unlinked guest or to the booking header.
 FOR candidate IN EXECUTE format($c$SELECT technician_id FROM %I.booking_participants
  WHERE booking_id=$1 AND position>1 AND companion_selected
   AND technician_id=ANY($2)
  ORDER BY (technician_id=$3) DESC,position$c$,p_schema) USING p_booking,ids,legacy_id
 LOOP
  IF candidate.technician_id=legacy_id THEN RETURN legacy_id; END IF;
  SELECT * INTO linked FROM platform_private.companion_primary_recipient(p_schema,p_booking,owner_id,candidate.technician_id,false);
  IF linked.eligible IS TRUE THEN RETURN candidate.technician_id; END IF;
 END LOOP;
 RETURN NULL;
END;
$fn$;
REVOKE ALL ON FUNCTION platform_private.booking_activity_exclusive_normal_primary(text,uuid)
 FROM PUBLIC,anon,authenticated,service_role;

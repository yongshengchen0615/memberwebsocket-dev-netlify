-- Keep companion identity separate from historic service_recipient_member_id.
-- Never attach a friend to participant 1, which remains the booking owner.
CREATE FUNCTION platform_private.install_booking_companion_columns(p_schema text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
BEGIN
 IF p_schema !~ '^business_[a-f0-9]{32}$' OR NOT EXISTS(
  SELECT 1 FROM platform_private.tenants WHERE runtime_schema=p_schema)
 THEN RAISE EXCEPTION 'INVALID_BOOKING_COMPANION'; END IF;
 EXECUTE format($ddl$
  ALTER TABLE %1$I.bookings ADD COLUMN IF NOT EXISTS companion_reserved_primary_id uuid,
   ADD COLUMN IF NOT EXISTS companion_reserved_owner_participant_id uuid;
  ALTER TABLE %1$I.booking_participants ADD COLUMN IF NOT EXISTS companion_selected boolean NOT NULL DEFAULT false CHECK(position>1 OR NOT companion_selected),
   ADD COLUMN IF NOT EXISTS friend_member_id uuid
   REFERENCES %1$I.members(id) ON DELETE SET NULL CHECK (position>1 OR friend_member_id IS NULL);
  CREATE UNIQUE INDEX IF NOT EXISTS booking_participants_unique_friend
   ON %1$I.booking_participants(booking_id,friend_member_id) WHERE friend_member_id IS NOT NULL;
 $ddl$,p_schema);
 EXECUTE format($ddl$
  CREATE OR REPLACE FUNCTION %1$I.booking_companion_friends(p_owner uuid)
  RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $list$
   SELECT coalesce(jsonb_agg(jsonb_build_object('id',m.id,'name',coalesce(nullif(btrim(m.display_name),''),'好友'),
     'gender',CASE lower(m.salutation) WHEN 'mr' THEN 'male' WHEN 'ms' THEN 'female' ELSE '' END)
     ORDER BY m.display_name,m.id),'[]'::jsonb)
    FROM %1$I.members a
    JOIN %1$I.member_friendships f ON a.id IN (f.member_a,f.member_b)
    JOIN %1$I.members m ON m.id=CASE WHEN f.member_a=a.id THEN f.member_b ELSE f.member_a END
    WHERE a.id=p_owner AND a.status='active' AND a.membership_status='active'
     AND m.status='active' AND m.membership_status='active' AND m.is_test_account=a.is_test_account
     AND f.status='accepted' AND %1$I.has_current_membership_terms_consent(m.id)
     AND EXISTS(SELECT 1 FROM platform_private.tenants t WHERE t.runtime_schema=%2$L AND t.status='active'
        AND (t.expires_at IS NULL OR t.expires_at>statement_timestamp())
        AND t.features->'membership'='true'::jsonb AND t.features->'booking'='true'::jsonb)
  $list$;
  REVOKE ALL ON FUNCTION %1$I.booking_companion_friends(uuid) FROM PUBLIC,anon,authenticated;
  GRANT EXECUTE ON FUNCTION %1$I.booking_companion_friends(uuid) TO service_role;
 $ddl$,p_schema,p_schema);
END $fn$;
REVOKE ALL ON FUNCTION platform_private.install_booking_companion_columns(text) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION platform_private.persist_booking_companions(
 p_schema text,p_booking uuid,p_owner uuid,p_parts jsonb,p_replay boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE part record; ids uuid[]:='{}'; candidate uuid; existing uuid; existing_selected boolean; owner_test boolean;
 eligible boolean; owner_valid boolean; booking_valid boolean; actual_count integer;
BEGIN
 IF p_schema !~ '^business_[a-f0-9]{32}$' OR NOT EXISTS(
  SELECT 1 FROM platform_private.tenants WHERE runtime_schema=p_schema)
 THEN RAISE EXCEPTION 'INVALID_BOOKING_COMPANION'; END IF;
 IF jsonb_typeof(p_parts) IS DISTINCT FROM 'array' THEN
  RAISE EXCEPTION 'INVALID_BOOKING_COMPANION'; END IF;
 -- Existing ordinary bookings with no companion selection have no extra
 -- eligibility requirement; their legacy terms and member policy still apply.
 IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements(p_parts) j WHERE j ? 'friendMemberId') THEN
  EXECUTE format('SELECT EXISTS(SELECT 1 FROM %I.booking_participants WHERE booking_id=$1 AND (friend_member_id IS NOT NULL OR companion_selected))',p_schema)
   INTO eligible USING p_booking;
  IF eligible THEN RAISE EXCEPTION 'REQUEST_ID_CONFLICT'; END IF;
  RETURN;
 END IF;
 EXECUTE format($q$SELECT true FROM %I.bookings WHERE id=$1 AND member_id=$2
  AND service_recipient_member_id IS NULL FOR UPDATE$q$,p_schema)
 INTO booking_valid USING p_booking,p_owner;
 IF booking_valid IS DISTINCT FROM true THEN RAISE EXCEPTION 'INVALID_BOOKING_COMPANION'; END IF;
 EXECUTE format('SELECT count(*)::int FROM %I.booking_participants WHERE booking_id=$1',p_schema)
  INTO actual_count USING p_booking;
 IF actual_count<>jsonb_array_length(p_parts) THEN RAISE EXCEPTION 'INVALID_BOOKING_COMPANION'; END IF;
 EXECUTE format($q$SELECT true,is_test_account FROM %I.members WHERE id=$1
  AND status='active' AND membership_status='active' FOR SHARE NOWAIT$q$,p_schema)
  INTO owner_valid,owner_test USING p_owner;
 IF owner_valid IS DISTINCT FROM true THEN RAISE EXCEPTION 'INVALID_BOOKING_COMPANION'; END IF;
 FOR part IN SELECT value j,ordinality pos FROM jsonb_array_elements(p_parts) WITH ORDINALITY LOOP
  candidate:=null;
  IF part.j ? 'friendMemberId' AND part.j->'friendMemberId' <> 'null'::jsonb THEN
   IF jsonb_typeof(part.j->'friendMemberId')<>'string' OR
     part.j->>'friendMemberId' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
   THEN RAISE EXCEPTION 'INVALID_BOOKING_COMPANION'; END IF;
   candidate:=(part.j->>'friendMemberId')::uuid;
   IF part.pos=1 OR candidate=p_owner OR candidate=ANY(ids) THEN
    RAISE EXCEPTION 'INVALID_BOOKING_COMPANION'; END IF;
   ids:=array_append(ids,candidate);
  END IF;
  IF p_replay THEN
   EXECUTE format('SELECT friend_member_id,companion_selected FROM %I.booking_participants WHERE booking_id=$1 AND position=$2',p_schema)
    INTO existing,existing_selected USING p_booking,part.pos;
   IF candidate IS DISTINCT FROM existing OR (candidate IS NOT NULL) IS DISTINCT FROM existing_selected THEN RAISE EXCEPTION 'REQUEST_ID_CONFLICT'; END IF;
   CONTINUE;
  END IF;
  IF candidate IS NOT NULL THEN
   IF NOT EXISTS(SELECT 1 FROM platform_private.tenants t WHERE t.runtime_schema=p_schema AND t.status='active'
     AND (t.expires_at IS NULL OR t.expires_at>statement_timestamp())
     AND t.features->'membership'='true'::jsonb AND t.features->'booking'='true'::jsonb) THEN
    RAISE EXCEPTION 'INVALID_BOOKING_COMPANION'; END IF;
   -- Lock both accepted relationship and friend identity; removal, blocking
   -- and suspension cannot race the booking transaction.
   EXECUTE format($q$SELECT true FROM %1$I.member_friendships f
    JOIN %1$I.members m ON m.id=$2
    WHERE f.member_a=least($1,$2) AND f.member_b=greatest($1,$2)
      AND f.status='accepted' AND m.status='active' AND m.membership_status='active'
      AND m.is_test_account IS NOT DISTINCT FROM $3
      AND %1$I.has_current_membership_terms_consent(m.id)
      AND CASE lower(m.salutation) WHEN 'mr' THEN $4='male' WHEN 'ms' THEN $4='female' ELSE true END
    FOR SHARE OF f,m NOWAIT$q$,p_schema)
    INTO eligible USING p_owner,candidate,owner_test,part.j->>'gender';
   IF eligible IS DISTINCT FROM true THEN RAISE EXCEPTION 'INVALID_BOOKING_COMPANION'; END IF;
  END IF;
 END LOOP;
 IF p_replay THEN RETURN; END IF;
 IF cardinality(ids)=0 THEN
  -- Ordinary guest bookings must not alter the booking row or emit an extra
  -- update. Clearing the last linked guest is the only no-friend write.
  EXECUTE format('UPDATE %I.bookings SET companion_reserved_primary_id=NULL,companion_reserved_owner_participant_id=NULL WHERE id=$1 AND (companion_reserved_primary_id IS NOT NULL OR companion_reserved_owner_participant_id IS NOT NULL)',p_schema)
   USING p_booking;
  EXECUTE format('UPDATE %I.booking_participants SET friend_member_id=NULL,companion_selected=false WHERE booking_id=$1 AND (friend_member_id IS NOT NULL OR companion_selected)',p_schema)
   USING p_booking;
  RETURN;
 END IF;
 -- Reserve evidence is only written from the member's authenticated group
 -- transaction, never by a later staff reassignment.
 EXECUTE format($q$UPDATE %1$I.bookings b SET (companion_reserved_primary_id,companion_reserved_owner_participant_id)=(
   SELECT cfg.primary_technician_id,first.id FROM %1$I.booking_settings cfg
   JOIN %1$I.booking_participants first ON first.booking_id=b.id AND first.position=1
   AND first.technician_id=cfg.primary_technician_id WHERE cfg.id=1)
   WHERE b.id=$1$q$,p_schema) USING p_booking;
 -- Clear then apply to permit intentional swaps without violating uniqueness.
 EXECUTE format('UPDATE %I.booking_participants SET friend_member_id=NULL,companion_selected=false WHERE booking_id=$1 AND (friend_member_id IS NOT NULL OR companion_selected)',p_schema)
  USING p_booking;
 FOR part IN SELECT value j,ordinality pos FROM jsonb_array_elements(p_parts) WITH ORDINALITY LOOP
  candidate:=(part.j->>'friendMemberId')::uuid;
  IF candidate IS NOT NULL THEN
   EXECUTE format('UPDATE %I.booking_participants SET friend_member_id=$3,companion_selected=true WHERE booking_id=$1 AND position=$2',p_schema)
    USING p_booking,part.pos,candidate;
  END IF;
 END LOOP;
EXCEPTION WHEN lock_not_available THEN
 RAISE EXCEPTION 'BOOKING_CONFLICT';
END $fn$;
REVOKE ALL ON FUNCTION platform_private.persist_booking_companions(text,uuid,uuid,jsonb,boolean) FROM PUBLIC,anon,authenticated,service_role;

-- Install into tenant write entrypoints. The existing reminder wrappers retain
-- existing eligibility/roster/benefits checks and rollback everything together.
CREATE FUNCTION platform_private.install_booking_companion_writers(p_schema text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE f record; d text; anchor text; patched integer:=0;
BEGIN
 PERFORM platform_private.install_booking_companion_columns(p_schema);
 FOR f IN SELECT p.oid,p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
  WHERE n.nspname=p_schema AND p.proargnames[p.pronargs]='p_reminder_lead_hours'
   AND p.proname IN ('create_group_booking_with_benefits_reminder_v2','update_group_booking_with_benefits_reminder_v2')
 LOOP
  d:=pg_get_functiondef(f.oid);
  IF position('platform_private.persist_booking_companions(' IN d)>0 THEN patched:=patched+1; CONTINUE; END IF;
  IF f.proname LIKE 'create_%' THEN
   anchor:='  if v_existed then';
   d:=platform_private.booking_roster_replace_once(d,anchor,
    format('  perform platform_private.persist_booking_companions(%L,v_booking.id,p_member_id,p_participants,v_existed);',p_schema)||E'\n'||anchor);
  ELSE
   -- Fail closed for cached clients that omit companion identity during update:
   -- an explicit selection is required on every guest row if the old booking
   -- includes a friend. Existing administrative item edits keep participant ids.
   d:=platform_private.booking_roster_replace_once(d,E'declare\n',E'declare\n  v_companion_replay boolean;\n');
   anchor:='  v_booking := ';
   d:=platform_private.booking_roster_replace_once(d,anchor,format($q$
    v_companion_replay:=exists(select 1 from %1$I.bookings where id=p_booking_id and member_id=p_member_id and request_id=p_request_id);
    if exists(select 1 from %1$I.booking_participants where booking_id=p_booking_id and (friend_member_id is not null or companion_selected))
      and exists(select 1 from jsonb_array_elements(p_participants) j(value)
         where not (value ? 'friendMemberId'))
    then raise exception 'REQUEST_ID_CONFLICT'; end if;
    %2$s$q$,p_schema,anchor));
   anchor:='  if p_reminder_enabled and (';
   d:=platform_private.booking_roster_replace_once(d,anchor,
    format('  perform platform_private.persist_booking_companions(%L,v_booking.id,p_member_id,p_participants,v_companion_replay);',p_schema)||E'\n'||anchor);
  END IF;
  EXECUTE d;
  patched:=patched+1;
 END LOOP;
 IF patched<>2 THEN RAISE EXCEPTION 'BOOKING_COMPANION_WRITER_CONTRACT_CHANGED'; END IF;
END $fn$;
REVOKE ALL ON FUNCTION platform_private.install_booking_companion_writers(text) FROM PUBLIC,anon,authenticated,service_role;

DO $rollout$
DECLARE s text;
BEGIN
 FOR s IN SELECT runtime_schema FROM platform_private.tenants WHERE runtime_schema IS NOT NULL LOOP
  PERFORM platform_private.install_booking_companion_writers(s);
 END LOOP;
END $rollout$;

ALTER FUNCTION public.platform_provision_business(uuid) RENAME TO platform_provision_before_companion_identity;
REVOKE ALL ON FUNCTION public.platform_provision_before_companion_identity(uuid) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.platform_provision_business(p_tenant_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE s text;
BEGIN
 PERFORM public.platform_provision_before_companion_identity(p_tenant_id);
 SELECT runtime_schema INTO STRICT s FROM platform_private.tenants WHERE id=p_tenant_id;
 PERFORM platform_private.install_booking_companion_writers(s);
END $fn$;
REVOKE ALL ON FUNCTION public.platform_provision_business(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_provision_business(uuid) TO service_role;
NOTIFY pgrst,'reload schema';

-- Normal primary-technician reward follows the actual linked service
-- participant, not the owner of the group reservation. Old delegated records
-- retain their own accounting, and unnamed guests retain legacy behavior.
CREATE FUNCTION platform_private.companion_primary_recipient(
 p_schema text,p_booking uuid,p_owner uuid,p_primary uuid,p_lock boolean)
RETURNS TABLE(participant_id uuid,friend_id uuid,eligible boolean,friend_name text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE candidate record; lock_sql text; qualified boolean; assigned_count integer;
BEGIN
 IF p_schema !~ '^business_[a-f0-9]{32}$' OR NOT EXISTS(
  SELECT 1 FROM platform_private.tenants WHERE runtime_schema=p_schema)
 THEN RAISE EXCEPTION 'INVALID_BOOKING_COMPANION'; END IF;
 EXECUTE format($q$SELECT p.id,p.friend_member_id,m.display_name
  FROM %1$I.bookings b JOIN %1$I.booking_participants p ON p.booking_id=b.id
  LEFT JOIN %1$I.members m ON m.id=p.friend_member_id
  WHERE b.id=$1 AND b.member_id=$2 AND b.service_recipient_member_id IS NULL
    AND p.position>1 AND p.companion_selected AND p.technician_id=$3$q$,p_schema)
  INTO candidate USING p_booking,p_owner,p_primary;
 IF candidate.id IS NULL THEN RETURN; END IF;
 participant_id:=candidate.id; friend_id:=candidate.friend_member_id; friend_name:=candidate.display_name; eligible:=false;
 -- Canonical writers already reject duplicate technicians. Fail closed for
 -- a malformed historical group instead of crediting another person's items.
 EXECUTE format('SELECT count(*)::int FROM %I.booking_participants WHERE booking_id=$1 AND technician_id=$2',p_schema)
  INTO assigned_count USING p_booking,p_primary;
 IF assigned_count<>1 THEN RETURN NEXT; RETURN; END IF;
 IF friend_id IS NULL OR friend_id=p_owner THEN RETURN NEXT; RETURN; END IF;
 IF NOT EXISTS(SELECT 1 FROM platform_private.tenants t WHERE t.runtime_schema=p_schema AND t.status='active'
   AND (t.expires_at IS NULL OR t.expires_at>statement_timestamp())
   AND t.features->'membership'='true'::jsonb AND t.features->'booking'='true'::jsonb)
 THEN RETURN NEXT; RETURN; END IF;
 lock_sql:=CASE WHEN p_lock THEN ' FOR SHARE OF rel NOWAIT' ELSE '' END;
 EXECUTE format($q$SELECT true FROM %1$I.members a
  JOIN %1$I.members f ON f.id=$2
  JOIN %1$I.member_friendships rel ON rel.member_a=least(a.id,f.id) AND rel.member_b=greatest(a.id,f.id)
  WHERE a.id=$1 AND rel.status='accepted' AND f.status='active' AND f.membership_status='active'
    AND a.is_test_account=f.is_test_account AND %1$I.has_current_membership_terms_consent(f.id)%2$s$q$,p_schema,lock_sql)
  INTO qualified USING p_owner,friend_id;
 eligible:=coalesce(qualified,false);
 RETURN NEXT;
EXCEPTION WHEN lock_not_available THEN RAISE EXCEPTION 'BOOKING_CONFLICT: COMPANION_BOOKING_BONUS_BUSY';
END $fn$;
REVOKE ALL ON FUNCTION platform_private.companion_primary_recipient(text,uuid,uuid,uuid,boolean) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION platform_private.install_companion_normal_primary_reward(p_schema text)
RETURNS void LANGUAGE plpgsql SET search_path='' AS $fn$
DECLARE src text; name text; anchor text;
BEGIN
 IF p_schema !~ '^business_[a-f0-9]{32}$' OR NOT EXISTS(
  SELECT 1 FROM platform_private.tenants WHERE runtime_schema=p_schema)
 THEN RAISE EXCEPTION 'INVALID_BOOKING_COMPANION'; END IF;
 EXECUTE format($ddl$
  CREATE OR REPLACE FUNCTION %1$I.booking_companion_primary_preview(p_booking_ids uuid[])
  RETURNS jsonb LANGUAGE sql SECURITY DEFINER STABLE SET search_path='' AS $view$
    SELECT coalesce(jsonb_object_agg(b.id,jsonb_build_object('position',p.position,'name',coalesce(r.friend_name,'同行好友'),'eligible',r.eligible)),'{}'::jsonb)
      FROM %1$I.bookings b JOIN %1$I.booking_settings cfg ON cfg.id=1
      CROSS JOIN LATERAL platform_private.companion_primary_recipient(%2$L,b.id,b.member_id,cfg.primary_technician_id,false) r
      JOIN %1$I.booking_participants p ON p.id=r.participant_id
      WHERE b.id=ANY(p_booking_ids) AND b.status IN ('pending','confirmed')
  $view$;
  REVOKE ALL ON FUNCTION %1$I.booking_companion_primary_preview(uuid[]) FROM PUBLIC,anon,authenticated;
  GRANT EXECUTE ON FUNCTION %1$I.booking_companion_primary_preview(uuid[]) TO service_role;
 $ddl$,p_schema,p_schema);
 SELECT pg_get_functiondef(format('%I.complete_booking_with_rewards_base(uuid,timestamptz,text,text)',p_schema)::regprocedure) INTO STRICT src;
 IF strpos(src,'v_companion_primary record')=0 THEN
  src:=platform_private.friend_booking_bonus_replace_once(src,'  v_primary_technician_id uuid;',
    '  v_primary_technician_id uuid; v_companion_primary record; v_companion_blocked boolean:=false;');
  anchor:='  v_recipient_member_id := coalesce(v_booking.service_recipient_member_id,v_actor_member_id);';
  src:=platform_private.friend_booking_bonus_replace_once(src,anchor,format($p$
  %2$s
  select primary_technician_id into v_primary_technician_id from %1$I.booking_settings where id=1;
  select * into v_companion_primary from platform_private.companion_primary_recipient(%3$L,p_booking_id,v_actor_member_id,v_primary_technician_id,false);
  if v_companion_primary.participant_id is not null and v_companion_primary.friend_id is not null then
    v_recipient_member_id:=v_companion_primary.friend_id;
  end if;
  $p$,p_schema,anchor,p_schema));
  anchor:=format('  perform 1 from %I.members where id in(v_actor_member_id,v_recipient_member_id) order by id for update;',p_schema);
  src:=platform_private.friend_booking_bonus_replace_once(src,anchor,format($p$
  %2$s
  if v_companion_primary.participant_id is not null then
    select * into v_companion_primary from platform_private.companion_primary_recipient(%1$L,p_booking_id,v_actor_member_id,v_primary_technician_id,true);
    if v_companion_primary.eligible is distinct from true or v_companion_primary.friend_id is distinct from v_recipient_member_id then
      v_recipient_member_id:=v_actor_member_id;
      v_companion_blocked:=true;
    end if;
  end if;
  $p$,p_schema,anchor));
  -- The remaining original query finds the configured primary after the
  -- existing owner/recipient checks; block reward calculations for a linked
  -- person who is no longer eligible, without blocking order completion.
  anchor:=format($p$  select primary_technician_id
    into v_primary_technician_id
  from %I.booking_settings
  where id = 1;$p$,p_schema);
  src:=platform_private.friend_booking_bonus_replace_once(src,anchor,anchor||E'\n  if v_companion_blocked then v_primary_technician_id:=null; end if;');
  src:=platform_private.friend_booking_bonus_replace_once(src,'  if v_actor_member_id <> v_recipient_member_id then',
    '  if v_actor_member_id <> v_recipient_member_id and v_booking.service_recipient_member_id is not null then');
  src:=platform_private.friend_booking_bonus_replace_once(src,
    $p$'friendRewardMinutes',case when v_actor_member_id<>v_recipient_member_id then$p$,
    $p$'companionRewardParticipantId',v_companion_primary.participant_id,
    'friendRewardMinutes',case when v_actor_member_id<>v_recipient_member_id and v_booking.service_recipient_member_id is not null then$p$);
  EXECUTE src;
 END IF;
 SELECT pg_get_functiondef(format('%I.complete_booking_with_rewards_request(uuid,timestamptz,text,text)',p_schema)::regprocedure) INTO STRICT src;
 anchor:=format('%I.booking_reward_context((result->>''primaryTechnicianId'')::uuid)',p_schema);
 IF strpos(src,'companionRewardParticipantId')=0 THEN
  src:=platform_private.friend_booking_bonus_replace_once(src,anchor,
   anchor||$p$||case when result->>'companionRewardParticipantId' is not null then
    jsonb_build_object('companionRewardParticipantId',result->'companionRewardParticipantId') else '{}'::jsonb end$p$);
  EXECUTE src;
 END IF;
 SELECT pg_get_functiondef(format('%I.calculate_corrected_booking_settlement(uuid,jsonb)',p_schema)::regprocedure) INTO STRICT src;
 anchor:=$p$bp.technician_id=(p_context->>'primaryTechnicianId')::uuid$p$;
 IF strpos(src,'companionRewardParticipantId')=0 THEN
  src:=platform_private.friend_booking_bonus_replace_once(src,anchor,
   anchor||$p$ and (p_context->>'companionRewardParticipantId' is null or bp.id=(p_context->>'companionRewardParticipantId')::uuid)$p$);
  EXECUTE src;
 END IF;
 FOREACH name IN ARRAY ARRAY['correct_completed_booking_request','root_correct_completed_booking_request'] LOOP
  SELECT pg_get_functiondef(format('%I.%I(uuid,timestamptz,text,text,text,jsonb,boolean,jsonb)',p_schema,name)::regprocedure) INTO STRICT src;
  IF strpos(src,'companionRewardParticipantId')>0 THEN CONTINUE; END IF;
  src:=platform_private.friend_booking_bonus_replace_once(src,'delegated:=recipient<>b.member_id;',
   $p$delegated:=recipient<>b.member_id and original.correction_context->>'companionRewardParticipantId' is null;$p$);
  EXECUTE src;
 END LOOP;
END $fn$;
REVOKE ALL ON FUNCTION platform_private.install_companion_normal_primary_reward(text) FROM PUBLIC,anon,authenticated,service_role;
DO $rollout$
DECLARE s text;
BEGIN
 FOR s IN SELECT runtime_schema FROM platform_private.tenants WHERE runtime_schema IS NOT NULL LOOP
  PERFORM platform_private.install_companion_normal_primary_reward(s);
 END LOOP;
END $rollout$;
DO $root_preview$
DECLARE d text;
BEGIN
 SELECT pg_get_functiondef('public.platform_root_native_booking_completion_preview(text,text,uuid,timestamptz)'::regprocedure) INTO STRICT d;
 d:=platform_private.friend_booking_bonus_replace_once(d,$a$'group',jsonb_build_object('partySize',b.party_size,$a$,
  $a$'group',jsonb_build_object('partySize',b.party_size,'normalRewardFriend',%1$I.booking_companion_primary_preview(ARRAY[b.id])->(b.id::text),$a$);
 EXECUTE d;
END $root_preview$;
ALTER FUNCTION public.platform_provision_business(uuid) RENAME TO platform_provision_before_companion_normal_reward;
REVOKE ALL ON FUNCTION public.platform_provision_before_companion_normal_reward(uuid) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.platform_provision_business(p_tenant_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE s text;
BEGIN
 PERFORM public.platform_provision_before_companion_normal_reward(p_tenant_id);
 SELECT runtime_schema INTO STRICT s FROM platform_private.tenants WHERE id=p_tenant_id;
 PERFORM platform_private.install_companion_normal_primary_reward(s);
END $fn$;
REVOKE ALL ON FUNCTION public.platform_provision_business(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_provision_business(uuid) TO service_role;
NOTIFY pgrst,'reload schema';

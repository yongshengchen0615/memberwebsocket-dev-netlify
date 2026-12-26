-- Test-only experiment. Run exclusively inside the random database created
-- by the PG17 test harness. No schema provisioning or historical backfill.
DO $trial$
DECLARE
 s text; src text; hook text; anchor text;
BEGIN
 IF current_database() !~ '^ci_booking_[0-9a-f]{32}$' THEN
  RAISE EXCEPTION 'DISPOSABLE_TEST_DATABASE_REQUIRED';
 END IF;

 -- Positive service minutes alone must not cause referral or companion
 -- awards. Completed-booking corrections still use the original credit rows.
 FOREACH hook IN ARRAY ARRAY['post_friend_booking_time_credit','post_companion_booking_credit'] LOOP
  src:=pg_get_functiondef(format('platform_private.%I()',hook)::regprocedure);
  IF strpos(src,'ownerServiceOnly')=0 THEN
   anchor:=$a$IF TG_TABLE_NAME='booking_completion_settlements' THEN$a$;
   EXECUTE platform_private.friend_booking_bonus_replace_once(src,anchor,anchor||$guard$
    IF NEW.correction_context->>'ownerServiceOnly'='true' THEN RETURN NEW; END IF;$guard$);
  END IF;
 END LOOP;

 FOR s IN SELECT runtime_schema FROM platform_private.tenants WHERE runtime_schema IS NOT NULL LOOP
  -- The legacy fixture installs the activity trigger after its first three
  -- scenarios. Re-run this block then without modifying any settled rows.
  IF to_regprocedure(format('%I.award_booking_tier_activity_bonus()',s)) IS NOT NULL THEN
   src:=pg_get_functiondef(format('%I.award_booking_tier_activity_bonus()',s)::regprocedure);
   IF strpos(src,'ownerServiceOnly')=0 THEN
    EXECUTE platform_private.friend_booking_bonus_replace_once(src,
      'IF new.service_minutes <= 0 THEN',
      $guard$IF new.service_minutes <= 0 OR new.correction_context->>'ownerServiceOnly'='true' THEN$guard$);
   END IF;
  END IF;

  src:=pg_get_functiondef(format('%I.complete_booking_with_rewards_base(uuid,timestamptz,text,text)',s)::regprocedure);
  IF strpos(src,'v_owner_service_only')>0 THEN CONTINUE; END IF;
  anchor:='v_service_minutes integer := 0;';
  src:=platform_private.friend_booking_bonus_replace_once(src,anchor,anchor||' v_owner_service_only boolean := false;');

  -- Only ordinary member bookings, after the existing settings/recipient
  -- locks. Keep linked recipients, delegation and snapshot review separate.
  anchor:='if v_companion_blocked then v_primary_technician_id:=null; end if;';
  src:=platform_private.friend_booking_bonus_replace_once(src,anchor,anchor||format($scope$
    v_owner_service_only := v_booking.request_id LIKE 'BOOK-%%'
      AND v_actor_member_id=v_recipient_member_id
      AND v_booking.service_recipient_member_id IS NULL
      AND NOT %I.booking_benefit_in_scope(p_booking_id);
    IF v_owner_service_only THEN v_primary_technician_id:=NULL; END IF;$scope$,s));

  -- Change only the service-minute query. The points queries keep their
  -- technician predicate and cannot match a NULL technician.
  anchor:=$old$and bp.technician_id = v_primary_technician_id
      and bpi.service_id$old$;
  src:=platform_private.friend_booking_bonus_replace_once(src,anchor,
    $new$and CASE WHEN v_owner_service_only THEN bp.position=1
               ELSE bp.technician_id = v_primary_technician_id END
      and bpi.service_id$new$);
  src:=platform_private.friend_booking_bonus_replace_once(src,
    $old$'預約完成自動加入服務時間（僅主要技師項目）'$old$,
    $new$CASE WHEN v_owner_service_only THEN '預約完成自動加入本人服務時間'
       ELSE '預約完成自動加入服務時間（僅主要技師項目）' END$new$);
  -- Freeze the service-only decision at INSERT so settlement triggers and
  -- later corrections agree even after a technician is re-designated.
  anchor:='booking_id, member_id, service_minutes, reward_details, completed_by, created_at';
  src:=platform_private.friend_booking_bonus_replace_once(src,anchor,anchor||', correction_context');
  anchor:=$old$v_reward_details,
    p_actor,
    v_now$old$;
  src:=platform_private.friend_booking_bonus_replace_once(src,anchor,anchor||$new$,
    CASE WHEN v_owner_service_only THEN '{"ownerServiceOnly":true,"rules":[]}'::jsonb END$new$);
  EXECUTE src;

  src:=pg_get_functiondef(format('%I.complete_booking_with_rewards_request(uuid,timestamptz,text,text)',s)::regprocedure);
  anchor:=format('%I.booking_reward_context((result->>''primaryTechnicianId'')::uuid)',s);
  src:=platform_private.friend_booking_bonus_replace_once(src,anchor,
    $new$CASE WHEN correction_context->>'ownerServiceOnly'='true' THEN correction_context ELSE $new$||anchor||' END');
  EXECUTE src;

  src:=pg_get_functiondef(format('%I.calculate_corrected_booking_settlement(uuid,jsonb)',s)::regprocedure);
  anchor:=$old$bp.technician_id=(p_context->>'primaryTechnicianId')::uuid$old$;
  EXECUTE platform_private.friend_booking_bonus_replace_once(src,anchor,
    $new$(CASE WHEN p_context->>'ownerServiceOnly'='true' THEN bp.position=1 ELSE $new$||anchor||' END)');
 END LOOP;
END;
$trial$;

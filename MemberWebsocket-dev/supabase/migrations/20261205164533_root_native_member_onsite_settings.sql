-- Keep the root booking settings on the existing verified merchant workbench.
-- The prior writer owns version validation; an optional change joins that
-- same transaction and publishes the existing member/admin refresh.
do $onsite_settings$
declare d text;
begin
 d:=pg_get_functiondef('public.platform_root_native_booking_settings(text,text,text,jsonb)'::regprocedure);
 d:=platform_private.booking_roster_replace_once(d,
  $old$OR jsonb_typeof(p_input->'maxPartySize') IS DISTINCT FROM 'number' THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;$old$,
  $new$OR jsonb_typeof(p_input->'maxPartySize') IS DISTINCT FROM 'number'
      OR (p_input ? 'allowMemberOnsiteFemale' AND jsonb_typeof(p_input->'allowMemberOnsiteFemale') IS DISTINCT FROM 'boolean')
   THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;$new$);
 d:=platform_private.booking_roster_replace_once(d,
  $old$IF NOT result ? 'updatedAt' THEN RAISE EXCEPTION 'BOOKING_SETTINGS_MISSING'; END IF;$old$,
  $new$IF NOT result ? 'updatedAt' THEN RAISE EXCEPTION 'BOOKING_SETTINGS_MISSING'; END IF;
   IF p_input ? 'allowMemberOnsiteFemale' THEN
    EXECUTE format('UPDATE %I.booking_settings SET allow_member_onsite_female=$1
      WHERE id=1 AND updated_at=$2 AND allow_member_onsite_female IS DISTINCT FROM $1
      RETURNING jsonb_build_object(''updatedAt'',updated_at)',p)
      INTO settings USING (p_input->>'allowMemberOnsiteFemale')::boolean,(result->>'updatedAt')::timestamptz;
    IF settings IS NOT NULL THEN
     result:=settings;
     INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
      VALUES(actor,t.id,'ROOT_NATIVE_BOOKING_ONSITE_SETTING_UPDATED',
       jsonb_build_object('allowMemberOnsiteFemale',p_input->'allowMemberOnsiteFemale'));
    END IF;
   END IF;
   EXECUTE format('SELECT jsonb_build_object(''allowMemberOnsiteFemale'',allow_member_onsite_female)
     FROM %I.booking_settings WHERE id=1',p) INTO settings;
   IF settings IS NULL THEN RAISE EXCEPTION 'BOOKING_SETTINGS_MISSING'; END IF;$new$);
 d:=platform_private.booking_roster_replace_once(d,
  $old$'primaryTechnicianId',coalesce(p_input->>'primaryTechnicianId',''),'requirePrimaryTechnician',p_input->'requirePrimaryTechnician'));$old$,
  $new$'primaryTechnicianId',coalesce(p_input->>'primaryTechnicianId',''),'requirePrimaryTechnician',p_input->'requirePrimaryTechnician')||settings);$new$);
 d:=platform_private.booking_roster_replace_once(d,
  $old$'primaryTechnicianId',coalesce(primary_technician_id::text,''),'updatedAt',updated_at)$old$,
  $new$'primaryTechnicianId',coalesce(primary_technician_id::text,''),'updatedAt',updated_at,
    'allowMemberOnsiteFemale',allow_member_onsite_female)$new$);
 execute d;
end $onsite_settings$;
notify pgrst,'reload schema';

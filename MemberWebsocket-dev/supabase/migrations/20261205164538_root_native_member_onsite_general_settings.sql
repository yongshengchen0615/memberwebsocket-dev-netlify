-- Save the two independent opt-ins in the same existing versioned root
-- workbench transaction, including the unopened-feature configuration path.
do $onsite_settings$
declare d text;
begin
 d:=pg_get_functiondef('public.platform_root_native_booking_settings(text,text,text,jsonb)'::regprocedure);
 d:=platform_private.booking_roster_replace_once(d,
  $old$OR (p_input ? 'allowMemberOnsiteFemale' AND jsonb_typeof(p_input->'allowMemberOnsiteFemale') IS DISTINCT FROM 'boolean')$old$,
  $new$OR (p_input ? 'allowMemberOnsiteFemale' AND jsonb_typeof(p_input->'allowMemberOnsiteFemale') IS DISTINCT FROM 'boolean')
      OR (p_input ? 'allowMemberOnsiteGeneral' AND jsonb_typeof(p_input->'allowMemberOnsiteGeneral') IS DISTINCT FROM 'boolean')$new$);
 d:=platform_private.booking_roster_replace_once(d,
  $old$IF p_input ? 'allowMemberOnsiteFemale' THEN
    EXECUTE format('UPDATE %I.booking_settings SET allow_member_onsite_female=$1
      WHERE id=1 AND updated_at=$2 AND allow_member_onsite_female IS DISTINCT FROM $1
      RETURNING jsonb_build_object(''updatedAt'',updated_at)',p)
      INTO settings USING (p_input->>'allowMemberOnsiteFemale')::boolean,(result->>'updatedAt')::timestamptz;$old$,
  $new$IF p_input ? 'allowMemberOnsiteFemale' OR p_input ? 'allowMemberOnsiteGeneral' THEN
    EXECUTE format('UPDATE %I.booking_settings
      SET allow_member_onsite_female=coalesce($1,allow_member_onsite_female),
          allow_member_onsite_general=coalesce($2,allow_member_onsite_general)
      WHERE id=1 AND updated_at=$3
        AND (($1 IS NOT NULL AND allow_member_onsite_female IS DISTINCT FROM $1)
          OR ($2 IS NOT NULL AND allow_member_onsite_general IS DISTINCT FROM $2))
      RETURNING jsonb_build_object(''updatedAt'',updated_at)',p)
      INTO settings USING (p_input->>'allowMemberOnsiteFemale')::boolean,
        (p_input->>'allowMemberOnsiteGeneral')::boolean,(result->>'updatedAt')::timestamptz;$new$);
 d:=platform_private.booking_roster_replace_once(d,
  $old$jsonb_build_object('allowMemberOnsiteFemale',p_input->'allowMemberOnsiteFemale')$old$,
  $new$jsonb_strip_nulls(jsonb_build_object('allowMemberOnsiteFemale',p_input->'allowMemberOnsiteFemale',
         'allowMemberOnsiteGeneral',p_input->'allowMemberOnsiteGeneral'))$new$);
 d:=platform_private.booking_roster_replace_once(d,
  $old$jsonb_build_object(''allowMemberOnsiteFemale'',allow_member_onsite_female)$old$,
  $new$jsonb_build_object(''allowMemberOnsiteFemale'',allow_member_onsite_female,
       ''allowMemberOnsiteGeneral'',allow_member_onsite_general)$new$);
 d:=platform_private.booking_roster_replace_once(d,
  $old$'allowMemberOnsiteFemale',allow_member_onsite_female)$old$,
  $new$'allowMemberOnsiteFemale',allow_member_onsite_female,
    'allowMemberOnsiteGeneral',allow_member_onsite_general)$new$);
 execute d;
end $onsite_settings$;
notify pgrst,'reload schema';

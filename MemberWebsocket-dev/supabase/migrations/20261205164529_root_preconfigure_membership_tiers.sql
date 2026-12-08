-- Preparing the member-card tiers cannot change the live privileges that
-- booking, points or event modules may already be using.
CREATE TABLE platform_private.root_membership_tier_drafts(
 tenant_id uuid PRIMARY KEY REFERENCES platform_private.tenants(id) ON DELETE CASCADE,
 actor text NOT NULL,
 issued_at timestamptz NOT NULL,
 version timestamptz NOT NULL,
 settings jsonb NOT NULL
);
ALTER TABLE platform_private.root_membership_tier_drafts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE platform_private.root_membership_tier_drafts FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION platform_private.root_closed_member_tiers(t platform_private.tenants,a jsonb,p_input jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SET search_path='' AS $tier$
DECLARE d platform_private.root_membership_tier_drafts; current_rows jsonb; visible_rows jsonb;
 saved jsonb:='[]'; item jsonb; active jsonb; input_rows jsonb; key text; expected timestamptz; v timestamptz;
 i int; threshold int; previous int:=-1; lim int; field text; conflict boolean;
BEGIN
 IF t.features->'membership'='true'::jsonb THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
 IF t.entitlements->'membershipTierEnabled'='false'::jsonb THEN
  IF p_input IS NOT NULL THEN RAISE EXCEPTION 'MEMBERSHIP_TIER_DISABLED'; END IF;
  RETURN '{}'::jsonb;
 END IF;
 IF p_input IS NOT NULL THEN
  IF p_input->'draftOnly' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;
  IF (a->>'sessionExpiresAt')::timestamptz<=clock_timestamp() THEN RAISE EXCEPTION 'WORKBENCH_SESSION_INVALID'; END IF;
  EXECUTE format('LOCK TABLE %I.membership_tier_settings IN SHARE ROW EXCLUSIVE MODE',t.runtime_schema);
 END IF;
 SELECT * INTO d FROM platform_private.root_membership_tier_drafts WHERE tenant_id=t.id;
 EXECUTE format($read$
  SELECT jsonb_agg(jsonb_build_object('tierKey',tier_key,'label',tier_label,'styleKey',style_key,'updatedAt',updated_at,
   'requiredServiceMinutes',required_service_minutes,'usableTicketsPerBooking',usable_tickets_per_booking,
   'minOnlineBookingDays',min_online_booking_days,'maxOnlineBookingDays',max_online_booking_days,
   'activityBonusPercent',activity_bonus_percent,'activityBonusPoints',activity_bonus_points,
   'showMonthlyPrivileges',show_monthly_privileges) ORDER BY array_position(ARRAY['general','silver','gold','platinum'],tier_key))
   FROM %I.membership_tier_settings WHERE tier_key IN ('general','silver','gold','platinum')
 $read$,t.runtime_schema) INTO current_rows;
 IF jsonb_array_length(coalesce(current_rows,'[]'))<>4 THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
 conflict:=d.version IS NOT NULL AND EXISTS(
  SELECT 1 FROM jsonb_array_elements(current_rows) WITH ORDINALITY r(row,n)
  WHERE (row->>'updatedAt')::timestamptz IS DISTINCT FROM (d.settings->((n-1)::int)->>'expectedUpdatedAt')::timestamptz);
 visible_rows:=current_rows;
 IF d.version IS NOT NULL AND NOT conflict THEN
  visible_rows:='[]';
  FOR i IN 0..3 LOOP
   visible_rows:=visible_rows||jsonb_build_array((current_rows->i)||((d.settings->i)-'expectedUpdatedAt'::text)||jsonb_build_object('updatedAt',d.version));
  END LOOP;
 END IF;
 IF p_input IS NOT NULL THEN
  input_rows:=p_input->'tierSettings';
  IF jsonb_typeof(input_rows) IS DISTINCT FROM 'array' OR jsonb_array_length(input_rows)<>4
   THEN RAISE EXCEPTION 'INVALID_TIER_SETTINGS'; END IF;
  FOR i IN 0..3 LOOP
   item:=input_rows->i;
   active:=current_rows->i;
   key:=active->>'tierKey';
   IF jsonb_typeof(item) IS DISTINCT FROM 'object'
    OR item-ARRAY['tierKey','styleKey','requiredServiceMinutes','expectedUpdatedAt','usableTicketsPerBooking',
      'minOnlineBookingDays','maxOnlineBookingDays','activityBonusPercent','activityBonusPoints','showMonthlyPrivileges']<>'{}'::jsonb
    OR item->>'tierKey' IS DISTINCT FROM key OR coalesce(item->>'styleKey','') NOT IN
      ('forest','midnight','ocean','sunset','lavender','rose','gold','platinum','mint','cherry')
    OR jsonb_typeof(item->'requiredServiceMinutes') IS DISTINCT FROM 'number'
    OR item->>'requiredServiceMinutes'!~'^(0|[1-9][0-9]{0,7})$'
    OR jsonb_typeof(item->'expectedUpdatedAt') IS DISTINCT FROM 'string'
    OR (item ? 'showMonthlyPrivileges' AND jsonb_typeof(item->'showMonthlyPrivileges') IS DISTINCT FROM 'boolean')
   THEN RAISE EXCEPTION 'INVALID_TIER_SETTINGS'; END IF;
   BEGIN expected:=(item->>'expectedUpdatedAt')::timestamptz;
   EXCEPTION WHEN invalid_datetime_format OR datetime_field_overflow THEN RAISE EXCEPTION 'INVALID_TIER_SETTINGS'; END;
   IF expected IS DISTINCT FROM (visible_rows->i->>'updatedAt')::timestamptz THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
   threshold:=(item->>'requiredServiceMinutes')::int;
   IF (i=0 AND threshold<>0) OR threshold<=previous OR threshold>10000000 THEN RAISE EXCEPTION 'INVALID_TIER_SETTINGS'; END IF;
   previous:=threshold;
   FOREACH field IN ARRAY ARRAY['usableTicketsPerBooking','minOnlineBookingDays','maxOnlineBookingDays','activityBonusPercent','activityBonusPoints'] LOOP
    IF item->>field IS NULL THEN CONTINUE; END IF;
    lim:=CASE field WHEN 'minOnlineBookingDays' THEN 365 WHEN 'maxOnlineBookingDays' THEN 365 WHEN 'activityBonusPercent' THEN 100 ELSE 50 END;
    IF jsonb_typeof(item->field) IS DISTINCT FROM 'number' OR item->>field!~'^(0|[1-9][0-9]{0,2})$'
     THEN RAISE EXCEPTION 'INVALID_TIER_PRIVILEGES'; END IF;
    IF (item->>field)::int>lim THEN RAISE EXCEPTION 'INVALID_TIER_PRIVILEGES'; END IF;
   END LOOP;
   saved:=saved||jsonb_build_array(
    jsonb_build_object('usableTicketsPerBooking',NULL,'maxOnlineBookingDays',NULL,'activityBonusPercent',0,
      'activityBonusPoints',0,'minOnlineBookingDays',active->'minOnlineBookingDays','showMonthlyPrivileges',active->'showMonthlyPrivileges')
    ||item||jsonb_build_object('expectedUpdatedAt',active->'updatedAt',
      'activityBonusPercent',coalesce((item->>'activityBonusPercent')::int,0),
      'activityBonusPoints',coalesce((item->>'activityBonusPoints')::int,0),
      'usableTicketsPerBooking',nullif((item->>'usableTicketsPerBooking')::int,0),
      'maxOnlineBookingDays',nullif((item->>'maxOnlineBookingDays')::int,0)));
  END LOOP;
  v:=greatest(clock_timestamp(),d.version+interval '1 microsecond',
    (SELECT max((row->>'updatedAt')::timestamptz)+interval '1 microsecond' FROM jsonb_array_elements(current_rows) row));
  INSERT INTO platform_private.root_membership_tier_drafts(tenant_id,actor,issued_at,version,settings)
   VALUES(t.id,a->>'actor',(a->>'issuedAt')::timestamptz,v,saved)
   ON CONFLICT(tenant_id) DO UPDATE SET actor=excluded.actor,issued_at=excluded.issued_at,version=excluded.version,settings=excluded.settings;
  INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
   VALUES(a->>'actor',t.id,'ROOT_MEMBERSHIP_TIERS_STAGED',jsonb_build_object('count',4,'rebased',conflict));
  RETURN platform_private.root_closed_member_tiers(t,a);
 END IF;
 RETURN jsonb_build_object('tierSettings',visible_rows,'tierSettingsPending',true,'tierSettingsConflict',conflict);
END $tier$;
REVOKE ALL ON FUNCTION platform_private.root_closed_member_tiers(platform_private.tenants,jsonb,jsonb) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION platform_private.apply_root_membership_tier_draft() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $apply$
DECLARE d platform_private.root_membership_tier_drafts;
BEGIN
 SELECT * INTO d FROM platform_private.root_membership_tier_drafts WHERE tenant_id=NEW.id;
 IF NOT FOUND THEN RETURN NEW; END IF;
 IF NEW.entitlements->'membershipTierEnabled' IS DISTINCT FROM 'false'::jsonb THEN
  PERFORM public.platform_root_merchant_membership_tiers(d.actor,NEW.slug,d.issued_at,d.settings);
 ELSE
  INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
   VALUES(coalesce(NEW.updated_by,'system'),NEW.id,'ROOT_MEMBERSHIP_TIERS_NOT_APPLIED',jsonb_build_object('reason','tiers_disabled'));
 END IF;
 DELETE FROM platform_private.root_membership_tier_drafts WHERE tenant_id=NEW.id;
 RETURN NEW;
END $apply$;
REVOKE ALL ON FUNCTION platform_private.apply_root_membership_tier_draft() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER apply_root_membership_tier_draft_on_activation AFTER UPDATE OF features ON platform_private.tenants FOR EACH ROW
 WHEN (OLD.features->'membership' IS DISTINCT FROM NEW.features->'membership' AND NEW.features->'membership'='true'::jsonb)
 EXECUTE FUNCTION platform_private.apply_root_membership_tier_draft();

DO $patch$
DECLARE src text; anchor text;
BEGIN
 src:=pg_get_functiondef('public.platform_root_native_admin_settings(text,text,text,jsonb)'::regprocedure);
 anchor:=$a$ IF p_action='admin.member-tiers.save' AND t.features->'membership' IS DISTINCT FROM 'true'::jsonb
 THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;$a$;
 IF length(src)-length(replace(src,anchor,''))<>length(anchor) THEN RAISE EXCEPTION 'ROOT_TIER_DRAFT_CONTRACT_CHANGED'; END IF;
 src:=replace(src,anchor,'');
 anchor:=$a$ IF p_action='admin.member-tiers.save' THEN
  IF jsonb_typeof$a$;
 IF length(src)-length(replace(src,anchor,''))<>length(anchor) THEN RAISE EXCEPTION 'ROOT_TIER_DRAFT_CONTRACT_CHANGED'; END IF;
 src:=replace(src,anchor,$new$ IF p_action='admin.member-tiers.save' THEN
  SELECT * INTO STRICT t FROM platform_private.tenants WHERE id=t.id;
  IF t.features->'membership' IS DISTINCT FROM 'true'::jsonb THEN
   RETURN platform_private.root_closed_member_tiers(t,a,p_input);
  END IF;
  IF p_input->'draftOnly'='true'::jsonb THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
  IF jsonb_typeof$new$);
 anchor:=$a$'eventTickets','[]'::jsonb,'calendarItems','[]'::jsonb,'bookingServices','[]'::jsonb,'messagePresets','[]'::jsonb);$a$;
 IF length(src)-length(replace(src,anchor,''))<>length(anchor) THEN RAISE EXCEPTION 'ROOT_TIER_DRAFT_CONTRACT_CHANGED'; END IF;
 EXECUTE replace(src,anchor,$new$'eventTickets','[]'::jsonb,'calendarItems','[]'::jsonb,'bookingServices','[]'::jsonb,'messagePresets','[]'::jsonb)
   || CASE WHEN t.features->'membership' IS DISTINCT FROM 'true'::jsonb THEN platform_private.root_closed_member_tiers(t,a)
      ELSE '{}'::jsonb END;$new$);
END $patch$;
NOTIFY pgrst,'reload schema';

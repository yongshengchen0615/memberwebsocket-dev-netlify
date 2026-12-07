-- A booking settings projection, not an appointment queue. Restrict leaf RPCs
-- to the original forms, tie each to the verified root and exact merchant,
-- and keep the booking validation, version and lock rules.
CREATE FUNCTION public.platform_root_native_booking_settings(
 p_slug text,p_session_hash text,p_action text,p_input jsonb DEFAULT '{}'::jsonb
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE a jsonb; t platform_private.tenants; p text; actor text; issued timestamptz;
 b jsonb; settings jsonb; result jsonb; types jsonb; services jsonb; cards jsonb;
 technicians jsonb; guard boolean; write_action boolean; snapshot_allowed boolean;
 sql_snapshot_required boolean; sql_snapshot_locations jsonb; work_start time; work_end time; expected timestamptz;
 store_mins integer; catalog_source text; request_key uuid; prior platform_private.requests;
 interval_mins int; min_days int; max_days int; cap int; phone text; location jsonb;
 store_id constant uuid:='00000000-0000-4000-8000-000000000010';
BEGIN
 IF p_action IS NULL OR p_action NOT IN ('admin.booking.manage.bootstrap','admin.booking.settings.save',
   'admin.booking.messages.save','admin.booking.resources.bootstrap','admin.booking.resources.settings.save',
   'admin.booking.risk.get','admin.booking.risk.save','admin.booking.technician-leave.calendar',
   'admin.booking.legacy-closures.list','admin.booking.legacy-closures.archive')
   OR jsonb_typeof(p_input) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 a:=public.platform_root_merchant_workbench_session(p_slug,'admin',p_session_hash);
 SELECT * INTO STRICT t FROM platform_private.tenants tenant WHERE tenant.id=(a->>'tenantId')::uuid;
 p:=t.runtime_schema;
 write_action:=p_action IN ('admin.booking.settings.save','admin.booking.messages.save',
     'admin.booking.resources.settings.save','admin.booking.risk.save','admin.booking.legacy-closures.archive');
 IF write_action THEN
  PERFORM platform_private.booking_price_authority_lock();
  a:=platform_private.lock_root_native_workbench_session_target(p_slug,'admin',p_session_hash,t.id,p);
  SELECT * INTO STRICT t FROM platform_private.tenants tenant WHERE tenant.id=t.id;
 END IF;
 actor:=a->>'actor'; issued:=(a->>'issuedAt')::timestamptz;
 IF t.features->'booking' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;
 IF p_action='admin.booking.technician-leave.calendar' THEN
  -- Reuse the booking calendar's feature/merchant filtering and minimal
  -- display projection. No leave reasons or employee account IDs.
  IF p_input->'primaryOnly'='true'::jsonb THEN
   RETURN jsonb_build_object('scope','primary','technicianLeaves',
    public.platform_admin_booking_primary_technician_leave_calendar(t.id,
      (p_input->>'startDate')::date,(p_input->>'endDate')::date));
  END IF;
  RETURN jsonb_build_object('technicianLeaves',
    public.platform_admin_booking_technician_leave_calendar(t.id,
      (p_input->>'startDate')::date,(p_input->>'endDate')::date));
 END IF;
 -- Only retire a still-effective legacy block. This does not restore a
 -- holiday editor or let the booking grant edit member-activity events.
 IF p_action='admin.booking.legacy-closures.list' THEN
  EXECUTE format($sql$
   SELECT coalesce(jsonb_agg(jsonb_build_object('calendarItemId',calendar_item_id,'title',title,
     'startsOn',starts_on,'endsOn',ends_on,'updatedAt',updated_at) ORDER BY starts_on,calendar_item_id),'[]')
    FROM %I.calendar_items WHERE item_type='holiday' AND status='active'
     AND coalesce(ends_on,starts_on)>=timezone('Asia/Taipei',clock_timestamp())::date
  $sql$,p) INTO result;
  RETURN jsonb_build_object('closures',result);
 ELSIF p_action='admin.booking.legacy-closures.archive' THEN
  expected:=(p_input->>'expectedUpdatedAt')::timestamptz;
  IF expected IS NULL OR NOT isfinite(expected)
    OR length(coalesce(p_input->>'calendarItemId','')) NOT BETWEEN 1 AND 120
  THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
  EXECUTE format($sql$
   UPDATE %I.calendar_items SET status='archived',updated_by=$1,updated_at=clock_timestamp()
    WHERE calendar_item_id=$2 AND updated_at=$3 AND item_type='holiday' AND status='active'
     AND coalesce(ends_on,starts_on)>=timezone('Asia/Taipei',clock_timestamp())::date
    RETURNING jsonb_build_object('calendarItemId',calendar_item_id,'status',status)
  $sql$,p) INTO result USING actor,p_input->>'calendarItemId',expected;
  IF result IS NULL THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
  INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
    VALUES(actor,t.id,'ROOT_NATIVE_BOOKING_LEGACY_CLOSURE_ARCHIVED',result);
  RETURN jsonb_build_object('closure',result);
 END IF;
 snapshot_allowed:=t.features->'points' IS NOT DISTINCT FROM 'true'::jsonb
    OR t.features->'events' IS NOT DISTINCT FROM 'true'::jsonb OR t.features->'calendar' IS NOT DISTINCT FROM 'true'::jsonb;
 IF p_action IN ('admin.booking.risk.get','admin.booking.risk.save') THEN
  IF p_action='admin.booking.risk.save' THEN
   PERFORM public.platform_root_merchant_booking_no_show_policy(actor,p_slug,issued,
     (p_input->>'version')::int,p_input->'policy');
  END IF;
  -- The native panel expects snake-case values and version. No member's event,
  -- restriction or contact details are needed to edit a merchant policy.
  EXECUTE format($sql$
   SELECT jsonb_build_object('policy',jsonb_build_object('enabled',enabled,'threshold_count',threshold_count,
    'lookback_days',lookback_days,'duration_count',duration_count,'duration_unit',duration_unit,
    'grace_minutes',grace_minutes,'contact_text',contact_text,'recording_since',recording_since,
    'version',version,'updated_at',updated_at),'settingsOnly',true)
   FROM %I.booking_no_show_policy WHERE id
  $sql$,p) INTO result;
  IF result IS NULL THEN RAISE EXCEPTION 'BOOKING_SETTINGS_MISSING'; END IF;
  RETURN result;
 END IF;

 IF write_action THEN
  expected:=(p_input->>'expectedUpdatedAt')::timestamptz;
  IF expected IS NULL OR NOT isfinite(expected) THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
  IF p_action='admin.booking.messages.save' THEN
   request_key:=(p_input->>'requestId')::uuid;
   SELECT * INTO prior FROM platform_private.requests WHERE request_id=request_key;
   result:=public.platform_root_merchant_settings_booking_messages(actor,p_slug,issued,expected,request_key,
      p_input->>'payloadHash',p_input->'messages');
   IF prior.request_id IS NULL THEN
    EXECUTE format('INSERT INTO %I.realtime_events(scope,event_type) VALUES (''member'',$1),(''admin'',$1)',p) USING p_action;
   END IF;
   RETURN jsonb_build_object('messages',p_input->'messages','updatedAt',result->'updatedAt');
  ELSIF p_action='admin.booking.resources.settings.save' THEN
   IF jsonb_typeof(p_input->'requirePrimaryTechnician') IS DISTINCT FROM 'boolean'
      OR jsonb_typeof(p_input->'maxPartySize') IS DISTINCT FROM 'number' THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
   result:=public.platform_root_merchant_booking_resources(actor,p_slug,issued,expected,
    (p_input->>'maxPartySize')::int,nullif(p_input->>'primaryTechnicianId','')::uuid,
    (p_input->>'requirePrimaryTechnician')::boolean);
   IF NOT result ? 'updatedAt' THEN RAISE EXCEPTION 'BOOKING_SETTINGS_MISSING'; END IF;
   EXECUTE format('INSERT INTO %I.realtime_events(scope,event_type) VALUES (''member'',$1),(''admin'',$1)',p) USING p_action;
   RETURN jsonb_build_object('settings',jsonb_build_object('updatedAt',result->'updatedAt','maxPartySize',p_input->'maxPartySize',
    'primaryTechnicianId',coalesce(p_input->>'primaryTechnicianId',''),'requirePrimaryTechnician',p_input->'requirePrimaryTechnician'));
  END IF;

  EXECUTE format('SELECT to_jsonb(b) FROM %I.booking_settings b WHERE id=1 FOR UPDATE',p) INTO b;
  IF b IS NULL THEN RAISE EXCEPTION 'BOOKING_SETTINGS_MISSING'; END IF;
  IF (b->>'updated_at')::timestamptz IS DISTINCT FROM expected THEN RAISE EXCEPTION 'BOOKING_SETTINGS_CONFLICT'; END IF;
  guard:=b->'technician_hours_enabled'='true'::jsonb;
  IF guard THEN
   work_start:=(b->>'work_start_time')::time; work_end:=(b->>'work_end_time')::time;
  ELSE
   IF coalesce(p_input->>'workStartTime','')!~'^([01][0-9]|2[0-3]):[0-5][05]$'
    OR coalesce(p_input->>'workEndTime','')!~'^([01][0-9]|2[0-3]):[0-5][05]$'
   THEN RAISE EXCEPTION 'INVALID_WORK_HOURS'; END IF;
   work_start:=(p_input->>'workStartTime')::time; work_end:=(p_input->>'workEndTime')::time;
  END IF;
  IF snapshot_allowed THEN
   sql_snapshot_required:=(p_input->>'snapshotLocationRequired')::boolean;
   sql_snapshot_locations:=p_input->'snapshotLocations';
  ELSE
   -- Disabled modules are not licensed to change location values.
   sql_snapshot_required:=(b->>'snapshot_location_required')::boolean;
   sql_snapshot_locations:=coalesce(b->'snapshot_locations','[]');
  END IF;
  -- The leaf used by the merchant API eventually requires a tenant-admin row.
  -- Keep the same field validation and atomic settings/store-service write
  -- here without inventing a merchant administrator for a platform actor.
  interval_mins:=(p_input->>'slotIntervalMinutes')::int; min_days:=(p_input->>'minAdvanceDays')::int;
  max_days:=(p_input->>'maxAdvanceDays')::int; cap:=(p_input->>'pendingBookingLimit')::int;
  store_mins:=(p_input->>'storeServiceMinutes')::int; phone:=p_input->>'phoneBookingNumber';
  IF (NOT guard AND work_start=work_end) OR interval_mins IS NULL OR interval_mins NOT BETWEEN 5 AND 120
   OR interval_mins%5<>0 OR min_days IS NULL OR min_days NOT BETWEEN 0 AND 365
   OR max_days IS NULL OR max_days NOT BETWEEN 0 AND 365 OR (max_days>0 AND max_days<min_days)
   OR cap IS NULL OR cap NOT BETWEEN 0 AND 100 OR store_mins IS NULL OR store_mins NOT BETWEEN 1 AND 720
   OR phone IS NULL OR (phone<>'' AND (phone!~'^[+]?[0-9][0-9 ()-]{4,24}$'
       OR length(regexp_replace(phone,'[^0-9]','','g')) NOT BETWEEN 6 AND 15))
  THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
  IF snapshot_allowed THEN
   IF jsonb_typeof(p_input->'snapshotLocationRequired') IS DISTINCT FROM 'boolean'
    OR jsonb_typeof(sql_snapshot_locations) IS DISTINCT FROM 'array'
    OR jsonb_array_length(sql_snapshot_locations)>20
    OR (sql_snapshot_required AND jsonb_array_length(sql_snapshot_locations)=0)
   THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
   FOR location IN SELECT value FROM jsonb_array_elements(sql_snapshot_locations) LOOP
    IF jsonb_typeof(location) IS DISTINCT FROM 'object'
      OR jsonb_typeof(location->'name') IS DISTINCT FROM 'string'
      OR length(btrim(location->>'name')) NOT BETWEEN 1 AND 100
      OR jsonb_typeof(location->'latitude') IS DISTINCT FROM 'number'
      OR (location->>'latitude')::numeric NOT BETWEEN -90 AND 90
      OR jsonb_typeof(location->'longitude') IS DISTINCT FROM 'number'
      OR (location->>'longitude')::numeric NOT BETWEEN -180 AND 180
      OR jsonb_typeof(location->'radiusMeters') IS DISTINCT FROM 'number'
      OR location->>'radiusMeters'!~'^[0-9]{2,4}$' OR (location->>'radiusMeters')::int NOT BETWEEN 50 AND 2000
    THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
   END LOOP;
  END IF;
  EXECUTE format('UPDATE %I.booking_services SET duration_minutes=$1,updated_at=clock_timestamp()
      WHERE id=$2 AND deleted_at IS NULL RETURNING id IS NOT NULL',p) INTO guard USING store_mins,store_id;
  IF guard IS DISTINCT FROM true THEN RAISE EXCEPTION 'BOOKING_SETTINGS_MISSING'; END IF;
  EXECUTE format($write$
   UPDATE %I.booking_settings b SET work_start_time=$1,work_end_time=$2,slot_interval_minutes=$3,
    min_advance_days=$4,max_advance_days=$5,phone_booking_number=$6,pending_booking_limit=$7,
    snapshot_location_required=$8,snapshot_locations=$9,ticket_booking_required=coalesce($10,b.ticket_booking_required),
    updated_by=$11,updated_at=clock_timestamp()
   WHERE id=1 AND updated_at=$12 RETURNING jsonb_build_object('updated_at',updated_at,'pending_booking_limit',pending_booking_limit)
  $write$,p) INTO result USING work_start,work_end,interval_mins,min_days,max_days,phone,cap,
    sql_snapshot_required,sql_snapshot_locations,
    CASE WHEN snapshot_allowed THEN (p_input->>'ticketBookingRequired')::boolean ELSE NULL END,actor,expected;
  IF result IS NULL THEN RAISE EXCEPTION 'BOOKING_SETTINGS_CONFLICT'; END IF;
  INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
    VALUES(actor,t.id,'ROOT_NATIVE_BOOKING_COMMON_UPDATED',jsonb_build_object(
      'version',result->'updated_at','pendingBookingLimit',result->'pending_booking_limit'));
  EXECUTE format('INSERT INTO %I.realtime_events(scope,event_type) VALUES (''member'',$1),(''admin'',$1)',p) USING p_action;
 END IF;

 IF p_action='admin.booking.resources.bootstrap' THEN
  EXECUTE format($sql$
   SELECT jsonb_build_object('maxPartySize',max_party_size,'requirePrimaryTechnician',require_primary_technician,
    'primaryTechnicianId',coalesce(primary_technician_id::text,''),'updatedAt',updated_at)
    FROM %I.booking_settings WHERE id=1
  $sql$,p) INTO settings;
  EXECUTE format($sql$
   SELECT coalesce(jsonb_agg(jsonb_build_object('technicianId',id,'name',name,'isActive',is_active,
    'sortOrder',sort_order,'gender',gender,'allowedServiceIds',allowed_service_ids,'updatedAt',updated_at)
    ORDER BY sort_order,created_at,id),'[]') FROM %I.booking_technicians WHERE removed_at IS NULL
  $sql$,p) INTO technicians;
  EXECUTE format($sql$
   SELECT coalesce(jsonb_agg(jsonb_build_object('serviceId',id,'title',title,'serviceType',coalesce(service_type,''))
    ORDER BY created_at,id),'[]') FROM %I.booking_services WHERE deleted_at IS NULL AND is_active AND id<>$1
  $sql$,p) INTO services USING store_id;
  RETURN jsonb_build_object('settings',settings,'technicians',technicians,'services',services);
 END IF;

 EXECUTE format($sql$
   SELECT jsonb_build_object('technicianHoursEnabled',b.technician_hours_enabled,'workStartTime',left(b.work_start_time::text,5),
     'workEndTime',left(b.work_end_time::text,5),'allowEndOverrun',b.allow_end_overrun,'maxEndOverrunMinutes',b.max_end_overrun_minutes,
     'slotIntervalMinutes',b.slot_interval_minutes,'slotBufferMinutes',b.slot_buffer_minutes,'minAdvanceDays',b.min_advance_days,
     'maxAdvanceDays',b.max_advance_days,'pendingBookingLimit',b.pending_booking_limit,'phoneBookingNumber',b.phone_booking_number,
     'storeServiceMinutes',s.duration_minutes,'bookingNotice',b.booking_notice,'holidayNotice',b.holiday_notice,
     'outOfRangeNotice',b.out_of_range_notice,'onsiteEditMessage',b.onsite_edit_message,'pendingMessage',b.pending_message,
     'reminderMessage',b.reminder_message,'reminderEnabled',b.reminder_enabled,'reminderTime',left(b.reminder_time::text,5),
     'snapshotLocationRequired',CASE WHEN $2 THEN b.snapshot_location_required ELSE false END,
     'snapshotLocations',CASE WHEN $2 THEN b.snapshot_locations ELSE '[]'::jsonb END,
     'ticketBookingRequired',b.ticket_booking_required,'updatedAt',b.updated_at)
     FROM %1$I.booking_settings b JOIN %1$I.booking_services s ON s.id=$1 AND s.deleted_at IS NULL WHERE b.id=1
 $sql$,p) INTO settings USING store_id,snapshot_allowed;
 IF settings IS NULL THEN RAISE EXCEPTION 'BOOKING_SETTINGS_MISSING'; END IF;
 IF settings->'technicianHoursEnabled'='true'::jsonb THEN
  settings:=settings||jsonb_build_object('rosterHours',public.platform_booking_roster_hours_summary(t.id));
 END IF;
 IF p_action='admin.booking.settings.save' THEN RETURN jsonb_build_object('settings',settings); END IF;

 -- Reuse the production read model for effective scheduled prices. Older
 -- tenants without a priced view still get the original base values.
 catalog_source:=CASE WHEN p_input->'scheduledPrices' IS DISTINCT FROM 'true'::jsonb
   OR to_regclass(format('%I.booking_services_priced',p)) IS NULL
   THEN 'booking_services' ELSE 'booking_services_priced' END;
 EXECUTE format($sql$
   SELECT coalesce(jsonb_agg(jsonb_build_object('serviceId',s.id,'title',s.title,'serviceType',coalesce(s.service_type,''),
     'durationMinutes',s.duration_minutes,'priceAmount',s.price_amount,'priceVersion',to_jsonb(s)->'price_version',
     'nextPriceAt',to_jsonb(s)->'next_price_at','requiresCompanionService',s.requires_companion_service,
     'femaleRequiresFemaleTechnician',s.female_requires_female_technician,'isActive',s.is_active,
     'createdAt',s.created_at,'updatedAt',s.updated_at) ORDER BY s.created_at,s.id),'[]')
    FROM %I.%I s WHERE s.deleted_at IS NULL AND s.id<>$1
 $sql$,p,catalog_source) INTO services USING store_id;
 EXECUTE format($sql$
   SELECT coalesce(jsonb_agg(jsonb_build_object('id',st.id,'name',st.name,'sortOrder',st.sort_order,
      'rewardMinutesPerPoint',r.minutes_per_point,'rewardPointCardId',r.point_card_id,'rewardPointCardTitle',coalesce(c.title,''),
      'createdAt',st.created_at,'updatedAt',st.updated_at) ORDER BY st.sort_order,st.created_at,st.id),'[]')
   FROM %1$I.booking_service_types st
   LEFT JOIN %1$I.booking_service_type_rewards r ON r.service_type_id=st.id AND $1
   LEFT JOIN %1$I.point_cards c ON c.id=r.point_card_id
 $sql$,p) INTO types USING t.features->'points'='true'::jsonb;
 cards:='[]';
 IF t.features->'points'='true'::jsonb THEN
  EXECUTE format($sql$SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'cardId',card_id,'title',title,'status',status,
    'expiryMode',expiry_mode,'expiresOn',expires_on) ORDER BY sort_order,created_at,id),'[]')
   FROM %I.point_cards WHERE status='active' AND (expiry_mode='unlimited' OR expires_on >= (statement_timestamp() AT TIME ZONE 'Asia/Taipei')::date)
  $sql$,p) INTO cards;
 END IF;
 RETURN jsonb_build_object('settings',settings,'serviceTypes',types,'services',services,'pointCards',cards,'serverNow',clock_timestamp());
END $fn$;
REVOKE ALL ON FUNCTION public.platform_root_native_booking_settings(text,text,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_root_native_booking_settings(text,text,text,jsonb) TO service_role;
NOTIFY pgrst,'reload schema';

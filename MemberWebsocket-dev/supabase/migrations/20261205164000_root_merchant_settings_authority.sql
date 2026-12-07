-- Root settings writes are not merchant impersonation. Invoke this helper
-- inside the same transaction as the explicitly implemented settings action.
CREATE FUNCTION platform_private.require_root_merchant_settings_target(
 p_actor text,p_slug text,p_issued_at timestamptz
) RETURNS platform_private.tenants
LANGUAGE plpgsql VOLATILE SET search_path='' AS $fn$
DECLARE t platform_private.tenants;
BEGIN
 IF p_actor IS NULL OR p_actor !~ '^U[0-9a-f]{32}$' OR
    p_slug IS NULL OR char_length(p_slug) NOT BETWEEN 3 AND 40 OR
    p_slug !~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*$' OR
    p_issued_at IS NULL OR NOT isfinite(p_issued_at)
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 -- Lock the current root authority, not the merchant owner or a delegated
 -- operator. Revocation cannot race the settings transaction.
 PERFORM 1 FROM platform_private.super_admins AS s
 JOIN public.admins AS a ON a.id=s.admin_id
 WHERE s.line_user_id=p_actor AND s.singleton IS TRUE AND s.enabled IS TRUE
   AND a.role='admin' AND a.status='active'
 FOR SHARE OF s,a;
 IF NOT FOUND THEN RAISE EXCEPTION 'PLATFORM_ADMIN_REQUIRED'; END IF;
 SELECT * INTO t FROM platform_private.tenants WHERE slug=p_slug FOR UPDATE;
 IF NOT FOUND OR t.status IS DISTINCT FROM 'active'
   OR (t.expires_at IS NOT NULL AND t.expires_at<=statement_timestamp())
   OR (t.access_revoked_before IS NOT NULL AND p_issued_at<=t.access_revoked_before)
   OR t.runtime_schema IS DISTINCT FROM ('business_'||replace(t.id::text,'-',''))
   OR to_regnamespace(t.runtime_schema) IS NULL
 THEN RAISE EXCEPTION 'BUSINESS_FORBIDDEN'; END IF;
 RETURN t;
END $fn$;
REVOKE ALL ON FUNCTION platform_private.require_root_merchant_settings_target(text,text,timestamptz)
 FROM PUBLIC,anon,authenticated,service_role;

-- Use the established narrow root summary to verify every configuration read.
-- Only settings needed by these forms are returned, not a module's raw JSON.
CREATE FUNCTION public.platform_root_merchant_settings_get(
 p_actor text,p_slug text,p_issued_at timestamptz,p_surface text
) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE t platform_private.tenants; entry jsonb; cfg jsonb; leave_settings jsonb;
BEGIN
 entry:=public.platform_root_merchant_entry(p_actor,p_slug,p_issued_at,p_surface);
 SELECT * INTO STRICT t FROM platform_private.tenants WHERE slug=p_slug;
 IF p_surface='admin' THEN
  IF t.features->'booking'='true'::jsonb AND t.features->'technician' IS DISTINCT FROM 'false'::jsonb THEN
   SELECT jsonb_build_object('version',p.version,'policy',p.policy) INTO leave_settings
   FROM platform_private.technician_self_leave_policies p WHERE p.tenant_id=t.id;
   leave_settings:=coalesce(leave_settings,jsonb_build_object('version',0,'policy',platform_private.technician_leave_policy_default()));
  END IF;
  RETURN entry||jsonb_build_object('readOnly',false,'settingsVersion',t.version,'canEditDisplay',true,
   'title',t.site_title,'versionVisibility',t.client_version_visibility,'technicianLeave',leave_settings,
   'canEditTiers',t.features->'membership'='true'::jsonb AND t.entitlements->'membershipTierEnabled' IS DISTINCT FROM 'false'::jsonb);
 END IF;
 cfg:=coalesce(t.module_line#>'{booking,frontdesk}','{}'::jsonb);
 RETURN entry||jsonb_build_object('readOnly',false,'settingsVersion',t.version,'canEditFrontdeskDisplay',true,
  'pageTitle',cfg->>'pageTitle','conflictCadence',cfg->'conflictCadence',
  'rejectionSettings',coalesce(cfg->'rejectionSettings',platform_private.frontdesk_rejection_defaults()));
END $fn$;
REVOKE ALL ON FUNCTION public.platform_root_merchant_settings_get(text,text,timestamptz,text)
 FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_root_merchant_settings_get(text,text,timestamptz,text)
 TO service_role;

-- First root command. Return only the public heading and its current version.
-- No generic SQL, operator row, LINE credential read, or wildcard permission.
CREATE FUNCTION public.platform_root_merchant_settings_title(
 p_actor text,p_slug text,p_issued_at timestamptz,p_expected_version integer,
 p_request_id uuid,p_payload_hash text,p_title text,p_visibility jsonb default NULL
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE t platform_private.tenants; prior platform_private.requests; h text; result jsonb;
BEGIN
 IF p_expected_version IS NULL OR p_expected_version<1 OR p_request_id IS NULL OR
    p_payload_hash IS NULL OR p_payload_hash !~ '^[a-f0-9]{64}$' OR
    (p_title IS NOT NULL AND (p_title<>btrim(p_title) OR char_length(p_title) NOT BETWEEN 1 AND 60
      OR p_title~'[[:cntrl:]]' OR p_title~'^[[:space:]]*$'))
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 IF p_visibility IS NOT NULL AND
   (NOT platform_private.valid_client_version_visibility(p_visibility) OR p_visibility='{}'::jsonb)
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 PERFORM platform_private.booking_price_authority_lock();
 t:=platform_private.require_root_merchant_settings_target(p_actor,p_slug,p_issued_at);
 IF p_visibility IS NOT NULL AND EXISTS(
  SELECT 1 FROM jsonb_object_keys(p_visibility) AS k(feature)
   WHERE t.features->k.feature IS DISTINCT FROM 'true'::jsonb)
 THEN RAISE EXCEPTION 'FEATURE_DISABLED'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));
 h:=encode(sha256(convert_to(t.id::text||':'||p_payload_hash,'UTF8')),'hex');
 SELECT * INTO prior FROM platform_private.requests WHERE request_id=p_request_id;
 IF FOUND THEN
   IF prior.actor IS DISTINCT FROM p_actor OR prior.operation IS DISTINCT FROM 'root_merchant_site_title'
     OR prior.payload_hash IS DISTINCT FROM h THEN RAISE EXCEPTION 'PLATFORM_REQUEST_CONFLICT'; END IF;
   RETURN jsonb_build_object('business',t.slug,'title',t.site_title,'version',t.version,'versionVisibility',t.client_version_visibility);
 END IF;
 IF t.version<>p_expected_version THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
 UPDATE platform_private.tenants SET site_title=p_title,
   client_version_visibility=client_version_visibility||coalesce(p_visibility,'{}'::jsonb),version=version+1,
   updated_by=p_actor,updated_at=clock_timestamp() WHERE id=t.id RETURNING * INTO t;
 result:=jsonb_build_object('business',t.slug,'title',t.site_title,'version',t.version,'versionVisibility',t.client_version_visibility);
 INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
 VALUES(p_actor,t.id,'ROOT_MERCHANT_SITE_TITLE_UPDATED',jsonb_build_object('version',t.version,'customized',p_title IS NOT NULL,'versionDisplays',p_visibility));
 INSERT INTO platform_private.requests(request_id,actor,operation,payload_hash,result)
 VALUES(p_request_id,p_actor,'root_merchant_site_title',h,result);
 RETURN result;
END $fn$;
REVOKE ALL ON FUNCTION public.platform_root_merchant_settings_title(text,text,timestamptz,integer,uuid,text,text,jsonb)
 FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_root_merchant_settings_title(text,text,timestamptz,integer,uuid,text,text,jsonb)
 TO service_role;
-- Keep root display/cadence separate from notification identity or staff.
CREATE FUNCTION public.platform_root_merchant_settings_frontdesk_preferences(
 p_actor text,p_slug text,p_issued_at timestamptz,p_expected_version integer,
 p_request_id uuid,p_payload_hash text,p_preferences jsonb
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE t platform_private.tenants; p jsonb; prior platform_private.requests; h text;
BEGIN
 IF p_expected_version IS NULL OR p_expected_version<1 OR p_request_id IS NULL
  OR coalesce(p_payload_hash,'') !~ '^[a-f0-9]{64}$'
  OR jsonb_typeof(p_preferences) IS DISTINCT FROM 'object'
  OR p_preferences-array['pageTitle','conflictCadence','rejectionSettings']<>'{}'::jsonb
  OR p_preferences='{}'::jsonb OR (p_preferences ? 'pageTitle' AND
  (jsonb_typeof(p_preferences->'pageTitle') IS DISTINCT FROM 'string'
   OR char_length(p_preferences->>'pageTitle')>60 OR (p_preferences->>'pageTitle')~'[[:cntrl:]]'))
  OR (p_preferences ? 'conflictCadence' AND NOT platform_private.frontdesk_conflict_cadence_valid(p_preferences->'conflictCadence'))
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 PERFORM platform_private.booking_price_authority_lock();
 t:=platform_private.require_root_merchant_settings_target(p_actor,p_slug,p_issued_at);
 IF t.features->'booking' IS DISTINCT FROM 'true'::jsonb OR t.features->'frontdesk' IS DISTINCT FROM 'true'::jsonb
 THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));
 h:=encode(sha256(convert_to(t.id::text||':'||p_payload_hash,'UTF8')),'hex');
 SELECT * INTO prior FROM platform_private.requests WHERE request_id=p_request_id;
 IF FOUND THEN
  IF prior.actor IS DISTINCT FROM p_actor OR prior.operation IS DISTINCT FROM 'root_merchant_frontdesk_preferences'
     OR prior.payload_hash IS DISTINCT FROM h THEN RAISE EXCEPTION 'PLATFORM_REQUEST_CONFLICT'; END IF;
 ELSE
  IF t.version<>p_expected_version THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
  p:=CASE WHEN p_preferences ? 'pageTitle' THEN jsonb_build_object('pageTitle',btrim(p_preferences->>'pageTitle')) ELSE '{}'::jsonb END||
   CASE WHEN p_preferences ? 'rejectionSettings' THEN jsonb_build_object('rejectionSettings',
    platform_private.validate_frontdesk_rejection_settings(p_preferences->'rejectionSettings',
     coalesce(t.module_line#>'{booking,frontdesk,rejectionSettings}',platform_private.frontdesk_rejection_defaults())))
    ELSE '{}'::jsonb END||
   CASE WHEN p_preferences ? 'conflictCadence' THEN jsonb_build_object('conflictCadence',jsonb_build_object(
    'startStep',(p_preferences#>>'{conflictCadence,startStep}')::integer,
    'durationMin',(p_preferences#>>'{conflictCadence,durationMin}')::integer,
    'durationMax',(p_preferences#>>'{conflictCadence,durationMax}')::integer,
    'durationStep',(p_preferences#>>'{conflictCadence,durationStep}')::integer)) ELSE '{}'::jsonb END;
  UPDATE platform_private.tenants SET module_line=jsonb_set(coalesce(module_line,'{}'::jsonb),'{booking}',
   coalesce(module_line->'booking','{}'::jsonb)||jsonb_build_object('frontdesk',
    coalesce(module_line#>'{booking,frontdesk}','{}'::jsonb)||p),true),
   version=version+1,updated_by=p_actor,updated_at=clock_timestamp() WHERE id=t.id RETURNING * INTO t;
  INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
   VALUES(p_actor,t.id,'ROOT_MERCHANT_FRONTDESK_PREFERENCES_UPDATED',jsonb_build_object('version',t.version));
  INSERT INTO platform_private.requests(request_id,actor,operation,payload_hash,result)
   VALUES(p_request_id,p_actor,'root_merchant_frontdesk_preferences',h,jsonb_build_object('version',t.version));
 END IF;
 RETURN jsonb_build_object('business',t.slug,'version',t.version,'pageTitle',t.module_line#>>'{booking,frontdesk,pageTitle}',
  'conflictCadence',t.module_line#>'{booking,frontdesk,conflictCadence}');
END $fn$;
REVOKE ALL ON FUNCTION public.platform_root_merchant_settings_frontdesk_preferences(text,text,timestamptz,integer,uuid,text,jsonb)
 FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_root_merchant_settings_frontdesk_preferences(text,text,timestamptz,integer,uuid,text,jsonb)
 TO service_role;
-- Independent optimistic version and existing leave-policy validator/lock.
CREATE FUNCTION public.platform_root_merchant_settings_leave_save(
 p_actor text,p_slug text,p_issued_at timestamptz,p_expected_version integer,
 p_request_id uuid,p_payload_hash text,p_policy jsonb
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE t platform_private.tenants; prior platform_private.requests; h text; v integer; settings jsonb; result jsonb;
BEGIN
 IF p_expected_version IS NULL OR p_expected_version NOT BETWEEN 0 AND 999999999 OR p_request_id IS NULL
   OR coalesce(p_payload_hash,'') !~ '^[a-f0-9]{64}$'
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 t:=platform_private.require_root_merchant_settings_target(p_actor,p_slug,p_issued_at);
 IF t.features->'booking' IS DISTINCT FROM 'true'::jsonb OR t.features->'technician'='false'::jsonb
 THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;
 PERFORM platform_private.technician_leave_validate_policy(p_policy);
 PERFORM pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));
 h:=encode(sha256(convert_to(t.id::text||':'||p_payload_hash,'UTF8')),'hex');
 SELECT * INTO prior FROM platform_private.requests WHERE request_id=p_request_id;
 IF FOUND THEN
   IF prior.actor IS DISTINCT FROM p_actor OR prior.operation IS DISTINCT FROM 'root_merchant_technician_leave'
     OR prior.payload_hash IS DISTINCT FROM h THEN RAISE EXCEPTION 'PLATFORM_REQUEST_CONFLICT'; END IF;
   RETURN prior.result;
 END IF;
 PERFORM platform_private.technician_leave_policy_lock(t.id);
 SELECT l.version INTO v FROM platform_private.technician_self_leave_policies l WHERE l.tenant_id=t.id;
 IF coalesce(v,0)<>p_expected_version THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
 INSERT INTO platform_private.technician_self_leave_policies(tenant_id,version,policy)
 VALUES(t.id,p_expected_version+1,p_policy)
 ON CONFLICT(tenant_id) DO UPDATE SET version=excluded.version,policy=excluded.policy
 RETURNING version,policy INTO v,settings;
 result:=jsonb_build_object('business',t.slug,'version',v,'policy',settings);
 INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
  VALUES(p_actor,t.id,'ROOT_MERCHANT_TECHNICIAN_LEAVE_UPDATED',jsonb_build_object('version',v,'enabled',settings->'enabled'));
 INSERT INTO platform_private.requests(request_id,actor,operation,payload_hash,result)
  VALUES(p_request_id,p_actor,'root_merchant_technician_leave',h,result);
 RETURN result;
END $fn$;
REVOKE ALL ON FUNCTION public.platform_root_merchant_settings_leave_save(text,text,timestamptz,integer,uuid,text,jsonb)
 FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_root_merchant_settings_leave_save(text,text,timestamptz,integer,uuid,text,jsonb)
 TO service_role;

-- Read and update the same tenant data used by the ordinary booking settings
-- UI, without granting any of its bookings, member or payment operations.
CREATE FUNCTION public.platform_root_merchant_settings_booking_messages(
 p_actor text,p_slug text,p_issued_at timestamptz,p_expected_updated_at timestamptz DEFAULT NULL,
 p_request_id uuid DEFAULT NULL,p_payload_hash text DEFAULT NULL,p_messages jsonb DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE t platform_private.tenants; h text; prior platform_private.requests; r jsonb; item record;
BEGIN
 t:=platform_private.require_root_merchant_settings_target(p_actor,p_slug,p_issued_at);
 IF t.features->'booking' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;
 IF p_messages IS NOT NULL THEN
   IF p_expected_updated_at IS NULL OR p_request_id IS NULL OR coalesce(p_payload_hash,'') !~ '^[a-f0-9]{64}$'
     OR jsonb_typeof(p_messages) IS DISTINCT FROM 'object'
     OR p_messages - ARRAY['bookingNotice','pendingMessage','reminderMessage','onsiteEditMessage','holidayNotice','outOfRangeNotice']<>'{}'::jsonb
     OR NOT p_messages ?& ARRAY['bookingNotice','pendingMessage','reminderMessage','onsiteEditMessage','holidayNotice','outOfRangeNotice']
   THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
   FOR item IN SELECT key,value FROM jsonb_each(p_messages) LOOP
    IF jsonb_typeof(item.value) IS DISTINCT FROM 'string'
     OR char_length(item.value#>>'{}')>(CASE WHEN item.key='bookingNotice' THEN 2000 ELSE 400 END)
     OR (item.key IN ('pendingMessage','reminderMessage','onsiteEditMessage') AND (item.value#>>'{}')~'^[[:space:]]*$')
     OR replace(item.value#>>'{}',chr(10),'')~'[[:cntrl:]]'
    THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
   END LOOP;
   PERFORM pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));
   h:=encode(sha256(convert_to(t.id::text||':'||p_payload_hash,'UTF8')), 'hex');
   SELECT * INTO prior FROM platform_private.requests WHERE request_id=p_request_id;
   IF FOUND THEN
    IF prior.actor IS DISTINCT FROM p_actor OR prior.operation IS DISTINCT FROM 'root_merchant_booking_messages'
      OR prior.payload_hash IS DISTINCT FROM h THEN RAISE EXCEPTION 'PLATFORM_REQUEST_CONFLICT'; END IF;
    RETURN prior.result;
   END IF;
   EXECUTE format($sql$
    UPDATE %I.booking_settings
     SET booking_notice=$1->>'bookingNotice',pending_message=$1->>'pendingMessage',
       reminder_message=$1->>'reminderMessage',onsite_edit_message=$1->>'onsiteEditMessage',
       holiday_notice=$1->>'holidayNotice',out_of_range_notice=$1->>'outOfRangeNotice',
       updated_by=$2,updated_at=clock_timestamp()
     WHERE id=1 AND updated_at=$3 RETURNING jsonb_build_object('updatedAt',updated_at)
   $sql$,t.runtime_schema) INTO r USING p_messages,p_actor,p_expected_updated_at;
   IF r IS NULL THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
   r:=r||jsonb_build_object('business',t.slug);
   INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
     VALUES(p_actor,t.id,'ROOT_MERCHANT_BOOKING_MESSAGES_UPDATED',r-'business');
   INSERT INTO platform_private.requests(request_id,actor,operation,payload_hash,result)
     VALUES(p_request_id,p_actor,'root_merchant_booking_messages',h,r);
   RETURN r;
 END IF;
 EXECUTE format($sql$
  SELECT jsonb_build_object('business',$1,'updatedAt',updated_at,'messages',jsonb_build_object(
   'bookingNotice',booking_notice,'pendingMessage',pending_message,'reminderMessage',reminder_message,
   'onsiteEditMessage',onsite_edit_message,'holidayNotice',holiday_notice,'outOfRangeNotice',out_of_range_notice))
  FROM %I.booking_settings WHERE id=1
 $sql$,t.runtime_schema) INTO r USING t.slug;
 IF r IS NULL THEN RAISE EXCEPTION 'BUSINESS_FORBIDDEN'; END IF;
 RETURN r;
END $fn$;
REVOKE ALL ON FUNCTION public.platform_root_merchant_settings_booking_messages(text,text,timestamptz,timestamptz,uuid,text,jsonb)
 FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_root_merchant_settings_booking_messages(text,text,timestamptz,timestamptz,uuid,text,jsonb)
 TO service_role;

-- Scoped common policy fields that do not change the roster, purchase state
-- or existing bookings. Sharing the native settings row preserves CAS with
-- the merchant portal and the existing pending-booking guard.
CREATE FUNCTION public.platform_root_merchant_settings_booking_common(
 p_actor text,p_slug text,p_issued_at timestamptz,p_expected_updated_at timestamptz DEFAULT NULL,
 p_request_id uuid DEFAULT NULL,p_payload_hash text DEFAULT NULL,p_settings jsonb DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE t platform_private.tenants; prior platform_private.requests; r jsonb; h text; item record; phone text;
BEGIN
 t:=platform_private.require_root_merchant_settings_target(p_actor,p_slug,p_issued_at);
 IF t.features->'booking' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;
 IF p_settings IS NOT NULL THEN
   IF p_expected_updated_at IS NULL OR p_request_id IS NULL OR coalesce(p_payload_hash,'') !~ '^[a-f0-9]{64}$'
     OR jsonb_typeof(p_settings) IS DISTINCT FROM 'object'
     OR p_settings - ARRAY['pendingBookingLimit','slotIntervalMinutes','minAdvanceDays','maxAdvanceDays','phoneBookingNumber','ticketBookingRequired']<>'{}'::jsonb
     OR NOT p_settings ?& ARRAY['pendingBookingLimit','slotIntervalMinutes','minAdvanceDays','maxAdvanceDays','phoneBookingNumber','ticketBookingRequired']
     OR jsonb_typeof(p_settings->'phoneBookingNumber') IS DISTINCT FROM 'string'
     OR jsonb_typeof(p_settings->'ticketBookingRequired') IS DISTINCT FROM 'boolean'
   THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
   FOR item IN SELECT key,value FROM jsonb_each(p_settings)
    WHERE key NOT IN ('phoneBookingNumber','ticketBookingRequired')
   LOOP
     IF jsonb_typeof(item.value) IS DISTINCT FROM 'number' OR (item.value#>>'{}') !~ '^(0|[1-9][0-9]{0,2})$'
     THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
   END LOOP;
   phone:=btrim(p_settings->>'phoneBookingNumber');
   IF (p_settings->>'pendingBookingLimit')::integer NOT BETWEEN 0 AND 100
    OR (p_settings->>'slotIntervalMinutes')::integer NOT BETWEEN 5 AND 120
    OR (p_settings->>'slotIntervalMinutes')::integer%5<>0
    OR (p_settings->>'minAdvanceDays')::integer NOT BETWEEN 0 AND 365
    OR (p_settings->>'maxAdvanceDays')::integer NOT BETWEEN 0 AND 365
    OR ((p_settings->>'maxAdvanceDays')::integer<>0 AND (p_settings->>'maxAdvanceDays')::integer<(p_settings->>'minAdvanceDays')::integer)
    OR (phone<>'' AND (phone !~ '^[+]?[0-9][0-9 ()-]{4,24}$' OR char_length(phone)>25
        OR char_length(regexp_replace(phone,'[^0-9]','','g')) NOT BETWEEN 6 AND 15))
   THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
   PERFORM pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));
   h:=encode(sha256(convert_to(t.id::text||':'||p_payload_hash,'UTF8')), 'hex');
   SELECT * INTO prior FROM platform_private.requests WHERE request_id=p_request_id;
   IF FOUND THEN
    IF prior.actor IS DISTINCT FROM p_actor OR prior.operation IS DISTINCT FROM 'root_merchant_booking_common'
      OR prior.payload_hash IS DISTINCT FROM h THEN RAISE EXCEPTION 'PLATFORM_REQUEST_CONFLICT'; END IF;
    RETURN prior.result;
   END IF;
   EXECUTE format($sql$
    UPDATE %I.booking_settings SET pending_booking_limit=($1->>'pendingBookingLimit')::integer,
     slot_interval_minutes=($1->>'slotIntervalMinutes')::integer,min_advance_days=($1->>'minAdvanceDays')::integer,
     max_advance_days=($1->>'maxAdvanceDays')::integer,phone_booking_number=$4,
     ticket_booking_required=($1->>'ticketBookingRequired')::boolean,updated_by=$2,updated_at=clock_timestamp()
    WHERE id=1 AND updated_at=$3 RETURNING jsonb_build_object('updatedAt',updated_at)
   $sql$,t.runtime_schema) INTO r USING p_settings,p_actor,p_expected_updated_at,phone;
   IF r IS NULL THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
   r:=r||jsonb_build_object('business',t.slug);
   INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
    VALUES(p_actor,t.id,'ROOT_MERCHANT_BOOKING_COMMON_UPDATED',r-'business');
   INSERT INTO platform_private.requests(request_id,actor,operation,payload_hash,result)
    VALUES(p_request_id,p_actor,'root_merchant_booking_common',h,r);
   RETURN r;
 END IF;
 EXECUTE format($sql$
  SELECT jsonb_build_object('business',$1,'updatedAt',updated_at,'settings',jsonb_build_object(
   'pendingBookingLimit',pending_booking_limit,'slotIntervalMinutes',slot_interval_minutes,'minAdvanceDays',min_advance_days,
   'maxAdvanceDays',max_advance_days,'phoneBookingNumber',phone_booking_number,'ticketBookingRequired',ticket_booking_required))
  FROM %I.booking_settings WHERE id=1
 $sql$,t.runtime_schema) INTO r USING t.slug;
 IF r IS NULL THEN RAISE EXCEPTION 'BUSINESS_FORBIDDEN'; END IF;
 RETURN r;
END $fn$;
REVOKE ALL ON FUNCTION public.platform_root_merchant_settings_booking_common(text,text,timestamptz,timestamptz,uuid,text,jsonb)
 FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_root_merchant_settings_booking_common(text,text,timestamptz,timestamptz,uuid,text,jsonb)
 TO service_role;
-- Shared source choice uses the original source -> merchant -> label lock
-- order. The root cannot assign a different source through this tenant route.
CREATE FUNCTION public.platform_root_merchant_settings_frontdesk_share(
 p_actor text,p_slug text,p_issued_at timestamptz,p_action text,p_enabled boolean DEFAULT NULL,
 p_source_version integer DEFAULT NULL,p_label_version integer DEFAULT NULL,p_display_name text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE t platform_private.tenants; source platform_private.merchant_frontdesk_shared_source;
 c platform_private.merchant_frontdesk_shared_choices;
 own platform_private.merchant_frontdesk_source_labels;
 route jsonb; ready boolean; is_source boolean; selected boolean; named text;
BEGIN
 IF p_action IS NULL OR p_action NOT IN ('get','save','label.save')
   OR (p_action<>'get' AND (p_source_version IS NULL OR p_label_version IS NULL OR p_label_version<0))
   OR (p_action='save' AND p_enabled IS NULL)
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 SELECT * INTO STRICT source FROM platform_private.merchant_frontdesk_shared_source WHERE singleton FOR SHARE;
 t:=platform_private.require_root_merchant_settings_target(p_actor,p_slug,p_issued_at);
 IF t.features->'booking' IS DISTINCT FROM 'true'::jsonb OR t.features->'frontdesk' IS DISTINCT FROM 'true'::jsonb
 THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;
 is_source:=coalesce(t.id=source.tenant_id,false);
 route:=platform_private.merchant_frontdesk_shared_route(source.tenant_id);
 ready:=route IS NOT NULL AND EXISTS(SELECT 1 FROM platform_private.merchant_frontdesk_shared_recipients(route));
 SELECT * INTO c FROM platform_private.merchant_frontdesk_shared_choices WHERE tenant_id=t.id;
 SELECT * INTO own FROM platform_private.merchant_frontdesk_source_labels WHERE tenant_id=t.id;
 IF p_action<>'get' THEN
  IF source.version IS DISTINCT FROM p_source_version
    OR coalesce(CASE WHEN is_source THEN own.display_name_version ELSE c.display_name_version END,0)<>p_label_version
  THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
  IF (p_action='label.save' AND NOT is_source) OR (p_action='save' AND is_source)
  THEN RAISE EXCEPTION 'MERCHANT_SHARED_FRONTDESK_SELF'; END IF;
  IF p_action='label.save' OR p_enabled IS TRUE THEN
   named:=btrim(p_display_name);
   IF named IS NULL OR char_length(named) NOT BETWEEN 1 AND 60 OR named~'[[:cntrl:]]' OR named~'^[[:space:]]*$'
   THEN RAISE EXCEPTION 'MERCHANT_SHARED_FRONTDESK_DISPLAY_NAME_INVALID'; END IF;
  END IF;
  IF p_action='label.save' THEN
   INSERT INTO platform_private.merchant_frontdesk_source_labels(tenant_id,display_name,display_name_version)
    VALUES(t.id,named,nextval('platform_private.shared_frontdesk_display_name_revision'))
   ON CONFLICT(tenant_id) DO UPDATE SET display_name=excluded.display_name,display_name_version=excluded.display_name_version
   RETURNING * INTO own;
  ELSIF p_enabled THEN
   IF NOT ready THEN RAISE EXCEPTION 'MERCHANT_SHARED_FRONTDESK_SOURCE_NOT_READY'; END IF;
   IF NOT EXISTS(SELECT 1 FROM platform_private.admin_qualifications q
    WHERE q.applicant_line_user_id=t.owner_line_user_id AND q.status='approved')
   THEN RAISE EXCEPTION 'BUSINESS_FORBIDDEN'; END IF;
   INSERT INTO platform_private.merchant_frontdesk_shared_choices(tenant_id,source_version,display_name,display_name_version)
    VALUES(t.id,source.version,named,nextval('platform_private.shared_frontdesk_display_name_revision'))
   ON CONFLICT(tenant_id) DO UPDATE SET source_version=excluded.source_version,display_name=excluded.display_name,
     display_name_version=excluded.display_name_version,selected_at=clock_timestamp()
   RETURNING * INTO c;
  ELSE
   DELETE FROM platform_private.merchant_frontdesk_shared_choices WHERE tenant_id=t.id;
   c:=NULL;
  END IF;
  INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
  VALUES(p_actor,t.id,'ROOT_MERCHANT_FRONTDESK_SHARE_UPDATED',
   jsonb_build_object('operation',p_action,'enabled',p_enabled,'sourceVersion',source.version));
 END IF;
 selected:=coalesce(NOT is_source AND c.source_version=source.version,false);
 RETURN jsonb_build_object('business',t.slug,'sourceVersion',source.version,'sourceName',route->'name',
   'sourceReady',ready,'isSource',is_source,'selected',selected,'active',selected AND ready,
   'displayName',CASE WHEN is_source THEN own.display_name ELSE c.display_name END,
   'displayNameVersion',coalesce(CASE WHEN is_source THEN own.display_name_version ELSE c.display_name_version END,0));
END $fn$;
REVOKE ALL ON FUNCTION public.platform_root_merchant_settings_frontdesk_share(text,text,timestamptz,text,boolean,integer,integer,text)
 FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_root_merchant_settings_frontdesk_share(text,text,timestamptz,text,boolean,integer,integer,text)
 TO service_role;
NOTIFY pgrst,'reload schema';

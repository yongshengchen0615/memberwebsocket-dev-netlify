-- #429. Verified admin-only admission, then the original member booking
-- transaction. No new member credentials, recipient, benefit or reminder.
CREATE FUNCTION platform_private.admin_member_booking(
 t platform_private.tenants, actor text, input jsonb, native_root boolean
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $proxy$
DECLARE
 s text:=t.runtime_schema;
 op text:=input->>'operation';
 q text:=btrim(input->>'query');
 mid uuid;
 member jsonb;
 result jsonb;
 req text;
 fingerprint text;
 prior record;
 created record;
 parties jsonb:=input->'participants';
BEGIN
 IF t.status IS DISTINCT FROM 'active' OR t.expires_at<=clock_timestamp()
    OR s IS DISTINCT FROM 'business_'||replace(t.id::text,'-','')
    OR t.features->'membership' IS DISTINCT FROM 'true'::jsonb
    OR t.features->'booking' IS DISTINCT FROM 'true'::jsonb
 THEN RAISE EXCEPTION 'BUSINESS_FORBIDDEN'; END IF;
 IF jsonb_typeof(input) IS DISTINCT FROM 'object' OR op IS NULL
    OR op NOT IN ('members','profile','inspect','create')
 THEN RAISE EXCEPTION 'INVALID_PROXY_BOOKING'; END IF;

 IF op='members' THEN
  IF coalesce(length(q),0) NOT BETWEEN 1 AND 50 OR input-ARRAY['operation','query']<>'{}'::jsonb
  THEN RAISE EXCEPTION 'INVALID_PROXY_BOOKING'; END IF;
  -- Bound the result before deriving tier-specific dates. Use literal text,
  -- never client-supplied SQL patterns, contact data or LINE identities.
  EXECUTE format($search$
   WITH candidates AS MATERIALIZED (
    SELECT m.id,m.member_code,m.display_name,m.salutation,m.booking_allowed_technician_ids,m.booking_require_primary_technician
      FROM %1$I.members m
     WHERE m.status='active' AND m.membership_status='active' AND m.is_test_account IS NOT TRUE
       AND m.salutation IN ('mr','ms')
       AND (strpos(lower(m.member_code),lower($1))>0 OR strpos(lower(m.display_name),lower($1))>0)
       AND %1$I.has_current_membership_terms_consent(m.id)
       AND %1$I.booking_active_restriction(m.id,statement_timestamp()) IS NULL
     ORDER BY (lower(m.member_code)=lower($1)) DESC,m.member_code,m.id LIMIT 10
   ), rules AS MATERIALIZED (
    SELECT m.*,%1$I.member_booking_tier_privileges(m.id) tier FROM candidates m
   ), dates AS (
    SELECT m.*,coalesce((tier->>'minOnlineBookingDays')::integer,c.min_advance_days,0) first_day,
       coalesce(nullif((tier->>'maxOnlineBookingDays')::integer,0),c.max_advance_days,0) last_day,
       c.max_advance_months,
       CASE WHEN c.technician_hours_enabled THEN (now() AT TIME ZONE 'Asia/Taipei')::date
        ELSE %1$I.booking_business_date(now() AT TIME ZONE 'Asia/Taipei',c.work_start_time,c.work_end_time) END today
      FROM rules m CROSS JOIN %1$I.booking_settings c WHERE c.id=1
   )
   SELECT jsonb_build_object('members',coalesce(jsonb_agg(jsonb_build_object(
     'memberId',id,'memberCode',member_code,'displayName',display_name,'salutation',salutation,
     'allowedTechnicianIds',booking_allowed_technician_ids,'requirePrimaryTechnician',booking_require_primary_technician,
     'earliestBookingDate',today+first_day,
     'latestBookingDate',least(CASE WHEN last_day>0 THEN today+last_day END,
       CASE WHEN max_advance_months IS NOT NULL THEN
        (date_trunc('month',today::timestamp)+make_interval(months=>max_advance_months+1))::date-1 END)
    ) ORDER BY (lower(member_code)=lower($1)) DESC,member_code,id),'[]'::jsonb)) FROM dates
  $search$,s) INTO result USING q;
  IF jsonb_array_length(result->'members')>0 THEN
   result:=result||jsonb_build_object('activeTechnicianIds',(
     SELECT coalesce(jsonb_agg(a->'id'),'[]'::jsonb)
       FROM jsonb_array_elements(public.platform_member_booking_active_technicians(t.id)) a));
  END IF;
  RETURN result;
 END IF;

 mid:=(input->>'memberId')::uuid;
 IF op IN ('inspect','create') THEN
  IF coalesce(input->>'requestId','') !~ '^PROXY-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
   OR input-ARRAY['operation','requestId','memberId','bookingDate','startTime','participants','adminNote']<>'{}'::jsonb
   OR coalesce(input->>'bookingDate','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
   OR coalesce(input->>'startTime','') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
   OR length(input->>'adminNote')>500 OR jsonb_typeof(parties) IS DISTINCT FROM 'array'
  THEN RAISE EXCEPTION 'INVALID_PROXY_BOOKING'; END IF;
  -- BOOK- keeps member/tier, limit and sync triggers. The colon is outside
  -- the accepted member request alphabet, including in older clients.
  req:='BOOK-PROXY:'||substr(input->>'requestId',7);
  fingerprint:=encode(sha256(convert_to((input-'operation')::text,'UTF8')),'hex');
  PERFORM pg_advisory_xact_lock(hashtextextended(req,60031));
  EXECUTE format($find$
    SELECT b.id,a.actor_line_user_id,a.metadata FROM %1$I.bookings b
    LEFT JOIN %1$I.booking_audit_events a ON a.target_type='booking' AND a.target_id=b.id::text
      AND a.actor_role='admin' AND a.action='BOOKING_PROXY_REQUESTED' AND a.result='success'
    WHERE b.request_id=$1
  $find$,s) INTO prior USING req;
  IF prior.id IS NOT NULL THEN
   IF prior.actor_line_user_id IS DISTINCT FROM actor OR prior.metadata->>'fingerprint' IS DISTINCT FROM fingerprint
    OR prior.metadata->'nativeRoot' IS DISTINCT FROM to_jsonb(native_root)
   THEN RAISE EXCEPTION 'REQUEST_ID_CONFLICT'; END IF;
   RETURN jsonb_build_object('bookingId',prior.id,'status','pending','replayed',true);
  END IF;
 END IF;

 EXECUTE format($member$
   SELECT jsonb_build_object('id',m.id,'salutation',m.salutation,
    'booking_allowed_technician_ids',m.booking_allowed_technician_ids,
    'booking_require_primary_technician',m.booking_require_primary_technician)
   FROM %1$I.members m WHERE m.id=$1 AND m.status='active' AND m.membership_status='active'
    AND m.salutation IN ('mr','ms') AND m.is_test_account IS NOT TRUE
    AND %1$I.has_current_membership_terms_consent(m.id)
    AND %1$I.booking_active_restriction(m.id,clock_timestamp()) IS NULL FOR NO KEY UPDATE
 $member$,s) INTO member USING mid;
 IF member IS NULL THEN RAISE EXCEPTION 'PROXY_MEMBER_UNAVAILABLE'; END IF;
 IF op<>'create' THEN RETURN jsonb_build_object('member',member); END IF;
 IF (parties->0->>'gender') IS DISTINCT FROM (CASE member->>'salutation' WHEN 'mr' THEN 'male' ELSE 'female' END)
 THEN RAISE EXCEPTION 'BOOKING_PROFILE_GENDER_MISMATCH'; END IF;
 IF jsonb_array_length(parties) NOT BETWEEN 1 AND 10 OR EXISTS (
  SELECT 1 FROM jsonb_array_elements(parties) p
   WHERE p-ARRAY['technicianId','gender','items']<>'{}'::jsonb
      OR coalesce(p->>'gender','') NOT IN ('male','female') OR jsonb_typeof(p->'items') IS DISTINCT FROM 'array'
      OR EXISTS (SELECT 1 FROM jsonb_array_elements(p->'items') i
        WHERE i-ARRAY['serviceId','quantity']<>'{}'::jsonb OR i->>'serviceId'='00000000-0000-4000-8000-000000000010'))
 THEN RAISE EXCEPTION 'INVALID_BOOKING_PARTICIPANTS'; END IF;
 EXECUTE format($create$
   SELECT b.id,b.status FROM %I.create_group_booking_with_benefits_reminder_v2(
    $1,$2,$3,$4,$5,'','member',null,null,null,'[]'::jsonb,false,time '09:00') b
 $create$,s) INTO STRICT created USING req,mid,(input->>'bookingDate')::date,(input->>'startTime')::time,parties;
 IF created.id IS NULL OR created.status IS DISTINCT FROM 'pending' THEN RAISE EXCEPTION 'BOOKING_CONFLICT'; END IF;
 IF coalesce(input->>'adminNote','')<>'' THEN
  EXECUTE format('UPDATE %I.bookings SET admin_note=$1 WHERE id=$2',s) USING input->>'adminNote',created.id;
 END IF;
 EXECUTE format($audit$
   INSERT INTO %I.booking_audit_events(actor_line_user_id,actor_role,action,target_type,target_id,result,metadata)
    VALUES ($1,'admin','BOOKING_PROXY_REQUESTED','booking',$2,'success',$3)
 $audit$,s) USING actor,created.id::text,jsonb_build_object('nativeRoot',native_root,'fingerprint',fingerprint);
 -- Finish the normal deferred fan-out after all participants exist. Retitle
 -- only its unsent desk rows, with no changes to recipients, keys or retries.
 EXECUTE format('SET CONSTRAINTS %I.bookings_enqueue_line_notification IMMEDIATE',s);
 EXECUTE format('SET CONSTRAINTS %I.bookings_enqueue_line_notification DEFERRED',s);
 EXECUTE format($notice$
   UPDATE %I.notice_outbox SET message_text=left('【登記預約申請】'||substr(message_text,length('【預約】')+1),8000)
    WHERE booking_id=$1 AND event_key=$1::text||':created' AND channel='frontdesk'
      AND status='pending' AND attempt_count=0 AND first_attempt_at IS NULL
      AND starts_with(message_text,'【預約】')
 $notice$,s) USING created.id;
 RETURN jsonb_build_object('bookingId',created.id,'status','pending','replayed',false);
END $proxy$;
REVOKE ALL ON FUNCTION platform_private.admin_member_booking(platform_private.tenants,text,jsonb,boolean)
 FROM PUBLIC,anon,authenticated,service_role;


CREATE FUNCTION public.platform_admin_member_booking(
 p_tenant_id uuid,p_actor text,p_issued_at timestamptz,p_grant_version integer,p_input jsonb
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $admin$
DECLARE t platform_private.tenants; owner_hint text; effective jsonb; authorized boolean; grants jsonb; current_version integer;
BEGIN
 IF coalesce(p_actor,'') !~ '^U[0-9a-f]{32}$' OR p_issued_at IS NULL OR NOT isfinite(p_issued_at)
    OR p_issued_at>clock_timestamp()+interval '60 seconds' THEN RAISE EXCEPTION 'ADMIN_REQUIRED'; END IF;
 IF p_input->>'operation'='create' THEN
  PERFORM pg_advisory_xact_lock(hashtextextended('booking-prices:business_'||replace(p_tenant_id::text,'-',''),0));
 END IF;
 -- Route by an unlocked hint only. The owner helper takes qualification
 -- before the tenant row, avoiding both inversion and shared-lock upgrades.
 SELECT owner_line_user_id INTO owner_hint FROM platform_private.tenants WHERE id=p_tenant_id;
 IF NOT FOUND OR owner_hint IS NULL THEN RAISE EXCEPTION 'BUSINESS_FORBIDDEN'; END IF;
 IF owner_hint=p_actor THEN
  t:=platform_private.require_merchant_access(p_actor,p_tenant_id,p_issued_at);
 ELSE
  PERFORM 1 FROM platform_private.applications ap
    JOIN platform_private.admin_qualifications q ON q.id=ap.qualification_id
    WHERE ap.tenant_id=p_tenant_id AND ap.applicant_line_user_id=owner_hint
      AND ap.status='approved' AND q.status='approved' FOR SHARE OF ap,q;
  IF NOT FOUND THEN RAISE EXCEPTION 'BUSINESS_FORBIDDEN'; END IF;
  SELECT * INTO t FROM platform_private.tenants WHERE id=p_tenant_id FOR SHARE;
 END IF;
 IF t.id IS DISTINCT FROM p_tenant_id OR t.owner_line_user_id IS DISTINCT FROM owner_hint
    OR t.status<>'active' OR t.expires_at<=clock_timestamp()
    OR p_issued_at<=t.access_revoked_before OR t.runtime_schema IS DISTINCT FROM 'business_'||replace(t.id::text,'-','')
 THEN RAISE EXCEPTION 'BUSINESS_FORBIDDEN'; END IF;
 IF t.owner_line_user_id=p_actor THEN
  SELECT g.version,g.action_grants INTO current_version,grants FROM platform_private.merchant_owner_permissions g
   WHERE g.tenant_id=t.id AND g.owner_line_user_id=p_actor FOR SHARE;
  IF p_grant_version IS DISTINCT FROM current_version OR
     platform_private.merchant_owner_permission_allows(p_actor,t.id,
       ARRAY['booking','membership'],ARRAY['booking.edit']) IS DISTINCT FROM true
  THEN RAISE EXCEPTION 'BUSINESS_FORBIDDEN'; END IF;
 ELSE
  PERFORM 1 FROM platform_private.merchant_admin_grants
    WHERE tenant_id=t.id AND login_line_user_id=p_actor FOR SHARE;
  effective:=public.platform_operator_authorization(p_actor,t.id,p_issued_at);
  IF p_grant_version IS NULL OR effective->'_grantVersion' IS DISTINCT FROM to_jsonb(p_grant_version)
    OR effective->'membership' IS DISTINCT FROM 'true'::jsonb OR effective->'booking' IS DISTINCT FROM 'true'::jsonb
  THEN RAISE EXCEPTION 'BUSINESS_FORBIDDEN'; END IF;
  PERFORM platform_private.require_operator_action(p_actor,t.id,p_issued_at,'booking.edit');
  grants:=effective->'_actionGrants';
 END IF;
 IF grants IS NOT NULL AND (jsonb_typeof(grants)<>'array' OR NOT (grants ? 'booking.edit')
    OR (grants ? 'membership.records-scoped' AND NOT (grants ? 'membership.records')))
 THEN RAISE EXCEPTION 'OPERATOR_ACTION_FORBIDDEN'; END IF;
 EXECUTE format('SELECT true FROM %I.admins WHERE line_user_id=$1 AND status=''active'' AND role=''admin'' FOR SHARE',
   t.runtime_schema) INTO authorized USING p_actor;
 IF authorized IS DISTINCT FROM true THEN RAISE EXCEPTION 'ADMIN_REQUIRED'; END IF;
 RETURN platform_private.admin_member_booking(t,p_actor,p_input,false);
END $admin$;

CREATE FUNCTION public.platform_root_native_member_booking(p_slug text,p_session_hash text,p_input jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $root$
DECLARE access jsonb; t platform_private.tenants; result jsonb;
BEGIN
 access:=public.platform_root_merchant_workbench_session(p_slug,'admin',p_session_hash);
 SELECT * INTO STRICT t FROM platform_private.tenants WHERE id=(access->>'tenantId')::uuid;
 IF p_input->>'operation'='create' THEN
  PERFORM pg_advisory_xact_lock(hashtextextended('booking-prices:'||t.runtime_schema,0));
 END IF;
 access:=platform_private.lock_root_native_workbench_session_target(p_slug,'admin',p_session_hash,t.id,t.runtime_schema);
 IF access->'settingsOnly'='true'::jsonb THEN RAISE EXCEPTION 'BUSINESS_FORBIDDEN'; END IF;
 SELECT * INTO STRICT t FROM platform_private.tenants WHERE id=t.id;
 result:=platform_private.admin_member_booking(t,access->>'actor',p_input,true);
 IF (access->>'sessionExpiresAt')::timestamptz<=clock_timestamp()
 THEN RAISE EXCEPTION 'WORKBENCH_SESSION_INVALID'; END IF;
 RETURN result;
END $root$;
REVOKE ALL ON FUNCTION public.platform_admin_member_booking(uuid,text,timestamptz,integer,jsonb),
 public.platform_root_native_member_booking(text,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_admin_member_booking(uuid,text,timestamptz,integer,jsonb),
 public.platform_root_native_member_booking(text,text,jsonb) TO service_role;

-- Shared work items carry an opaque route proof, never a copy of the local
-- card. Classify only the authorized creation event, without changing its
-- proof, audience, lease, idempotency key or review privileges.
CREATE FUNCTION platform_private.shared_frontdesk_proxy_notice(s text,bid uuid,ek text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $fn$
DECLARE is_proxy boolean;
BEGIN
 IF s IS NULL OR s !~ '^business_[0-9a-f]{32}$' OR bid IS NULL OR ek IS DISTINCT FROM (bid::text||':created')
 THEN RETURN '{}'::jsonb; END IF;
 EXECUTE format($check$
   SELECT EXISTS(SELECT 1 FROM %1$I.bookings b
     WHERE b.id=$1 AND starts_with(b.request_id,'BOOK-PROXY:')
     AND EXISTS(SELECT 1 FROM %1$I.booking_audit_events a
       WHERE a.target_type='booking' AND a.target_id=b.id::text AND a.actor_role='admin'
         AND a.action='BOOKING_PROXY_REQUESTED' AND a.result='success'))
 $check$,s) INTO is_proxy USING bid;
 RETURN CASE WHEN is_proxy THEN '{"proxyBookingCreated":true}'::jsonb ELSE '{}'::jsonb END;
END $fn$;
REVOKE ALL ON FUNCTION platform_private.shared_frontdesk_proxy_notice(text,uuid,text)
 FROM PUBLIC,anon,authenticated,service_role;

DO $shared$
DECLARE
 src text:=pg_get_functiondef('public.platform_shared_frontdesk_notice_delivery(uuid,uuid,integer)'::regprocedure);
 anchor text;
BEGIN
 FOREACH anchor IN ARRAY ARRAY[
   $a$jsonb_build_object('recipientId',v.recipient,'liffId',chosen->'liffId'$a$,
   $a$jsonb_build_object('recipientId',v.recipient,'liffId',v.liff_id$a$
 ] LOOP
   src:=platform_private.booking_roster_replace_once(src,'return '||anchor,
     'return platform_private.shared_frontdesk_proxy_notice(t.runtime_schema,j.booking_id,j.event_key)||'||anchor);
 END LOOP;
 EXECUTE src;
END $shared$;

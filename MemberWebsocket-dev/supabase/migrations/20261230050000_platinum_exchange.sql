-- #450. Opt-in per store, independent of tier progression and #449 awards.
-- No triggers on settlement, credit for old appointments or payment inferred
-- from price. A qualified operator must confirm the actual paid service.
CREATE TABLE platform_private.platinum_exchange_settings (
 tenant_id uuid PRIMARY KEY REFERENCES platform_private.tenants(id) ON DELETE CASCADE,
 version integer NOT NULL CHECK(version>0),
 enabled boolean NOT NULL,
 enabled_since timestamptz NOT NULL,
 minutes integer NOT NULL CHECK(minutes BETWEEN 1 AND 10000000),
 points integer NOT NULL CHECK(points BETWEEN 1 AND 100),
 weekly_limit integer NOT NULL CHECK(weekly_limit BETWEEN points AND 10000000),
 cards uuid[] NOT NULL CHECK(cardinality(cards)>0)
);
-- Settlement snapshots store recipients but no historical tier thresholds.
-- Only opted-in merchants record baseline and subsequent platinum changes.
CREATE TABLE platform_private.platinum_thresholds (
 tenant_id uuid NOT NULL REFERENCES platform_private.platinum_exchange_settings(tenant_id) ON DELETE CASCADE,
 effective_at timestamptz NOT NULL,
 required_minutes integer NOT NULL CHECK(required_minutes>0),
 PRIMARY KEY(tenant_id,effective_at)
);
-- Keep each confirmed revision. A corrected appointment immediately ceases
-- to match the previous confirmation, including corrections down to zero.
CREATE TABLE platform_private.platinum_payments (
 tenant_id uuid NOT NULL REFERENCES platform_private.tenants(id) ON DELETE CASCADE,
 member_id uuid NOT NULL,
 booking_id uuid NOT NULL,
 participant_id uuid NOT NULL,
 revision uuid NOT NULL,
 minutes integer NOT NULL CHECK(minutes>0),
 confirmed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 confirmed_by text NOT NULL,
 PRIMARY KEY(tenant_id,booking_id,participant_id,revision)
);
CREATE INDEX platinum_payments_member ON platform_private.platinum_payments(tenant_id,member_id);
CREATE TABLE platform_private.platinum_exchanges (
 tenant_id uuid NOT NULL REFERENCES platform_private.tenants(id) ON DELETE CASCADE,
 member_id uuid NOT NULL,
 request_id uuid NOT NULL,
 settings_version integer NOT NULL,
 expected_count integer NOT NULL CHECK(expected_count>=0),
 point_card_id uuid NOT NULL,
 card_id text NOT NULL,
 points integer NOT NULL CHECK(points>0),
 minutes integer NOT NULL CHECK(minutes>0),
 entry_id uuid NOT NULL,
 exchanged_at timestamptz NOT NULL,
 PRIMARY KEY(tenant_id,member_id,request_id),
 UNIQUE(tenant_id,member_id,expected_count),
 UNIQUE(tenant_id,entry_id)
);
ALTER TABLE platform_private.platinum_exchange_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_private.platinum_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_private.platinum_thresholds ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_private.platinum_exchanges ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE platform_private.platinum_exchange_settings,platform_private.platinum_payments,
 platform_private.platinum_thresholds,platform_private.platinum_exchanges FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION platform_private.platinum_threshold_change()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $track$
BEGIN
 IF TG_TABLE_NAME<>'membership_tier_settings' OR TG_TABLE_SCHEMA IS DISTINCT FROM 'business_'||replace(TG_ARGV[0],'-','')
 THEN RAISE EXCEPTION 'BUSINESS_FORBIDDEN'; END IF;
 INSERT INTO platform_private.platinum_thresholds(tenant_id,effective_at,required_minutes)
  VALUES(TG_ARGV[0]::uuid,clock_timestamp(),NEW.required_service_minutes);
 RETURN NEW;
END $track$;
REVOKE ALL ON FUNCTION platform_private.platinum_threshold_change() FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION platform_private.platinum_store(p_id uuid)
RETURNS platform_private.tenants LANGUAGE plpgsql VOLATILE SET search_path='' AS $fn$
DECLARE t platform_private.tenants;
BEGIN
 SELECT * INTO t FROM platform_private.tenants WHERE id=p_id FOR SHARE;
 IF NOT FOUND OR t.status IS DISTINCT FROM 'active' OR t.expires_at<=clock_timestamp()
    OR t.runtime_schema IS DISTINCT FROM 'business_'||replace(t.id::text,'-','')
    OR (t.features @> '{"points":true,"membership":true,"booking":true}') IS DISTINCT FROM true
    OR t.entitlements->'membershipTierEnabled'='false'::jsonb
    OR (t.entitlements->'membershipTiers' ? 'platinum') IS DISTINCT FROM true
 THEN RAISE EXCEPTION 'BUSINESS_FORBIDDEN'; END IF;
 RETURN t;
END $fn$;

-- The original award context fixes each recipient and technician, even if the
-- merchant later changes the exclusive roster. Allocate only that person's
-- positive-price, tier-counting minutes. Never include companions' services,
-- bonus entries, cancelled reservations, coupons or pre-platinum appointments.
CREATE FUNCTION platform_private.platinum_pending(t platform_private.tenants,p_since timestamptz,p_booking uuid,p_offset integer)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path='' AS $fn$
DECLARE candidates jsonb;
BEGIN
 EXECUTE format($rows$
  WITH services AS (
   SELECT st.booking_id,st.created_at,b.booking_date,b.start_time,b.starts_next_day,
     coalesce(a.id,b.id) revision,p.id participant_id,m.member_code,m.id member_id,
     least(rec.normal_minutes,items.minutes) minutes,items.titles
   FROM %1$I.booking_completion_settlements st
   JOIN %1$I.bookings b ON b.id=st.booking_id AND b.status='completed'
   LEFT JOIN LATERAL (
    SELECT j.id,j.after_settlement FROM %1$I.booking_completion_adjustments j
      WHERE j.booking_id=b.id ORDER BY j.created_at DESC,j.id DESC LIMIT 1
   ) a ON true
   CROSS JOIN LATERAL (
    SELECT st.member_id,st.correction_context ctx,
      coalesce((a.after_settlement->>'serviceMinutes')::integer,st.service_minutes) normal_minutes
    UNION ALL
    SELECT (r->>'memberId')::uuid,r->'context',
      CASE WHEN a.id IS NULL THEN (r->>'serviceMinutes')::integer ELSE
        (SELECT (z->>'serviceMinutes')::integer FROM jsonb_array_elements(a.after_settlement->'additionalNormalRewards') z
         WHERE z->>'memberId'=r->>'memberId') END
    FROM jsonb_array_elements(st.correction_context->'additionalNormalRecipients') r
   ) rec
   JOIN %1$I.members m ON m.id=rec.member_id AND m.status='active' AND m.membership_status='active'
   JOIN %1$I.booking_participants p ON p.booking_id=b.id AND p.technician_id=(rec.ctx->>'primaryTechnicianId')::uuid
     AND CASE WHEN rec.ctx->>'companionRewardParticipantId' IS NULL
       THEN p.position=1 AND coalesce(b.service_recipient_member_id,b.member_id)=m.id
       ELSE p.id=(rec.ctx->>'companionRewardParticipantId')::uuid END
   CROSS JOIN LATERAL (
    SELECT sum(i.unit_duration_minutes*i.quantity)::integer minutes,
      string_agg(i.service_title||' × '||i.quantity::text,'、' ORDER BY i.service_id) titles
    FROM %1$I.booking_participant_items i
    JOIN %1$I.booking_items bi ON bi.booking_id=b.id AND bi.service_id=i.service_id
    WHERE i.participant_id=p.id AND bi.counts_toward_membership
      AND i.unit_price_amount>0 AND i.quantity>0 AND i.unit_duration_minutes>0
      AND i.service_id<>'00000000-0000-4000-8000-000000000010'::uuid
   ) items
   WHERE ($3 IS NULL OR b.id=$3)
    AND (EXISTS(SELECT 1 FROM platform_private.platinum_payments prev WHERE prev.tenant_id=$1
       AND prev.booking_id=b.id AND prev.member_id=m.id AND prev.participant_id=p.id)
     OR (st.created_at>=$2 AND
      (SELECT coalesce(sum(e.minutes),0) FROM %1$I.service_time_entries e
        WHERE e.member_id=m.id AND e.created_at<st.created_at)
       >=(SELECT h.required_minutes FROM platform_private.platinum_thresholds h
          WHERE h.tenant_id=$1 AND h.effective_at BETWEEN $2 AND st.created_at
          ORDER BY h.effective_at DESC LIMIT 1)))
    AND rec.normal_minutes>0 AND items.minutes>0
    AND NOT EXISTS(SELECT 1 FROM platform_private.platinum_payments done
      WHERE done.tenant_id=$1 AND done.booking_id=b.id AND done.participant_id=p.id
       AND done.revision=coalesce(a.id,b.id))
    AND NOT EXISTS(SELECT 1 FROM %1$I.booking_benefit_selections sel
      WHERE sel.booking_id=b.id AND sel.benefit_kind IN ('points','event') AND sel.status<>'cancelled')
    AND NOT EXISTS(SELECT 1 FROM %1$I.booking_ticket_usage_requests u WHERE u.booking_id=b.id)
    AND %1$I.has_current_membership_terms_consent(m.id)
    AND %1$I.current_tier_key(m.id)='platinum'
   ORDER BY st.created_at,b.id,p.id LIMIT 51 OFFSET $4
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'bookingId',booking_id,'participantId',participant_id,'revision',revision,
    'date',booking_date,'time',to_char(start_time,'HH24:MI'),'nextDay',starts_next_day,
    'memberCode',member_code,'services',titles,'minutes',minutes)
    ||CASE WHEN $3 IS NOT NULL THEN jsonb_build_object('memberId',member_id) ELSE '{}'::jsonb END
    ORDER BY created_at,booking_id,participant_id),'[]'::jsonb)
  FROM services
 $rows$,t.runtime_schema) INTO candidates USING t.id,p_since,p_booking,p_offset;
 RETURN candidates;
END $fn$;
REVOKE ALL ON FUNCTION platform_private.platinum_store(uuid),
 platform_private.platinum_pending(platform_private.tenants,timestamptz,uuid,integer)
 FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.platform_admin_platinum_exchange(
 p_tenant_id uuid,p_actor text,p_issued_at timestamptz,p_grant_version integer,p_input jsonb
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $admin$
DECLARE t platform_private.tenants; cfg platform_private.platinum_exchange_settings;
 grants jsonb; effective jsonb; version_no integer; ok boolean; cards jsonb; selected_cards jsonb; pending jsonb:='[]';
 permissions text[]:=ARRAY['membership.manage','membership.grant','booking.complete','points.grant'];
 opening boolean; baseline integer; requested jsonb; nonce uuid; fingerprint text; prior platform_private.requests;
 page_offset integer:=0; replay boolean:=false; selected uuid[]; candidate jsonb; booking uuid; entry jsonb;
 identifier constant text:='^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$';
BEGIN
 IF coalesce(p_actor,'') !~ '^U[0-9a-f]{32}$' OR p_issued_at IS NULL OR NOT isfinite(p_issued_at)
  OR p_issued_at>clock_timestamp()+interval '60 seconds' THEN RAISE EXCEPTION 'ADMIN_REQUIRED'; END IF;
 -- Same authority lock order as merchant settings and central grant review.
 IF jsonb_typeof(p_input) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'INVALID_PLATINUM_EXCHANGE'; END IF;
 IF p_input ? 'offset' THEN
  IF p_input-'offset'<>'{}'::jsonb OR jsonb_typeof(p_input->'offset') IS DISTINCT FROM 'number'
     OR p_input->>'offset' !~ '^(0|[1-9][0-9]{0,8})$'
  THEN RAISE EXCEPTION 'INVALID_PLATINUM_EXCHANGE'; END IF;
  page_offset:=(p_input->>'offset')::integer;
  p_input:='{}';
 END IF;
 PERFORM 1 FROM platform_private.tenants WHERE id=p_tenant_id FOR UPDATE;
 t:=platform_private.platinum_store(p_tenant_id);
 IF p_issued_at<=t.access_revoked_before THEN RAISE EXCEPTION 'BUSINESS_FORBIDDEN'; END IF;
 IF t.owner_line_user_id=p_actor THEN
  t:=platform_private.require_merchant_access(p_actor,t.id,p_issued_at);
  SELECT g.feature_grants,g.action_grants,g.version INTO effective,grants,version_no
   FROM platform_private.merchant_owner_permissions g WHERE g.tenant_id=t.id AND g.owner_line_user_id=p_actor FOR SHARE;
  effective:=coalesce(effective,t.features);
 ELSE
  PERFORM 1 FROM platform_private.applications ap JOIN platform_private.admin_qualifications q ON q.id=ap.qualification_id
    WHERE ap.tenant_id=t.id AND ap.applicant_line_user_id=t.owner_line_user_id
      AND ap.status='approved' AND q.status='approved' FOR SHARE OF ap,q;
  IF NOT FOUND THEN RAISE EXCEPTION 'BUSINESS_FORBIDDEN'; END IF;
  PERFORM 1 FROM platform_private.merchant_admin_grants
    WHERE tenant_id=t.id AND login_line_user_id=p_actor FOR SHARE;
  effective:=public.platform_operator_authorization(p_actor,t.id,p_issued_at);
  grants:=effective->'_actionGrants';
  version_no:=(effective->>'_grantVersion')::integer;
  IF version_no IS NULL THEN RAISE EXCEPTION 'BUSINESS_FORBIDDEN'; END IF;
 END IF;
 IF p_grant_version IS DISTINCT FROM version_no THEN RAISE EXCEPTION 'BUSINESS_FORBIDDEN'; END IF;
 IF (effective @> '{"membership":true,"points":true,"booking":true}') IS DISTINCT FROM true
    OR (grants IS NOT NULL AND (jsonb_typeof(grants)<>'array' OR NOT (grants ?& permissions)
       OR (grants ? 'membership.records-scoped' AND NOT grants ? 'membership.records')))
 THEN RAISE EXCEPTION 'OPERATOR_ACTION_FORBIDDEN'; END IF;
 EXECUTE format('SELECT true FROM %I.admins WHERE line_user_id=$1 AND status=''active'' AND role=''admin'' FOR SHARE',
   t.runtime_schema) INTO ok USING p_actor;
 IF ok IS DISTINCT FROM true THEN RAISE EXCEPTION 'ADMIN_REQUIRED'; END IF;
 SELECT * INTO cfg FROM platform_private.platinum_exchange_settings WHERE tenant_id=t.id FOR SHARE;
 IF p_input<>'{}'::jsonb THEN
  IF p_input-ARRAY['requestId','expectedVersion','setting','payment']<>'{}'::jsonb
     OR (p_input ? 'setting')=(p_input ? 'payment')
     OR coalesce(p_input->>'requestId','') !~* identifier
     OR jsonb_typeof(p_input->'expectedVersion') IS DISTINCT FROM 'number'
     OR p_input->>'expectedVersion' !~ '^(0|[1-9][0-9]{0,8})$'
  THEN RAISE EXCEPTION 'INVALID_PLATINUM_EXCHANGE'; END IF;
  nonce:=(p_input->>'requestId')::uuid;
  fingerprint:=encode(sha256(convert_to(jsonb_build_array(t.id,p_input)::text,'UTF8')),'hex');
  PERFORM pg_advisory_xact_lock(hashtextextended(nonce::text,0));
  SELECT * INTO prior FROM platform_private.requests WHERE request_id=nonce;
  IF FOUND THEN
   IF prior.actor IS DISTINCT FROM p_actor OR prior.operation IS DISTINCT FROM 'admin_platinum_exchange'
      OR prior.payload_hash IS DISTINCT FROM fingerprint THEN RAISE EXCEPTION 'PLATFORM_REQUEST_CONFLICT'; END IF;
   replay:=true;
  ELSIF (p_input->>'expectedVersion')::integer<>coalesce(cfg.version,0) THEN
   RAISE EXCEPTION 'PLATFORM_CONFLICT';
  ELSIF p_input ? 'setting' THEN
   requested:=p_input->'setting';
   IF requested='{"enabled":false}'::jsonb AND cfg.enabled THEN
    -- Avoid queuing DDL behind a concurrent tier save or active tier reader.
    EXECUTE format('LOCK TABLE %I.membership_tier_settings IN ACCESS EXCLUSIVE MODE NOWAIT',t.runtime_schema);
    EXECUTE format('DROP TRIGGER platinum_threshold_change ON %I.membership_tier_settings',t.runtime_schema);
    UPDATE platform_private.platinum_exchange_settings SET enabled=false,version=version+1 WHERE tenant_id=t.id
      RETURNING * INTO cfg;
   ELSE
    IF jsonb_typeof(requested) IS DISTINCT FROM 'object'
       OR requested-ARRAY['enabled','cardIds','minutes','points','weeklyLimit']<>'{}'::jsonb
       OR requested->'enabled' IS DISTINCT FROM 'true'::jsonb
       OR jsonb_typeof(requested->'cardIds') IS DISTINCT FROM 'array'
       OR EXISTS (SELECT 1 FROM unnest(ARRAY['minutes','points','weeklyLimit']) k
          WHERE jsonb_typeof(requested->k) IS DISTINCT FROM 'number'
             OR requested->>k !~ '^[1-9][0-9]{0,7}$')
    THEN RAISE EXCEPTION 'INVALID_PLATINUM_EXCHANGE'; END IF;
    IF (requested->>'minutes')::int>10000000 OR (requested->>'points')::int>100
       OR (requested->>'weeklyLimit')::int NOT BETWEEN (requested->>'points')::int AND 10000000
       OR jsonb_array_length(requested->'cardIds')=0
       OR EXISTS (SELECT 1 FROM jsonb_array_elements(requested->'cardIds') i
           WHERE jsonb_typeof(i)<>'string' OR i#>>'{}' !~ '^[A-Za-z0-9_-]{1,120}$')
       OR (SELECT count(DISTINCT i) FROM jsonb_array_elements(requested->'cardIds') i)<>jsonb_array_length(requested->'cardIds')
    THEN RAISE EXCEPTION 'INVALID_PLATINUM_EXCHANGE'; END IF;
    -- Pin internal IDs so a replacement with a reused public ID cannot inherit selection.
    EXECUTE format($list$
     SELECT array_agg(q.id ORDER BY q.id) FROM (
      SELECT id FROM %I.point_cards WHERE card_id IN (SELECT jsonb_array_elements_text($1))
      AND status='active' AND (expiry_mode='unlimited' OR (expiry_mode='date'
       AND isfinite(expires_on) AND expires_on>=(clock_timestamp() AT TIME ZONE 'Asia/Taipei')::date))
      ORDER BY id FOR SHARE
     ) q
    $list$,t.runtime_schema) INTO selected USING requested->'cardIds';
    IF cardinality(selected) IS DISTINCT FROM jsonb_array_length(requested->'cardIds')
    THEN RAISE EXCEPTION 'PLATINUM_CARD_UNAVAILABLE'; END IF;
    opening:=cfg.enabled IS DISTINCT FROM true;
    IF opening THEN
     EXECUTE format('LOCK TABLE %I.membership_tier_settings IN SHARE ROW EXCLUSIVE MODE NOWAIT',t.runtime_schema);
     EXECUTE format('SELECT required_service_minutes FROM %I.membership_tier_settings WHERE tier_key=''platinum''',
       t.runtime_schema) INTO STRICT baseline;
     EXECUTE format($trigger$
      CREATE TRIGGER platinum_threshold_change AFTER UPDATE OF required_service_minutes ON %I.membership_tier_settings
       FOR EACH ROW WHEN (NEW.tier_key='platinum' AND OLD.required_service_minutes IS DISTINCT FROM NEW.required_service_minutes)
       EXECUTE FUNCTION platform_private.platinum_threshold_change(%L)
     $trigger$,t.runtime_schema,t.id);
    END IF;
    INSERT INTO platform_private.platinum_exchange_settings(tenant_id,version,enabled,enabled_since,minutes,points,weekly_limit,cards)
     VALUES(t.id,coalesce(cfg.version,0)+1,true,CASE WHEN cfg.enabled THEN cfg.enabled_since ELSE clock_timestamp() END,
       (requested->>'minutes')::int,(requested->>'points')::int,(requested->>'weeklyLimit')::int,selected)
     ON CONFLICT(tenant_id) DO UPDATE SET version=excluded.version,enabled=true,enabled_since=excluded.enabled_since,
       minutes=excluded.minutes,points=excluded.points,weekly_limit=excluded.weekly_limit,cards=excluded.cards
     RETURNING * INTO cfg;
    IF opening THEN
     INSERT INTO platform_private.platinum_thresholds(tenant_id,effective_at,required_minutes)
      VALUES(t.id,cfg.enabled_since,baseline);
    END IF;
   END IF;
  ELSE
   requested:=p_input->'payment';
   IF jsonb_typeof(requested) IS DISTINCT FROM 'object'
     OR requested-ARRAY['paid','bookingId','participantId','revision','minutes']<>'{}'::jsonb
     OR requested->'paid' IS DISTINCT FROM 'true'::jsonb
     OR EXISTS(SELECT 1 FROM unnest(ARRAY['bookingId','participantId','revision']) k WHERE coalesce(requested->>k,'') !~* identifier)
     OR jsonb_typeof(requested->'minutes') IS DISTINCT FROM 'number'
     OR requested->>'minutes' !~ '^[1-9][0-9]{0,7}$'
   THEN RAISE EXCEPTION 'INVALID_PLATINUM_EXCHANGE'; END IF;
   IF cfg.enabled IS DISTINCT FROM true THEN RAISE EXCEPTION 'PLATINUM_DISABLED'; END IF;
   booking:=(requested->>'bookingId')::uuid;
   EXECUTE format('SELECT true FROM %I.bookings WHERE id=$1 AND status=''completed'' FOR SHARE',t.runtime_schema)
    INTO ok USING booking;
   IF ok IS DISTINCT FROM true THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
   SELECT x INTO candidate FROM jsonb_array_elements(platform_private.platinum_pending(t,cfg.enabled_since,booking,0)) x
    WHERE x @> (requested-'paid');
   IF candidate IS NULL THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
   INSERT INTO platform_private.platinum_payments(tenant_id,member_id,booking_id,participant_id,revision,minutes,confirmed_by)
    VALUES(t.id,(candidate->>'memberId')::uuid,booking,(candidate->>'participantId')::uuid,
      (candidate->>'revision')::uuid,(candidate->>'minutes')::integer,p_actor);
  END IF;
  IF NOT replay THEN
   entry:=jsonb_build_object('version',cfg.version,'enabled',cfg.enabled,'requestId',nonce)
      ||CASE WHEN p_input ? 'payment' THEN jsonb_build_object('payment',requested) ELSE jsonb_build_object('setting',requested) END;
   INSERT INTO platform_private.requests(request_id,actor,operation,payload_hash,result)
    VALUES(nonce,p_actor,'admin_platinum_exchange',fingerprint,entry);
   INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
    VALUES(p_actor,t.id,CASE WHEN p_input ? 'payment' THEN 'PLATINUM_PAYMENT_CONFIRMED' ELSE 'PLATINUM_SETTING_SAVED' END,entry);
   EXECUTE format('INSERT INTO %I.realtime_events(scope,event_type) VALUES (''points'',''admin.platinum.update'')',t.runtime_schema);
  END IF;
 END IF;
 EXECUTE format($cards$
  SELECT coalesce(jsonb_agg(jsonb_build_object('cardId',card_id,'title',title) ORDER BY sort_order,card_id),'[]'::jsonb),
    coalesce(jsonb_agg(card_id ORDER BY card_id) FILTER(WHERE id=ANY($1)),'[]'::jsonb)
  FROM %I.point_cards WHERE status='active' AND (expiry_mode='unlimited' OR (expiry_mode='date'
    AND isfinite(expires_on) AND expires_on>=(clock_timestamp() AT TIME ZONE 'Asia/Taipei')::date))
 $cards$,t.runtime_schema) INTO cards,selected_cards USING cfg.cards;
 IF cfg.enabled THEN pending:=platform_private.platinum_pending(t,cfg.enabled_since,null,page_offset); END IF;
 IF t.expires_at<=clock_timestamp() THEN RAISE EXCEPTION 'BUSINESS_FORBIDDEN'; END IF;
 RETURN jsonb_build_object('enabled',coalesce(cfg.enabled,false),'version',coalesce(cfg.version,0),'minutes',cfg.minutes,
   'points',cfg.points,'weeklyLimit',cfg.weekly_limit,'cards',cards,'cardIds',selected_cards,
   'pending',pending-50,'offset',page_offset,'hasMore',jsonb_array_length(pending)>50,'requestId',nonce,'alreadyApplied',replay);
EXCEPTION WHEN lock_not_available THEN RAISE EXCEPTION 'PLATFORM_CONFLICT';
END $admin$;

CREATE FUNCTION public.platform_member_platinum_exchange(
 p_tenant_id uuid,p_actor text,p_member_id uuid,p_input jsonb
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $member$
DECLARE t platform_private.tenants; cfg platform_private.platinum_exchange_settings;
 person uuid; tier text; requested record; cards jsonb;
 nonce uuid; paid bigint; used bigint; weekly bigint; transactions bigint;
 checked_at timestamptz; week_start timestamptz; entry uuid;
 receipt platform_private.platinum_exchanges; replay boolean:=false;
BEGIN
 t:=platform_private.platinum_store(p_tenant_id);
 IF jsonb_typeof(p_input) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'INVALID_PLATINUM_EXCHANGE'; END IF;
 SELECT * INTO cfg FROM platform_private.platinum_exchange_settings WHERE tenant_id=t.id FOR SHARE;
 IF p_input<>'{}'::jsonb THEN
  IF p_input-ARRAY['requestId','expectedVersion','expectedCount','cardId']<>'{}'::jsonb
     OR coalesce(p_input->>'requestId','') !~* '^[0-9a-f]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$'
     OR jsonb_typeof(p_input->'cardId') IS DISTINCT FROM 'string'
     OR p_input->>'cardId' !~ '^[A-Za-z0-9_-]{1,120}$'
     OR EXISTS(SELECT 1 FROM unnest(ARRAY['expectedVersion','expectedCount']) k
       WHERE jsonb_typeof(p_input->k) IS DISTINCT FROM 'number' OR p_input->>k !~ '^(0|[1-9][0-9]{0,8})$')
  THEN RAISE EXCEPTION 'INVALID_PLATINUM_EXCHANGE'; END IF;
  nonce:=(p_input->>'requestId')::uuid;
  -- The correction path locks its booking before the member and point cards.
  -- Acquire the same order for writes only. No trigger or new dependency on
  -- booking completion; concurrent corrections cannot fund stale exchanges.
  EXECUTE format($lock$
   SELECT b.id FROM %I.bookings b WHERE b.id IN (
    SELECT c.booking_id FROM platform_private.platinum_payments c WHERE c.tenant_id=$1 AND c.member_id=$2
   ) ORDER BY b.id FOR SHARE
  $lock$,t.runtime_schema) USING t.id,p_member_id;
 END IF;
 EXECUTE format('SELECT id FROM %I.members WHERE id=$1 AND line_user_id=$2
    AND membership_status=''active'' AND status=''active'' '||
    CASE WHEN nonce IS NULL THEN '' ELSE 'FOR UPDATE' END,t.runtime_schema)
    INTO person USING p_member_id,p_actor;
 IF person IS NULL OR coalesce(p_actor,'') !~ '^U[0-9a-f]{32}$'
 THEN RAISE EXCEPTION 'MEMBER_NOT_AVAILABLE'; END IF;
 IF cfg.enabled IS DISTINCT FROM true THEN
  IF nonce IS NOT NULL THEN RAISE EXCEPTION 'PLATINUM_DISABLED'; END IF;
  RETURN '{"enabled":false}'::jsonb;
 END IF;
 IF nonce IS NOT NULL THEN
  EXECUTE format('SELECT 1 FROM %I.membership_tier_settings ORDER BY tier_key FOR SHARE',t.runtime_schema);
 END IF;
 EXECUTE format('SELECT %1$I.current_tier_key($1) WHERE %1$I.has_current_membership_terms_consent($1)',t.runtime_schema)
  INTO tier USING person;
 IF tier IS DISTINCT FROM 'platinum' THEN
  IF nonce IS NOT NULL THEN RAISE EXCEPTION 'PLATINUM_ONLY'; END IF;
  RETURN '{"enabled":false}'::jsonb;
 END IF;
 IF nonce IS NOT NULL THEN
  SELECT * INTO receipt FROM platform_private.platinum_exchanges
    WHERE tenant_id=t.id AND member_id=person AND request_id=nonce;
  IF FOUND THEN
   IF receipt.card_id IS DISTINCT FROM p_input->>'cardId'
     OR receipt.settings_version IS DISTINCT FROM (p_input->>'expectedVersion')::integer
     OR receipt.expected_count IS DISTINCT FROM (p_input->>'expectedCount')::integer
   THEN RAISE EXCEPTION 'PLATFORM_REQUEST_CONFLICT'; END IF;
   replay:=true;
  ELSE
   IF cfg.version<>(p_input->>'expectedVersion')::integer THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
   EXECUTE format('SELECT id,status,expiry_mode,expires_on FROM %I.point_cards WHERE card_id=$1 AND id=ANY($2) FOR SHARE',
     t.runtime_schema) INTO requested USING p_input->>'cardId',cfg.cards;
  END IF;
 END IF;
 checked_at:=clock_timestamp();
 IF t.expires_at<=checked_at THEN RAISE EXCEPTION 'BUSINESS_FORBIDDEN'; END IF;
 week_start:=date_trunc('week',checked_at AT TIME ZONE 'Asia/Taipei') AT TIME ZONE 'Asia/Taipei';
 IF NOT replay THEN
  EXECUTE format($paid$
   SELECT coalesce(sum(c.minutes),0)
   FROM platform_private.platinum_payments c JOIN %1$I.bookings b ON b.id=c.booking_id AND b.status='completed'
   WHERE c.tenant_id=$1 AND c.member_id=$2
    AND c.revision=coalesce((SELECT a.id FROM %1$I.booking_completion_adjustments a
      WHERE a.booking_id=c.booking_id ORDER BY a.created_at DESC,a.id DESC LIMIT 1),c.booking_id)
  $paid$,t.runtime_schema) INTO paid USING t.id,person;
  SELECT count(*),coalesce(sum(minutes),0),coalesce(sum(points) FILTER(WHERE exchanged_at>=week_start),0)
   INTO transactions,used,weekly FROM platform_private.platinum_exchanges WHERE tenant_id=t.id AND member_id=person;
  IF nonce IS NULL THEN
   EXECUTE format($cards$
    SELECT coalesce(jsonb_agg(jsonb_build_object('cardId',card_id,'title',title) ORDER BY sort_order,card_id),'[]'::jsonb)
    FROM %I.point_cards WHERE id=ANY($1) AND status='active' AND (expiry_mode='unlimited' OR
      (expiry_mode='date' AND isfinite(expires_on) AND expires_on>=($2 AT TIME ZONE 'Asia/Taipei')::date))
   $cards$,t.runtime_schema) INTO cards USING cfg.cards,checked_at;
   RETURN jsonb_build_object('enabled',true,'version',cfg.version,'minutes',cfg.minutes,
    'points',cfg.points,'weeklyLimit',cfg.weekly_limit,'remainingPoints',greatest(0,cfg.weekly_limit-weekly),
    'cards',cards,'availableMinutes',greatest(0,paid-used),'missingMinutes',greatest(0,cfg.minutes+used-paid),
    'adjustmentMinutes',greatest(0,used-paid),'count',transactions);
  END IF;
  IF requested.status IS DISTINCT FROM 'active' OR (requested.expiry_mode='unlimited' OR
     (requested.expiry_mode='date' AND isfinite(requested.expires_on)
      AND requested.expires_on>=(checked_at AT TIME ZONE 'Asia/Taipei')::date)) IS DISTINCT FROM true
  THEN RAISE EXCEPTION 'PLATINUM_CARD_UNAVAILABLE'; END IF;
  IF transactions<>(p_input->>'expectedCount')::integer THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
  IF weekly+cfg.points>cfg.weekly_limit THEN RAISE EXCEPTION 'PLATINUM_WEEKLY_LIMIT'; END IF;
  IF paid-used<cfg.minutes THEN RAISE EXCEPTION 'PLATINUM_MINUTES_SHORT'; END IF;
  EXECUTE format($points$
   INSERT INTO %1$I.point_entries(entry_id,member_id,point_card_id,amount,note,created_by,request_id,entry_type)
    VALUES(%1$I.new_public_id('PE'),$1,$2,$3,'白金時數兌換','platinum-exchange',$4,'grant') RETURNING id
  $points$,t.runtime_schema) INTO STRICT entry USING person,requested.id,cfg.points,'PLATINUM-'||person::text||'-'||nonce::text;
  EXECUTE format($balance$
   INSERT INTO %1$I.point_balances(member_id,point_card_id,stamps,updated_at) VALUES($1,$2,$3,now())
    ON CONFLICT(member_id,point_card_id) DO UPDATE SET stamps=%1$I.point_balances.stamps+excluded.stamps,updated_at=now()
  $balance$,t.runtime_schema) USING person,requested.id,cfg.points;
  EXECUTE format('SELECT %I.issue_eligible_point_tickets($1,$2)',t.runtime_schema) USING person,requested.id;
  INSERT INTO platform_private.platinum_exchanges(tenant_id,member_id,request_id,settings_version,expected_count,
     point_card_id,card_id,points,minutes,entry_id,exchanged_at)
   VALUES(t.id,person,nonce,cfg.version,transactions,requested.id,p_input->>'cardId',cfg.points,cfg.minutes,entry,checked_at)
   RETURNING * INTO receipt;
  EXECUTE format('INSERT INTO %I.realtime_events(scope,event_type) VALUES
      (''points'',''user.pointcard.platinum.exchange''),(''admin'',''user.pointcard.platinum.exchange'')',t.runtime_schema);
  IF t.expires_at<=clock_timestamp() OR date_trunc('week',clock_timestamp() AT TIME ZONE 'Asia/Taipei')
     IS DISTINCT FROM (week_start AT TIME ZONE 'Asia/Taipei')
     OR (requested.expiry_mode='date' AND requested.expires_on<(clock_timestamp() AT TIME ZONE 'Asia/Taipei')::date)
  THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
 END IF;
 RETURN jsonb_build_object('requestId',receipt.request_id,'cardId',receipt.card_id,'points',receipt.points,
     'minutes',receipt.minutes,'alreadyApplied',replay);
END $member$;
REVOKE ALL ON FUNCTION public.platform_admin_platinum_exchange(uuid,text,timestamptz,integer,jsonb),
 public.platform_member_platinum_exchange(uuid,text,uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_admin_platinum_exchange(uuid,text,timestamptz,integer,jsonb),
 public.platform_member_platinum_exchange(uuid,text,uuid,jsonb) TO service_role;
NOTIFY pgrst,'reload schema';

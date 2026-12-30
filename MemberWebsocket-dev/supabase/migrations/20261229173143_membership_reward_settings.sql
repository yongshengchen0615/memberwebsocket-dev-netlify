-- #449. Configuration only. Neither source is enabled by default. There is
-- no event hook, backfill, award, notification or change to existing coupons.
CREATE TABLE platform_private.membership_reward_settings (
 tenant_id uuid NOT NULL REFERENCES platform_private.tenants(id) ON DELETE CASCADE,
 source text NOT NULL CHECK (source IN ('membership_join','referral')),
 enabled boolean NOT NULL DEFAULT false,
 card_id text CHECK (card_id ~ '^[A-Za-z0-9_-]{1,120}$'),
 point_amount smallint CHECK (point_amount BETWEEN 1 AND 100),
 service_minutes smallint CHECK (service_minutes BETWEEN 1 AND 1440),
 version integer NOT NULL CHECK (version>0),
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant_id,source),
 CHECK ((card_id IS NULL)=(point_amount IS NULL)),
 CHECK (num_nonnulls(point_amount,service_minutes)<=1),
 CHECK (NOT enabled OR num_nonnulls(point_amount,service_minutes)=1)
);
ALTER TABLE platform_private.membership_reward_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE platform_private.membership_reward_settings FROM PUBLIC,anon,authenticated,service_role;

-- Both entry points already hold the tenant and current authority locks.
-- A retry acknowledges the original request but refreshes the current pair
-- rather than replacing a newer version with an obsolete response.
CREATE FUNCTION platform_private.apply_membership_reward_settings(
 t platform_private.tenants,p_actor text,p_session_expires timestamptz,p_input jsonb
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SET search_path='' AS $apply$
DECLARE
 item jsonb; point jsonb; nonce uuid; expected integer; reward_source text;
 enable_reward boolean; amount integer; minutes integer; card_ref text; card record;
 prior platform_private.requests; existing platform_private.membership_reward_settings;
 operation_name text; fingerprint text; receipt jsonb; settings jsonb; replay boolean:=false;
BEGIN
 IF t.status IS DISTINCT FROM 'active' OR t.expires_at<=clock_timestamp()
    OR t.runtime_schema IS DISTINCT FROM 'business_'||replace(t.id::text,'-','')
 THEN RAISE EXCEPTION 'BUSINESS_FORBIDDEN'; END IF;
 IF t.features->'membership' IS DISTINCT FROM 'true'::jsonb
 THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;
 IF jsonb_typeof(p_input) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'INVALID_MEMBERSHIP_REWARD'; END IF;
 IF p_input<>'{}'::jsonb THEN
  item:=p_input->'setting';
  IF p_input-ARRAY['requestId','expectedVersion','setting']<>'{}'::jsonb
     OR jsonb_typeof(item) IS DISTINCT FROM 'object'
     OR jsonb_typeof(p_input->'expectedVersion') IS DISTINCT FROM 'number'
     OR coalesce(p_input->>'expectedVersion','') !~ '^(0|[1-9][0-9]{0,9})$'
     OR coalesce(p_input->>'requestId','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  THEN RAISE EXCEPTION 'INVALID_MEMBERSHIP_REWARD'; END IF;
  reward_source:=item->>'source';
  IF item-ARRAY['source','enabled','points','serviceMinutes']<>'{}'::jsonb
     OR coalesce(reward_source,'') NOT IN ('membership_join','referral')
     OR jsonb_typeof(item->'enabled') IS DISTINCT FROM 'boolean'
     OR (p_input->>'expectedVersion')::bigint>=2147483647
     OR (item ? 'points' AND item ? 'serviceMinutes')
  THEN RAISE EXCEPTION 'INVALID_MEMBERSHIP_REWARD'; END IF;
  enable_reward:=(item->>'enabled')::boolean;
  IF item ? 'points' THEN
   IF t.features->'points' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;
   IF jsonb_typeof(item->'points') IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'INVALID_MEMBERSHIP_REWARD'; END IF;
   point:=item->'points'->0;
   IF jsonb_array_length(item->'points')<>1 OR jsonb_typeof(point) IS DISTINCT FROM 'object'
   THEN RAISE EXCEPTION 'INVALID_MEMBERSHIP_REWARD'; END IF;
   card_ref:=point->>'cardId';
   IF point-ARRAY['cardId','amount']<>'{}'::jsonb OR jsonb_typeof(point->'cardId') IS DISTINCT FROM 'string'
      OR card_ref !~ '^[A-Za-z0-9_-]{1,120}$' OR jsonb_typeof(point->'amount') IS DISTINCT FROM 'number'
      OR (point->>'amount') !~ '^([1-9][0-9]?|100)$'
   THEN RAISE EXCEPTION 'INVALID_MEMBERSHIP_REWARD'; END IF;
   amount:=(point->>'amount')::integer;
  ELSIF item ? 'serviceMinutes' THEN
   IF jsonb_typeof(item->'serviceMinutes') IS DISTINCT FROM 'number'
      OR item->>'serviceMinutes' !~ '^[1-9][0-9]{0,3}$'
   THEN RAISE EXCEPTION 'INVALID_MEMBERSHIP_REWARD'; END IF;
   minutes:=(item->>'serviceMinutes')::integer;
   IF minutes>1440 THEN RAISE EXCEPTION 'INVALID_MEMBERSHIP_REWARD'; END IF;
  ELSIF enable_reward THEN RAISE EXCEPTION 'INVALID_MEMBERSHIP_REWARD';
  END IF;
  nonce:=(p_input->>'requestId')::uuid;
  expected:=(p_input->>'expectedVersion')::integer;
  operation_name:=CASE WHEN p_session_expires IS NULL THEN 'admin_membership_reward_settings' ELSE 'root_membership_reward_settings' END;
  fingerprint:=encode(sha256(convert_to(jsonb_build_array(t.id,expected,item)::text,'UTF8')),'hex');
  PERFORM pg_advisory_xact_lock(hashtextextended(nonce::text,0));
  SELECT * INTO prior FROM platform_private.requests WHERE request_id=nonce;
  IF FOUND THEN
   IF prior.actor IS DISTINCT FROM p_actor OR prior.operation IS DISTINCT FROM operation_name
      OR prior.payload_hash IS DISTINCT FROM fingerprint
   THEN RAISE EXCEPTION 'PLATFORM_REQUEST_CONFLICT'; END IF;
   replay:=true;
  ELSE
   SELECT * INTO existing FROM platform_private.membership_reward_settings
    WHERE tenant_id=t.id AND source=reward_source FOR UPDATE;
   IF coalesce(existing.version,0)<>expected THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
   IF card_ref IS NOT NULL THEN
    EXECUTE format('SELECT status,expiry_mode,expires_on FROM %I.point_cards WHERE card_id=$1 FOR SHARE',t.runtime_schema)
     INTO card USING card_ref;
    -- Use the date after any lock wait, including a Taipei midnight.
    IF card.status IS DISTINCT FROM 'active' OR (card.expiry_mode='unlimited' OR
       (card.expiry_mode='date' AND isfinite(card.expires_on) AND
         card.expires_on>=(clock_timestamp() AT TIME ZONE 'Asia/Taipei')::date)) IS DISTINCT FROM true
    THEN RAISE EXCEPTION 'MEMBERSHIP_REWARD_CARD_UNAVAILABLE'; END IF;
   ELSIF minutes IS NULL THEN
    -- Pause without replacement, even when the old card has since expired.
    card_ref:=existing.card_id; amount:=existing.point_amount; minutes:=existing.service_minutes;
   END IF;
   INSERT INTO platform_private.membership_reward_settings(tenant_id,source,enabled,card_id,point_amount,service_minutes,version)
   VALUES(t.id,reward_source,enable_reward,card_ref,amount,minutes,expected+1)
   ON CONFLICT(tenant_id,source) DO UPDATE SET enabled=excluded.enabled,card_id=excluded.card_id,
    point_amount=excluded.point_amount,service_minutes=excluded.service_minutes,version=excluded.version,updated_at=clock_timestamp();
   receipt:=jsonb_build_object('source',reward_source,'enabled',enable_reward,'version',expected+1);
   INSERT INTO platform_private.requests(request_id,actor,operation,payload_hash,result)
    VALUES(nonce,p_actor,operation_name,fingerprint,receipt);
   INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
    VALUES(p_actor,t.id,'MEMBERSHIP_REWARD_SETTINGS_SAVED',
      receipt||jsonb_build_object('requestId',nonce,'operation',operation_name));
   EXECUTE format('INSERT INTO %I.realtime_events(scope,event_type) VALUES (''admin'',''admin.membership-rewards.save'')',t.runtime_schema);
  END IF;
 END IF;
 SELECT jsonb_agg(jsonb_build_object('source',k.source,'enabled',coalesce(r.enabled,false),'version',coalesce(r.version,0))
    || CASE WHEN r.card_id IS NOT NULL THEN jsonb_build_object('points',jsonb_build_array(
         jsonb_build_object('cardId',r.card_id,'amount',r.point_amount)))
            WHEN r.service_minutes IS NOT NULL THEN jsonb_build_object('serviceMinutes',r.service_minutes)
            ELSE '{}'::jsonb END ORDER BY k.source)
  INTO settings FROM (VALUES ('membership_join'),('referral')) k(source)
  LEFT JOIN platform_private.membership_reward_settings r ON r.tenant_id=t.id AND r.source=k.source;
 -- Abort the transaction if any lock wait outlived the verified scope.
 IF t.expires_at<=clock_timestamp() THEN RAISE EXCEPTION 'BUSINESS_FORBIDDEN'; END IF;
 IF p_session_expires<=clock_timestamp() THEN RAISE EXCEPTION 'WORKBENCH_SESSION_INVALID'; END IF;
 RETURN jsonb_build_object('settings',settings,'alreadyApplied',replay);
END $apply$;
REVOKE ALL ON FUNCTION platform_private.apply_membership_reward_settings(platform_private.tenants,text,timestamptz,jsonb)
 FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.platform_admin_membership_reward_settings(
 p_tenant_id uuid,p_actor text,p_issued_at timestamptz,p_grant_version integer,p_input jsonb
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $admin$
DECLARE t platform_private.tenants; effective jsonb; authorized boolean; permission text;
 permissions text[]:=ARRAY['membership.manage'];
BEGIN
 IF coalesce(p_actor,'') !~ '^U[0-9a-f]{32}$' OR p_issued_at IS NULL OR NOT isfinite(p_issued_at)
    OR p_issued_at>clock_timestamp()+interval '60 seconds' THEN RAISE EXCEPTION 'ADMIN_REQUIRED'; END IF;
 SELECT * INTO t FROM platform_private.tenants WHERE id=p_tenant_id FOR UPDATE;
 IF NOT FOUND OR t.status<>'active' OR t.expires_at<=clock_timestamp()
    OR p_issued_at<=t.access_revoked_before OR t.runtime_schema IS DISTINCT FROM 'business_'||replace(t.id::text,'-','')
 THEN RAISE EXCEPTION 'BUSINESS_FORBIDDEN'; END IF;
 -- Always need management. Replacing a reward additionally requires the
 -- existing grant for its own unit. Grant-only access cannot enable a source.
 IF p_input->'setting' ? 'points' THEN permissions:=array_append(permissions,'points.grant'); END IF;
 IF p_input->'setting' ? 'serviceMinutes' THEN permissions:=array_append(permissions,'membership.grant'); END IF;
 IF t.owner_line_user_id=p_actor THEN
  t:=platform_private.require_merchant_access(p_actor,t.id,p_issued_at);
  IF p_grant_version IS DISTINCT FROM (
    SELECT g.version FROM platform_private.merchant_owner_permissions g
     WHERE g.tenant_id=t.id AND g.owner_line_user_id=p_actor FOR SHARE)
  THEN RAISE EXCEPTION 'BUSINESS_FORBIDDEN'; END IF;
  FOREACH permission IN ARRAY permissions LOOP
   IF platform_private.merchant_owner_permission_allows(p_actor,t.id,
        ARRAY[split_part(permission,'.',1)],ARRAY[permission]) IS DISTINCT FROM true
   THEN RAISE EXCEPTION 'OPERATOR_ACTION_FORBIDDEN'; END IF;
  END LOOP;
 ELSE
  -- The operator helper reads the owner's current qualification as well
  -- as the delegation. Keep those approvals stable through a card wait.
  PERFORM 1 FROM platform_private.applications ap
    JOIN platform_private.admin_qualifications q ON q.id=ap.qualification_id
    WHERE ap.tenant_id=t.id AND ap.applicant_line_user_id=t.owner_line_user_id
      AND ap.status='approved' AND q.status='approved' FOR SHARE OF ap,q;
  IF NOT FOUND THEN RAISE EXCEPTION 'BUSINESS_FORBIDDEN'; END IF;
  PERFORM 1 FROM platform_private.merchant_admin_grants
    WHERE tenant_id=t.id AND login_line_user_id=p_actor FOR SHARE;
  effective:=public.platform_operator_authorization(p_actor,t.id,p_issued_at);
  IF p_grant_version IS NULL OR effective->'_grantVersion' IS DISTINCT FROM to_jsonb(p_grant_version)
    OR effective->'membership' IS DISTINCT FROM 'true'::jsonb
  THEN RAISE EXCEPTION 'BUSINESS_FORBIDDEN'; END IF;
  IF (p_input->'setting' ? 'points' AND effective->'points' IS DISTINCT FROM 'true'::jsonb)
   OR (effective ? '_actionGrants' AND NOT (effective->'_actionGrants' ?& permissions))
  THEN RAISE EXCEPTION 'OPERATOR_ACTION_FORBIDDEN'; END IF;
 END IF;
 EXECUTE format('SELECT true FROM %I.admins WHERE line_user_id=$1 AND status=''active'' AND role=''admin'' FOR SHARE',
   t.runtime_schema) INTO authorized USING p_actor;
 IF authorized IS DISTINCT FROM true THEN RAISE EXCEPTION 'ADMIN_REQUIRED'; END IF;
 RETURN platform_private.apply_membership_reward_settings(t,p_actor,NULL,p_input);
END $admin$;

CREATE FUNCTION public.platform_root_native_membership_reward_settings(
 p_slug text,p_session_hash text,p_input jsonb
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $root$
DECLARE a jsonb; t platform_private.tenants;
BEGIN
 a:=public.platform_root_merchant_workbench_session(p_slug,'admin',p_session_hash);
 SELECT * INTO STRICT t FROM platform_private.tenants WHERE id=(a->>'tenantId')::uuid;
 a:=platform_private.lock_root_native_workbench_session_target(p_slug,'admin',p_session_hash,t.id,t.runtime_schema);
 SELECT * INTO STRICT t FROM platform_private.tenants WHERE id=(a->>'tenantId')::uuid;
 PERFORM 1 FROM platform_private.root_native_workbench_sessions
  WHERE session_hash=p_session_hash AND tenant_id=t.id AND actor=a->>'actor'
   AND surface='admin' AND issued_at=(a->>'issuedAt')::timestamptz
   AND expires_at=(a->>'sessionExpiresAt')::timestamptz AND expires_at>clock_timestamp() FOR SHARE;
 IF NOT FOUND OR a->>'settingsOnly'='true' THEN RAISE EXCEPTION 'WORKBENCH_SESSION_INVALID'; END IF;
 RETURN platform_private.apply_membership_reward_settings(t,a->>'actor',(a->>'sessionExpiresAt')::timestamptz,p_input);
END $root$;

REVOKE ALL ON FUNCTION public.platform_admin_membership_reward_settings(uuid,text,timestamptz,integer,jsonb),
 public.platform_root_native_membership_reward_settings(text,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_admin_membership_reward_settings(uuid,text,timestamptz,integer,jsonb),
 public.platform_root_native_membership_reward_settings(text,text,jsonb) TO service_role;
NOTIFY pgrst,'reload schema';

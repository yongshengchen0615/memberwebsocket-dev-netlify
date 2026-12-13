-- Explicit member-360 coupon issuance, independent of legacy ticket rights.
DO $patch$
DECLARE entry regprocedure; d text; anchor constant text:='''events.grant'','; g text; validation text;
BEGIN
 FOREACH entry IN ARRAY ARRAY[
 'public.platform_root_review_merchant_operator(text,uuid,text,integer,text,jsonb)'::regprocedure,
 'public.platform_root_save_merchant_owner_permissions(text,uuid,text,integer,jsonb,jsonb)'::regprocedure
 ] LOOP
  SELECT pg_get_functiondef(entry) INTO STRICT d;
  IF length(d)-length(replace(d,anchor,''))<>length(anchor) THEN RAISE EXCEPTION 'DIRECT_AWARD_PERMISSION_CATALOG_DRIFT'; END IF;
  d:=replace(d,anchor,anchor||'''events.member360-direct-award'',');
  IF entry='public.platform_root_review_merchant_operator(text,uuid,text,integer,text,jsonb)'::regprocedure THEN
   g:='new_features';
  ELSE g:='features'; END IF;
  validation:=format('or %1$s->>split_part(a.value #>> %2$L,%3$L,1) is distinct from %4$L',g,'{}','.','true');
  IF length(d)-length(replace(d,validation,''))<>length(validation) THEN RAISE EXCEPTION 'DIRECT_AWARD_PERMISSION_VALIDATION_DRIFT'; END IF;
  d:=replace(d,validation,validation||format(E'
        or (a.value #>> %1$L = %2$L and %3$s->>''membership'' is distinct from ''true'')',
    '{}','events.member360-direct-award',g));
  EXECUTE d;
 END LOOP;
END $patch$;

CREATE FUNCTION platform_private.admin_scope_member_event_award(p_tenant uuid,p_actor text,p_issued_at timestamptz)
RETURNS platform_private.tenants LANGUAGE plpgsql VOLATILE SET search_path='' AS $scope$
DECLARE t platform_private.tenants; personal jsonb; grants jsonb; authorized boolean;
BEGIN
 SELECT * INTO t FROM platform_private.tenants WHERE id=p_tenant FOR UPDATE;
 IF NOT FOUND OR t.status<>'active' OR (t.expires_at IS NOT NULL AND t.expires_at<=clock_timestamp())
    OR t.runtime_schema IS DISTINCT FROM ('business_'||replace(t.id::text,'-',''))
    OR (t.features @> '{"membership":true,"events":true}'::jsonb) IS DISTINCT FROM TRUE
 THEN RAISE EXCEPTION 'BUSINESS_FORBIDDEN'; END IF;
 IF t.owner_line_user_id=p_actor THEN
  t:=platform_private.require_merchant_access(p_actor,t.id,p_issued_at);
  SELECT feature_grants,action_grants INTO personal,grants FROM platform_private.merchant_owner_permissions
   WHERE tenant_id=t.id AND owner_line_user_id=p_actor FOR SHARE;
 ELSE
  personal:=public.platform_operator_authorization(p_actor,t.id,p_issued_at);
  grants:=personal->'_actionGrants';
 END IF;
 IF (personal @> '{"membership":true,"events":true}'::jsonb) IS DISTINCT FROM TRUE
    OR (grants ? 'events.member360-direct-award') IS DISTINCT FROM TRUE
    OR (grants ? 'membership.records-scoped' AND NOT (grants ? 'membership.records'))
 THEN RAISE EXCEPTION 'OPERATOR_ACTION_FORBIDDEN'; END IF;
 EXECUTE format('SELECT true FROM %I.admins WHERE line_user_id=$1 AND status=''active'' AND role=''admin'' FOR SHARE',t.runtime_schema)
 INTO authorized USING p_actor;
 IF authorized IS DISTINCT FROM TRUE THEN RAISE EXCEPTION 'ADMIN_REQUIRED'; END IF;
 RETURN t;
END $scope$;
REVOKE ALL ON FUNCTION platform_private.admin_scope_member_event_award(uuid,text,timestamptz) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION platform_private.member_direct_event_award_catalog(t platform_private.tenants,p_expires timestamptz)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SET search_path='' AS $catalog$
DECLARE result jsonb; today date := (clock_timestamp() AT TIME ZONE 'Asia/Taipei')::date;
BEGIN
 EXECUTE format($list$
   SELECT jsonb_build_object('tickets',coalesce(jsonb_agg(
     jsonb_build_object('eventId',e.id,'title',e.title,'type',e.kind,'endsOn',e.ends_on)
     ORDER BY e.title,e.id),'[]'::jsonb))
   FROM (
     SELECT x.id,x.title,x.ends_on, CASE
       WHEN x.fixed_ticket_template_id IS NULL THEN x.ticket_type
       WHEN f.schedule_type='birthday_month' THEN 'birthday' ELSE 'fixed' END AS kind
     FROM %1$I.event_tickets x LEFT JOIN %1$I.fixed_ticket_templates f ON f.id=x.fixed_ticket_template_id
     WHERE x.status='active' AND x.deleted_at IS NULL
       AND (x.starts_on IS NULL OR x.starts_on<=$1) AND (x.ends_on IS NULL OR x.ends_on>=$1)
   ) e
   WHERE platform_private.activity_ticket_type_enabled($2,e.kind)
 $list$,t.runtime_schema) INTO result USING today,t.runtime_schema;
 IF p_expires<=clock_timestamp() THEN RAISE EXCEPTION 'WORKBENCH_SESSION_INVALID'; END IF;
 RETURN result;
END $catalog$;
REVOKE ALL ON FUNCTION platform_private.member_direct_event_award_catalog(platform_private.tenants,timestamptz) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION platform_private.member_direct_event_award(
 t platform_private.tenants,actor_id text,p_operation text,p_expires timestamptz,p_line_user_id text,p_event_id uuid,p_request_id uuid,p_notify_line boolean
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SET search_path='' AS $issue$
DECLARE notice_state text; prior platform_private.requests; payload_hash text; target record; event record; schedule_kind text; kind text;
 claim_ref text; saved jsonb; today date := (clock_timestamp() AT TIME ZONE 'Asia/Taipei')::date;
BEGIN
 IF p_line_user_id IS NULL OR p_line_user_id !~ '^U[0-9a-f]{32}$' OR p_event_id IS NULL OR p_request_id IS NULL
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));
 payload_hash:=encode(sha256(convert_to((CASE WHEN p_notify_line THEN jsonb_build_array(t.id,p_line_user_id,p_event_id,true)
   ELSE jsonb_build_array(t.id,p_line_user_id,p_event_id) END)::text,'UTF8')),'hex');
 SELECT * INTO prior FROM platform_private.requests WHERE request_id=p_request_id;
 IF p_expires<=clock_timestamp() THEN RAISE EXCEPTION 'WORKBENCH_SESSION_INVALID'; END IF;
 IF FOUND THEN
   IF prior.actor IS DISTINCT FROM actor_id OR prior.operation IS DISTINCT FROM p_operation
      OR prior.payload_hash IS DISTINCT FROM payload_hash THEN RAISE EXCEPTION 'PLATFORM_REQUEST_CONFLICT'; END IF;
   RETURN prior.result;
 END IF;
 -- Match redemption's member-first lock order.
 EXECUTE format('SELECT id,status,membership_status,is_test_account FROM %I.members WHERE line_user_id=$1 FOR UPDATE',t.runtime_schema)
   INTO target USING p_line_user_id;
 IF target.id IS NULL OR target.status<>'active' OR target.membership_status<>'active' OR target.is_test_account IS TRUE
 THEN RAISE EXCEPTION 'PLATFORM_MEMBER_NOT_FOUND'; END IF;
 EXECUTE format('SELECT * FROM %I.event_tickets WHERE id=$1 FOR UPDATE',t.runtime_schema)
  INTO event USING p_event_id;
 IF event.id IS NULL THEN RAISE EXCEPTION 'PLATFORM_DIRECT_EVENT_TICKET_NOT_FOUND'; END IF;
 IF event.status<>'active' OR event.deleted_at IS NOT NULL
    OR today<event.starts_on OR today>event.ends_on THEN RAISE EXCEPTION 'PLATFORM_DIRECT_EVENT_TICKET_CLOSED'; END IF;
 kind:=event.ticket_type;
 IF event.fixed_ticket_template_id IS NOT NULL THEN
   EXECUTE format('SELECT schedule_type FROM %I.fixed_ticket_templates WHERE id=$1',t.runtime_schema)
    INTO schedule_kind USING event.fixed_ticket_template_id;
   kind:=CASE WHEN schedule_kind='birthday_month' THEN 'birthday' ELSE 'fixed' END;
 END IF;
 IF NOT platform_private.activity_ticket_type_enabled(t.runtime_schema,kind)
 THEN RAISE EXCEPTION 'EVENT_TICKET_TYPE_DISABLED'; END IF;
 IF p_expires<=clock_timestamp() THEN RAISE EXCEPTION 'WORKBENCH_SESSION_INVALID'; END IF;
 -- The existing expiry trigger computes a relative deadline for this award.
 EXECUTE format($write$INSERT INTO %1$I.event_ticket_claims(
   claim_id,event_ticket_id,member_id,ticket_type,ticket_title,ticket_description,usage_method,usage_instructions,prizes,administrator_issued)
   VALUES(%1$I.new_public_id('EC'),$1,$2,$3,$4,$5,$6,$7,$8,true) RETURNING claim_id$write$,t.runtime_schema)
   INTO claim_ref USING event.id,target.id,event.ticket_type,event.title,event.description,event.usage_method,event.usage_instructions,event.prizes;
 EXECUTE format($audit$INSERT INTO %1$I.audit_logs(audit_id,actor_line_user_id,actor_role,action,target_type,target_id,result,detail)
   VALUES(%1$I.new_public_id('AUD'),$1,$5,'admin.member-event-tickets.issue','event_ticket_claim',$2,'success',
     jsonb_build_object('memberId',$3,'eventId',$4,'source','administrator'))$audit$,t.runtime_schema)
   USING actor_id,claim_ref,target.id,event.id,CASE WHEN p_operation='root_native_member_direct_event_ticket' THEN 'platform-root' ELSE 'admin' END;
 INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
   VALUES(actor_id,t.id,CASE WHEN p_operation='root_native_member_direct_event_ticket' THEN 'ROOT_NATIVE_MEMBER_DIRECT_EVENT_TICKET' ELSE 'MERCHANT_MEMBER_DIRECT_EVENT_TICKET' END,jsonb_build_object('claimId',claim_ref,'eventId',event.id));
 saved:=jsonb_build_object('claimId',claim_ref,'sourceLabel','管理員發放');
 IF p_notify_line THEN
  BEGIN
   EXECUTE format($notice$
    INSERT INTO %I.scheduled_grant_messages
      (schedule_id,request_id,member_id,line_user_id,scheduled_for,message_text,status,created_by)
    VALUES($1,$1,$2,$3,clock_timestamp(),$4,'pending','direct-event-award-automation')
    ON CONFLICT (request_id) DO NOTHING
   $notice$,t.runtime_schema) USING 'DIRECT-EVENT-AWARD-'||claim_ref,target.id,p_line_user_id,
     '你已收到管理員發放的活動票券「'||left(event.title,120)||'」。請到活動票券查看。';
   notice_state:='queued';
  EXCEPTION WHEN data_exception OR integrity_constraint_violation THEN
   notice_state:='unavailable';
   RAISE WARNING 'DIRECT_EVENT_AWARD_NOTICE_QUEUE_FAILED [%]',SQLSTATE;
  END;
  saved:=saved||jsonb_build_object('notification',notice_state);
 END IF;

 -- Only a new award wakes the existing event/admin refresh consumers.
 EXECUTE format($sync$
  INSERT INTO %I.realtime_events(scope,event_type)
  VALUES('event','admin.member-event-tickets.issue'),('admin','admin.member-event-tickets.issue')
 $sync$,t.runtime_schema);
 INSERT INTO platform_private.requests(request_id,actor,operation,payload_hash,result)
   VALUES(p_request_id,actor_id,p_operation,payload_hash,saved);
 RETURN saved;
END $issue$;
REVOKE ALL ON FUNCTION platform_private.member_direct_event_award(platform_private.tenants,text,text,timestamptz,text,uuid,uuid,boolean) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.platform_root_native_member_event_ticket_catalog(p_slug text,p_session_hash text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $root$
DECLARE a jsonb; t platform_private.tenants;
BEGIN
 a:=public.platform_root_merchant_workbench_session(p_slug,'admin',p_session_hash);
 SELECT * INTO STRICT t FROM platform_private.tenants WHERE id=(a->>'tenantId')::uuid;
 a:=platform_private.lock_root_native_workbench_session_target(p_slug,'admin',p_session_hash,t.id,t.runtime_schema);
 SELECT x.* INTO STRICT t FROM platform_private.tenants x WHERE x.id=t.id;
 IF (t.features @> '{"membership":true,"events":true}'::jsonb) IS DISTINCT FROM TRUE THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;
 RETURN platform_private.member_direct_event_award_catalog(t,(a->>'sessionExpiresAt')::timestamptz);
END $root$;

CREATE FUNCTION public.platform_root_native_member_direct_event_ticket(
 p_slug text,p_session_hash text,p_line_user_id text,p_event_id uuid,p_request_id uuid,p_notify_line boolean
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $root$
DECLARE a jsonb; t platform_private.tenants;
BEGIN
 IF p_line_user_id IS NULL OR p_line_user_id !~ '^U[0-9a-f]{32}$' OR p_event_id IS NULL OR p_request_id IS NULL
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 a:=public.platform_root_merchant_workbench_session(p_slug,'admin',p_session_hash);
 SELECT * INTO STRICT t FROM platform_private.tenants WHERE id=(a->>'tenantId')::uuid;
 a:=platform_private.lock_root_native_workbench_session_target(p_slug,'admin',p_session_hash,t.id,t.runtime_schema);
 SELECT x.* INTO STRICT t FROM platform_private.tenants x WHERE x.id=t.id;
 IF (t.features @> '{"membership":true,"events":true}'::jsonb) IS DISTINCT FROM TRUE THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;
 RETURN platform_private.member_direct_event_award(t,a->>'actor','root_native_member_direct_event_ticket',(a->>'sessionExpiresAt')::timestamptz,p_line_user_id,p_event_id,p_request_id,p_notify_line);
END $root$;

REVOKE ALL ON FUNCTION public.platform_root_native_member_direct_event_ticket(text,text,text,uuid,uuid,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_root_native_member_direct_event_ticket(text,text,text,uuid,uuid,boolean) TO service_role;

CREATE OR REPLACE FUNCTION public.platform_root_native_member_direct_event_ticket(
 p_slug text,p_session_hash text,p_line_user_id text,p_event_id uuid,p_request_id uuid
) RETURNS jsonb LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path='' AS $root$
 SELECT public.platform_root_native_member_direct_event_ticket(p_slug,p_session_hash,p_line_user_id,p_event_id,p_request_id,false)
$root$;

CREATE FUNCTION public.platform_merchant_member_event_ticket_catalog(p_tenant_id uuid,p_actor text,p_issued_at timestamptz)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE t platform_private.tenants;
BEGIN
 t:=platform_private.admin_scope_member_event_award(p_tenant_id,p_actor,p_issued_at);
 RETURN platform_private.member_direct_event_award_catalog(t,null);
END $fn$;

CREATE FUNCTION public.platform_merchant_member_direct_event_ticket(
 p_tenant_id uuid,p_actor text,p_issued_at timestamptz,p_line_user_id text,p_event_id uuid,p_request_id uuid,p_notify_line boolean DEFAULT false
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE t platform_private.tenants;
BEGIN
 t:=platform_private.admin_scope_member_event_award(p_tenant_id,p_actor,p_issued_at);
 RETURN platform_private.member_direct_event_award(t,p_actor,'merchant_member_direct_event_ticket',null,p_line_user_id,p_event_id,p_request_id,p_notify_line);
END $fn$;
REVOKE ALL ON FUNCTION public.platform_merchant_member_event_ticket_catalog(uuid,text,timestamptz),
 public.platform_merchant_member_direct_event_ticket(uuid,text,timestamptz,text,uuid,uuid,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_merchant_member_event_ticket_catalog(uuid,text,timestamptz),
 public.platform_merchant_member_direct_event_ticket(uuid,text,timestamptz,text,uuid,uuid,boolean) TO service_role;
-- An old worker must not claim the new job category during SQL-first rollout.
CREATE FUNCTION platform_private.install_direct_event_award_notice_claim(p_schema text)
RETURNS void LANGUAGE plpgsql SET search_path='' AS $installer$
BEGIN
 IF p_schema IS NULL OR p_schema !~ '^business_[a-f0-9]{32}$'
    OR NOT EXISTS(SELECT 1 FROM platform_private.tenants WHERE runtime_schema=p_schema)
 THEN RAISE EXCEPTION 'BUSINESS_SCHEMA_INVALID'; END IF;
 EXECUTE format($ddl$
  CREATE OR REPLACE FUNCTION %1$I.claim_due_grant_messages(p_limit integer,p_include_friend_coupon boolean,p_include_direct_event_award boolean)
  RETURNS SETOF %1$I.scheduled_grant_messages LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $claim$
  BEGIN
    UPDATE %1$I.scheduled_grant_messages
     SET status='pending',scheduled_for=now(),
      last_error=CASE WHEN last_error='' THEN 'dispatcher_timeout' ELSE last_error END,updated_at=now()
     WHERE status='sending' AND updated_at<now()-interval '10 minutes' AND attempt_count<3
      AND (p_include_friend_coupon IS TRUE OR created_by<>'friend-coupon-automation')
      AND (p_include_direct_event_award IS TRUE OR created_by<>'direct-event-award-automation');
    UPDATE %1$I.scheduled_grant_messages
     SET status='failed',last_error=CASE WHEN last_error='' THEN 'max_attempts_reached' ELSE last_error END,updated_at=now()
     WHERE status='sending' AND updated_at<now()-interval '10 minutes' AND attempt_count>=3
      AND (p_include_friend_coupon IS TRUE OR created_by<>'friend-coupon-automation')
      AND (p_include_direct_event_award IS TRUE OR created_by<>'direct-event-award-automation');
    RETURN QUERY WITH candidates AS (
      SELECT id FROM %1$I.scheduled_grant_messages
       WHERE status='pending' AND scheduled_for<=now()
        AND (p_include_friend_coupon IS TRUE OR created_by<>'friend-coupon-automation')
        AND (p_include_direct_event_award IS TRUE OR created_by<>'direct-event-award-automation')
       ORDER BY scheduled_for,created_at FOR UPDATE SKIP LOCKED
       LIMIT greatest(1,least(coalesce(p_limit,20),50))
    )
    UPDATE %1$I.scheduled_grant_messages msg
     SET status='sending',attempt_count=msg.attempt_count+1,updated_at=now()
     FROM candidates WHERE msg.id=candidates.id RETURNING msg.*;
  END $claim$;
  REVOKE ALL ON FUNCTION %1$I.claim_due_grant_messages(integer,boolean,boolean) FROM PUBLIC,anon,authenticated;
  GRANT EXECUTE ON FUNCTION %1$I.claim_due_grant_messages(integer,boolean,boolean) TO service_role;
  CREATE OR REPLACE FUNCTION %1$I.claim_due_grant_messages(p_limit integer,p_include_friend_coupon boolean)
  RETURNS SETOF %1$I.scheduled_grant_messages LANGUAGE sql SECURITY DEFINER SET search_path='' AS $compat$
    SELECT * FROM %1$I.claim_due_grant_messages(p_limit,p_include_friend_coupon,false)
  $compat$;
 $ddl$,p_schema);
END $installer$;
REVOKE ALL ON FUNCTION platform_private.install_direct_event_award_notice_claim(text) FROM PUBLIC,anon,authenticated,service_role;

DO $rollout$
DECLARE d text; t record; anchor constant text:=' $ddl$,p_schema,p_schema);';
BEGIN
 SELECT pg_get_functiondef('platform_private.install_member_friend_accept_rewards(text)'::regprocedure) INTO STRICT d;
 IF length(d)-length(replace(d,anchor,''))<>length(anchor)
 THEN RAISE EXCEPTION 'DIRECT_AWARD_NOTICE_PROVISIONING_DRIFT'; END IF;
 EXECUTE replace(d,anchor,anchor||E'
 PERFORM platform_private.install_direct_event_award_notice_claim(p_schema);');
 FOR t IN SELECT runtime_schema FROM platform_private.tenants WHERE runtime_schema ~ '^business_[a-f0-9]{32}$' LOOP
  IF to_regclass(format('%I.scheduled_grant_messages',t.runtime_schema)) IS NOT NULL
  THEN PERFORM platform_private.install_direct_event_award_notice_claim(t.runtime_schema); END IF;
 END LOOP;
END $rollout$;
NOTIFY pgrst,'reload schema';

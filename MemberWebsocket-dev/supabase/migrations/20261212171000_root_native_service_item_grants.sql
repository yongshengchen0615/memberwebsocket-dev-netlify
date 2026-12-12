-- Selected merchant only. Catalog fields match the existing service grant modal;
-- this is not the settings catalog, which may expose parked services.
CREATE FUNCTION public.platform_root_native_service_grant_catalog(p_slug text,p_session_hash text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE a jsonb; t platform_private.tenants; result jsonb;
BEGIN
 a:=public.platform_root_merchant_workbench_session(p_slug,'admin',p_session_hash);
 SELECT * INTO STRICT t FROM platform_private.tenants WHERE id=(a->>'tenantId')::uuid;
 a:=platform_private.lock_root_native_workbench_session_target(p_slug,'admin',p_session_hash,t.id,t.runtime_schema);
 SELECT x.* INTO STRICT t FROM platform_private.tenants x WHERE x.id=t.id;
 IF (t.features @> '{"membership":true,"points":true,"booking":true}'::jsonb) IS DISTINCT FROM true THEN
  RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED';
 END IF;
 EXECUTE format($catalog$SELECT jsonb_build_object('services',coalesce(jsonb_agg(jsonb_build_object(
    'serviceId',id,'title',title,'serviceType',service_type,'durationMinutes',duration_minutes,
    'countsTowardMembership',counts_toward_membership,'requiresCompanionService',requires_companion_service
    ) ORDER BY service_type,title,id),'[]'::jsonb))
   FROM %I.booking_services WHERE is_active AND deleted_at IS NULL$catalog$,t.runtime_schema) INTO result;
 IF (a->>'sessionExpiresAt')::timestamptz <= clock_timestamp() THEN RAISE EXCEPTION 'WORKBENCH_SESSION_INVALID'; END IF;
 RETURN result;
END $fn$;
REVOKE ALL ON FUNCTION public.platform_root_native_service_grant_catalog(text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_root_native_service_grant_catalog(text,text) TO service_role;

-- Private, tenant-qualified counterpart of the ordinary administrator preview formula.
-- It has no actor or membership authority; only the two guarded callers may use it.
create function platform_private.preview_root_service_grant(p_schema text,p_items jsonb)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  v_raw jsonb; v_service record; v_items jsonb := '[]';
  v_seen uuid[] := '{}'; v_quantity integer; v_minutes integer := 0; v_membership integer := 0;
  v_points jsonb; v_rules jsonb; v_main boolean := false; v_addon boolean := false;
begin
  if p_items is null or jsonb_typeof(p_items)<>'array' then raise exception 'INVALID_SERVICE_ITEMS'; end if;
  if jsonb_array_length(p_items)<1 or jsonb_array_length(p_items)>30 then raise exception 'INVALID_SERVICE_ITEMS'; end if;
  for v_raw in select value from jsonb_array_elements(p_items) loop
    if jsonb_typeof(v_raw)<>'object' or jsonb_typeof(v_raw->'quantity') is distinct from 'number'
      or coalesce(v_raw->>'quantity','') !~ '^[12]$'
      or coalesce(v_raw->>'serviceId','') !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' then raise exception 'INVALID_SERVICE_ITEMS'; end if;
    v_quantity := (v_raw->>'quantity')::integer;
    EXECUTE format('SELECT id,title,service_type,duration_minutes,counts_toward_membership,requires_companion_service,updated_at FROM %I.booking_services WHERE id=$1 AND is_active AND deleted_at IS NULL',p_schema)
      INTO v_service USING (v_raw->>'serviceId')::uuid;
    if v_service.id IS NULL or v_service.id=any(v_seen) then raise exception 'SERVICE_NOT_AVAILABLE'; end if;
    v_seen := array_append(v_seen,v_service.id);
    v_minutes := v_minutes + v_service.duration_minutes*v_quantity;
    if v_service.counts_toward_membership then v_membership := v_membership+v_service.duration_minutes*v_quantity; end if;
    v_main := v_main or not v_service.requires_companion_service;
    v_addon := v_addon or v_service.requires_companion_service;
    v_items := v_items || jsonb_build_array(jsonb_build_object(
      'serviceId',v_service.id,'title',v_service.title,'serviceType',v_service.service_type,
      'durationMinutes',v_service.duration_minutes,'quantity',v_quantity,
      'countsTowardMembership',v_service.counts_toward_membership,
      'requiresCompanionService',v_service.requires_companion_service,'updatedAt',v_service.updated_at
    ));
  end loop;
  if v_minutes<1 or v_minutes>1440 then raise exception 'INVALID_SERVICE_MINUTES'; end if;
  if v_addon and not v_main then raise exception 'SERVICE_COMPANION_REQUIRED'; end if;
  select coalesce(jsonb_agg(value order by value->>'serviceId'),'[]') into v_items from jsonb_array_elements(v_items);
  EXECUTE format($rewards$WITH minutes AS (
    select lower(btrim(value->>'serviceType')) as type_key,
      sum((value->>'durationMinutes')::integer*(value->>'quantity')::integer)::integer as minutes
    from jsonb_array_elements($1) where (value->>'countsTowardMembership')::boolean
    group by lower(btrim(value->>'serviceType'))
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'serviceType',t.name,'serviceTypeId',t.id,'minutes',m.minutes,'minutesPerPoint',r.minutes_per_point,
    'cardId',c.card_id,'cardTitle',c.title,'cardStatus',c.status,'expiryMode',c.expiry_mode,'expiresOn',c.expires_on,
    'amount',floor(m.minutes::numeric/r.minutes_per_point)::integer
  ) order by t.id,c.id),'[]')
  from minutes m join %1$I.booking_service_types t on lower(btrim(t.name))=m.type_key
  join %1$I.booking_service_type_rewards r on r.service_type_id=t.id
  join %1$I.point_cards c on c.id=r.point_card_id$rewards$,p_schema) INTO v_rules USING v_items;
  if exists(select 1 from jsonb_array_elements(v_rules) where (value->>'amount')::integer>0 and
    (value->>'cardStatus'<>'active' or (value->>'expiryMode'<>'unlimited' and (value->>'expiresOn')::date<(clock_timestamp() at time zone 'Asia/Taipei')::date))) then raise exception 'POINT_CARD_NOT_AVAILABLE'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('cardId',card_id,'cardTitle',title,'amount',amount) order by card_id),'[]') into v_points from (
    select value->>'cardId' card_id,min(value->>'cardTitle') title,sum((value->>'amount')::integer)::integer amount
    from jsonb_array_elements(v_rules) group by value->>'cardId' having sum((value->>'amount')::integer)>0
  ) q;
  if exists(select 1 from jsonb_array_elements(v_points) where (value->>'amount')::integer>100) then raise exception 'INVALID_POINT_AMOUNT'; end if;
  if v_membership=0 and jsonb_array_length(v_points)=0 then raise exception 'EMPTY_GRANT'; end if;
  return jsonb_build_object('items',v_items,'totalMinutes',v_minutes,'serviceMinutes',v_membership,'points',v_points,'rules',v_rules);
end;
$$;
REVOKE ALL ON FUNCTION platform_private.preview_root_service_grant(text,jsonb) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.platform_root_native_service_grant_preview(p_slug text,p_session_hash text,p_member text,p_items jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE a jsonb; t platform_private.tenants; member_ok boolean; result jsonb;
BEGIN
 IF p_member IS NULL OR p_member !~ '^U[0-9a-f]{32}$' THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 a:=public.platform_root_merchant_workbench_session(p_slug,'admin',p_session_hash);
 SELECT * INTO STRICT t FROM platform_private.tenants WHERE id=(a->>'tenantId')::uuid;
 a:=platform_private.lock_root_native_workbench_session_target(p_slug,'admin',p_session_hash,t.id,t.runtime_schema);
 SELECT x.* INTO STRICT t FROM platform_private.tenants x WHERE x.id=t.id;
 IF (t.features @> '{"membership":true,"points":true,"booking":true}'::jsonb) IS DISTINCT FROM true THEN
  RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED';
 END IF;
 EXECUTE format($member$SELECT EXISTS(SELECT 1 FROM %I.members
  WHERE line_user_id=$1 AND status='active' AND membership_status='active' AND is_test_account IS FALSE)$member$,t.runtime_schema)
  INTO member_ok USING p_member;
 IF NOT member_ok THEN RAISE EXCEPTION 'PLATFORM_MEMBER_NOT_FOUND'; END IF;
 result:=platform_private.preview_root_service_grant(t.runtime_schema,p_items);
 IF (a->>'sessionExpiresAt')::timestamptz <= clock_timestamp() THEN RAISE EXCEPTION 'WORKBENCH_SESSION_INVALID'; END IF;
 RETURN result;
END $fn$;
REVOKE ALL ON FUNCTION public.platform_root_native_service_grant_preview(text,text,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_root_native_service_grant_preview(text,text,text,jsonb) TO service_role;

CREATE FUNCTION public.platform_root_native_service_grant_add(
 p_slug text,p_session_hash text,p_member text,p_request_id uuid,p_items jsonb,p_expected_preview jsonb
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE
 a jsonb; t platform_private.tenants; prior platform_private.requests;
 actor_id text; payload_hash text; member_id uuid; result jsonb; preview jsonb; grant_points jsonb;
 grant_minutes integer; grant_request text; grant_note text; count_updated integer;
BEGIN
 IF p_member IS NULL OR p_member !~ '^U[0-9a-f]{32}$' OR p_request_id IS NULL
   OR jsonb_typeof(p_expected_preview) IS DISTINCT FROM 'object'
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 a:=public.platform_root_merchant_workbench_session(p_slug,'admin',p_session_hash);
 SELECT * INTO STRICT t FROM platform_private.tenants WHERE id=(a->>'tenantId')::uuid;
 a:=platform_private.lock_root_native_workbench_session_target(p_slug,'admin',p_session_hash,t.id,t.runtime_schema);
 SELECT x.* INTO STRICT t FROM platform_private.tenants x WHERE x.id=t.id;
 IF (t.features @> '{"membership":true,"points":true,"booking":true}'::jsonb) IS DISTINCT FROM true THEN
  RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED';
 END IF;
 actor_id:=a->>'actor';
 grant_request:='platform-root-service:'||p_request_id::text;
 payload_hash:=encode(sha256(convert_to(jsonb_build_array(t.id,p_member,p_items,p_expected_preview)::text,'UTF8')),'hex');
 PERFORM pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));
 SELECT * INTO prior FROM platform_private.requests WHERE request_id=p_request_id;
 IF (a->>'sessionExpiresAt')::timestamptz <= clock_timestamp() THEN RAISE EXCEPTION 'WORKBENCH_SESSION_INVALID'; END IF;
 IF FOUND THEN
  IF prior.actor IS DISTINCT FROM actor_id OR prior.operation IS DISTINCT FROM 'root_native_service_item_grant'
     OR prior.payload_hash IS DISTINCT FROM payload_hash THEN RAISE EXCEPTION 'PLATFORM_REQUEST_CONFLICT'; END IF;
  RETURN prior.result||jsonb_build_object('applied',false,'alreadyApplied',true);
 END IF;
 -- Match the legacy service grant's lock order and keep the calculation and
 -- award on one transaction. Re-read the selected member after acquiring locks.
 EXECUTE format('LOCK TABLE %1$I.booking_services,%1$I.booking_service_types,%1$I.booking_service_type_rewards,%1$I.point_cards IN SHARE MODE',t.runtime_schema);
 EXECUTE format($member$SELECT id FROM %I.members
  WHERE line_user_id=$1 AND status='active' AND membership_status='active' AND is_test_account IS FALSE FOR UPDATE$member$,t.runtime_schema)
  INTO member_id USING p_member;
 IF (a->>'sessionExpiresAt')::timestamptz <= clock_timestamp() THEN RAISE EXCEPTION 'WORKBENCH_SESSION_INVALID'; END IF;
 IF member_id IS NULL THEN RAISE EXCEPTION 'PLATFORM_MEMBER_NOT_FOUND'; END IF;
 preview:=platform_private.preview_root_service_grant(t.runtime_schema,p_items);
 IF preview IS DISTINCT FROM p_expected_preview THEN RAISE EXCEPTION 'SERVICE_GRANT_PREVIEW_STALE'; END IF;
 SELECT nullif(jsonb_agg(jsonb_build_object('cardId',value->>'cardId','amount',(value->>'amount')::integer)),'[]'::jsonb)
  INTO grant_points FROM jsonb_array_elements(preview->'points');
 grant_minutes:=nullif((preview->>'serviceMinutes')::integer,0);
 SELECT '依服務項目登記：'||string_agg(value->>'title'||' ×'||(value->>'quantity'),'、' ORDER BY value->>'serviceId')
  INTO grant_note FROM jsonb_array_elements(preview->'items');
 EXECUTE format('SELECT %I.grant_member_benefits($1,$2,$3,$4,$5,$6)',t.runtime_schema)
  INTO result USING actor_id,p_member,grant_request,grant_points,grant_minutes,grant_note;
 IF result->'applied' IS DISTINCT FROM 'true'::jsonb
   OR coalesce((result->>'pointGrantCount')::integer,0)<>coalesce(jsonb_array_length(grant_points),0)
   OR (result->'serviceGrantApplied' IS NOT DISTINCT FROM 'true'::jsonb)<>(grant_minutes IS NOT NULL)
 THEN RAISE EXCEPTION 'PLATFORM_REQUEST_CONFLICT'; END IF;
 EXECUTE format($audit$UPDATE %I.audit_logs SET actor_role='platform-root'
   WHERE actor_line_user_id=$1 AND action='admin.member-grants.add' AND target_id=$2 AND detail->>'requestId'=$3$audit$,t.runtime_schema)
  USING actor_id,p_member,grant_request;
 GET DIAGNOSTICS count_updated=ROW_COUNT;
 IF count_updated<>1 THEN RAISE EXCEPTION 'PLATFORM_REQUEST_CONFLICT'; END IF;
 EXECUTE format($audit$INSERT INTO %1$I.audit_logs(audit_id,actor_line_user_id,actor_role,action,target_type,target_id,result,detail)
   VALUES(%1$I.new_public_id('AUD'),$1,'platform-root','admin.service-grants.add','member',$2,'success',$3)$audit$,t.runtime_schema)
  USING actor_id,p_member,jsonb_build_object('requestId',p_request_id,'preview',preview);
 EXECUTE format('INSERT INTO %I.realtime_events(scope,event_type) VALUES(''all'',''admin.member-grants.add'')',t.runtime_schema);
 INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
  VALUES(actor_id,t.id,'ROOT_NATIVE_SERVICE_ITEM_GRANT',jsonb_build_object('memberId',member_id,'requestId',p_request_id));
 result:=jsonb_build_object('applied',true,'preview',preview,'requestId',p_request_id);
 INSERT INTO platform_private.requests(request_id,actor,operation,payload_hash,result)
  VALUES(p_request_id,actor_id,'root_native_service_item_grant',payload_hash,result);
 RETURN result;
END $fn$;
REVOKE ALL ON FUNCTION public.platform_root_native_service_grant_add(text,text,text,uuid,jsonb,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_root_native_service_grant_add(text,text,text,uuid,jsonb,jsonb) TO service_role;
NOTIFY pgrst,'reload schema';

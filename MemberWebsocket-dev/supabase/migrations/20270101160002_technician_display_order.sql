-- #499. Append at creation under the same write lock as a whole-roster reorder.
-- A missing order signals append. Keep explicitly numbered legacy calls compatible.
CREATE OR REPLACE FUNCTION platform_private.next_technician_order(t platform_private.tenants, parked boolean)
RETURNS integer LANGUAGE plpgsql SET search_path='' AS $function$
DECLARE last_order integer;
BEGIN
 IF t.runtime_schema IS DISTINCT FROM ('business_'||replace(t.id::text,'-',''))
 THEN RAISE EXCEPTION 'TECHNICIAN_UNAVAILABLE'; END IF;
 EXECUTE format('LOCK TABLE %I.booking_technicians IN SHARE ROW EXCLUSIVE MODE',t.runtime_schema);
 EXECUTE format('SELECT max(sort_order) FROM %I.booking_technicians WHERE removed_at IS NULL',t.runtime_schema) INTO last_order;
 IF parked THEN
  -- Drafts can extend the last slot. Neither compact nor version live rows here.
  SELECT greatest(last_order,max(d.sort_order+coalesce(d.append_rank,0))) INTO last_order
   FROM platform_private.root_technician_roster_drafts d WHERE d.tenant_id=t.id;
  RETURN greatest(last_order,-1)+1;
 END IF;
 IF last_order>=9999 THEN
  -- Legacy orders allowed 9999. Keep equal keys tied and their existing secondary order.
  EXECUTE format($sql$
   WITH ranked AS (
    SELECT id,(dense_rank() OVER (ORDER BY sort_order)-1)::int AS pos
    FROM %1$I.booking_technicians WHERE removed_at IS NULL
   ) UPDATE %1$I.booking_technicians k SET sort_order=r.pos,
      updated_at=greatest(clock_timestamp(),k.updated_at+interval '1 microsecond')
     FROM ranked r WHERE k.id=r.id AND k.sort_order IS DISTINCT FROM r.pos
  $sql$,t.runtime_schema);
  EXECUTE format('SELECT max(sort_order) FROM %I.booking_technicians WHERE removed_at IS NULL',t.runtime_schema) INTO last_order;
 END IF;
 IF last_order>=9999 THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
 RETURN greatest(last_order,-1)+1;
END $function$;
REVOKE ALL ON FUNCTION platform_private.next_technician_order(platform_private.tenants,boolean)
 FROM PUBLIC,anon,authenticated,service_role;
-- operator_technician_admin_impl is SECURITY INVOKER and called by service_role.
GRANT EXECUTE ON FUNCTION platform_private.next_technician_order(platform_private.tenants,boolean) TO service_role;

-- Installer for the root merchant catalog editor.
DO $catalog_append$
DECLARE fn regprocedure; src text; needle text; replacement text;
BEGIN
 FOR fn,needle,replacement IN SELECT * FROM (VALUES
  ('public.platform_root_merchant_technician_roster(text,text,timestamptz,uuid,timestamptz,uuid,text,jsonb)'::regprocedure,
    $old$OR jsonb_typeof(p_profile->'sortOrder') IS DISTINCT FROM 'number' OR (p_profile->>'sortOrder') !~ '^(0|[1-9][0-9]{0,3})$'$old$,
    $new$OR ((p_technician IS NOT NULL OR p_profile ? 'sortOrder') AND
       (jsonb_typeof(p_profile->'sortOrder') IS DISTINCT FROM 'number' OR (p_profile->>'sortOrder') !~ '^(0|[1-9][0-9]{0,3})$'))$new$),
  ('public.platform_root_merchant_technician_roster(text,text,timestamptz,uuid,timestamptz,uuid,text,jsonb)'::regprocedure,
    $old$IF p_technician IS NULL THEN
       EXECUTE format($i$INSERT INTO$old$,
    $new$IF p_technician IS NULL THEN
       IF NOT p_profile ? 'sortOrder' THEN
        p_profile:=p_profile||jsonb_build_object('sortOrder',platform_private.next_technician_order(t,false));
       END IF;
       EXECUTE format($i$INSERT INTO$new$)
 ) changes(fn,needle,replacement) LOOP
  src:=pg_get_functiondef(fn);
  IF strpos(src,replacement)>0 THEN CONTINUE; END IF;
  IF cardinality(string_to_array(src,needle))<>2 THEN RAISE EXCEPTION 'Unexpected technician source: %',fn; END IF;
  EXECUTE replace(src,needle,replacement);
 END LOOP;
END $catalog_append$;

-- Keep the existing 0..9999 profile contract. Only new profiles staged beyond
-- 9999 carry this private position. Editing a draft never rewrites its rank.
ALTER TABLE platform_private.root_technician_roster_drafts
 ADD COLUMN IF NOT EXISTS append_rank integer CHECK
  (append_rank IS NULL OR (append_rank>0 AND sort_order=9999 AND base_version IS NULL));

DO $draft_append$
DECLARE fn regprocedure; src text; needle text; replacement text;
BEGIN
 FOR fn,needle,replacement IN SELECT * FROM (VALUES
  ('platform_private.save_root_closed_technician_roster(platform_private.tenants,text,timestamptz,uuid,timestamptz,jsonb)'::regprocedure,
    $old$OR jsonb_typeof(profile->'sortOrder') IS DISTINCT FROM 'number' OR coalesce(profile->>'sortOrder','') !~ '^(0|[1-9][0-9]{0,3})$'$old$,
    $new$OR ((tech IS NOT NULL OR profile ? 'sortOrder') AND
      (jsonb_typeof(profile->'sortOrder') IS DISTINCT FROM 'number' OR coalesce(profile->>'sortOrder','') !~ '^(0|[1-9][0-9]{0,3})$'))$new$),
  ('platform_private.save_root_closed_technician_roster(platform_private.tenants,text,timestamptz,uuid,timestamptz,jsonb)'::regprocedure,
    $old$ELSE tech:=gen_random_uuid(); END IF;$old$,
    $new$ IF draft.append_rank IS NOT NULL THEN seq:=9999; END IF;
 ELSE tech:=gen_random_uuid(); seq:=coalesce(seq,platform_private.next_technician_order(t,true)); END IF;$new$),
  ('platform_private.save_root_closed_technician_roster(platform_private.tenants,text,timestamptz,uuid,timestamptz,jsonb)'::regprocedure,
    $old$sort_order,active,service_ids,actor)
  VALUES(t.id,tech,v,caption,gender,seq,enabled,allowed,actor)$old$,
    $new$sort_order,active,service_ids,actor,append_rank)
  VALUES(t.id,tech,v,caption,gender,least(seq,9999),enabled,allowed,actor,CASE WHEN seq>9999 THEN seq-9999 END)$new$),
  ('platform_private.root_technician_roster_draft_view(platform_private.root_technician_roster_drafts)'::regprocedure,
    $old$'pendingActivation',true)$old$,
    $new$'pendingActivation',true)
  || CASE WHEN d.append_rank IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('pendingOrdinal',d.append_rank) END$new$),
  ('public.platform_root_native_booking_settings(text,text,text,jsonb)'::regprocedure,
    $old$ORDER BY (value->>'sortOrder')::integer,value->>'name',value->>'technicianId'$old$,
    $new$ORDER BY (value->>'sortOrder')::integer,coalesce((value->>'pendingOrdinal')::integer,0),value->>'name',value->>'technicianId'$new$),
  -- Resolve all base_version checks before compacting the live roster. The
  -- activation trigger and the append run inside the same tenant transaction.
  ('platform_private.activate_root_technician_roster_drafts()'::regprocedure,
    $old$WHERE tenant_id=NEW.id ORDER BY technician_id LOOP$old$,
    $new$WHERE tenant_id=NEW.id ORDER BY append_rank NULLS FIRST,technician_id LOOP$new$),
  ('platform_private.activate_root_technician_roster_drafts()'::regprocedure,
    $old$IF d.base_version IS NULL THEN$old$,
    $new$IF d.base_version IS NULL THEN
    IF d.append_rank IS NOT NULL THEN d.sort_order:=platform_private.next_technician_order(NEW,false); END IF;$new$)
 ) changes(fn,needle,replacement) LOOP
  src:=pg_get_functiondef(fn);
  IF strpos(src,replacement)>0 THEN CONTINUE; END IF;
  IF cardinality(string_to_array(src,needle))<>2 THEN RAISE EXCEPTION 'Unexpected technician source: %',fn; END IF;
  EXECUTE replace(src,needle,replacement);
 END LOOP;
END $draft_append$;

-- An unchanged legacy gender is not an edit to identity, gender or service coverage.
-- Continue rejecting every insert and profile update without a valid gender.
DO $patch$
DECLARE fn regprocedure; src text; needle text; replacement text;
BEGIN
 FOR fn,needle,replacement IN SELECT * FROM (VALUES
  ('platform_private.require_booking_technician_gender()'::regprocedure,
    $old$if new.gender is null or new.gender not in ('male','female') then$old$,
    $new$if tg_op='UPDATE' and tg_table_schema like 'business\_%' and new.gender='unspecified'
     and new.sort_order is distinct from old.sort_order
     and (to_jsonb(new)-array['sort_order','updated_at']) = (to_jsonb(old)-array['sort_order','updated_at'])
    then return new; end if;
 if new.gender is null or new.gender not in ('male','female') then$new$),
  ('platform_private.operator_technician_admin_impl(text,uuid,timestamptz,text,jsonb,uuid)'::regprocedure,
    $old$roster_sort:=coalesce((p_body->>'sortOrder')::integer,0);$old$,
    $new$roster_sort:=coalesce((p_body->>'sortOrder')::integer,
    case when p_action='roster.create' then platform_private.next_technician_order(t,false) else 0 end);$new$),
  ('platform_private.root_native_technician_review_apply(platform_private.tenants,text,timestamptz,text,jsonb)'::regprocedure,
    $old$roster_sort:=coalesce((p_body->>'sortOrder')::integer,0);$old$,
    $new$roster_sort:=coalesce((p_body->>'sortOrder')::integer,
    case when p_action='roster.create' then platform_private.next_technician_order(t,false) else 0 end);$new$)
 ) changes(fn,needle,replacement) LOOP
  src:=pg_get_functiondef(fn);
  IF strpos(src,replacement)>0 THEN CONTINUE; END IF;
  IF cardinality(string_to_array(src,needle))<>2 THEN RAISE EXCEPTION 'Unexpected technician source: %',fn; END IF;
  EXECUTE replace(src,needle,replacement);
 END LOOP;
END $patch$;

-- The compact pairs contain an ID and its exact database version (including microseconds).
-- Visible tabs never define the extent of the transaction: all nonremoved rows must match.
CREATE OR REPLACE FUNCTION platform_private.apply_technician_order(
 t platform_private.tenants, actor_id text, input jsonb, session_deadline timestamptz
) RETURNS jsonb LANGUAGE plpgsql SET search_path='' AS $function$
DECLARE
 nonce uuid; request_hash text; operation_name text; prior platform_private.requests;
 expected jsonb:=input->'rows'; snapshot jsonb; result jsonb; matched boolean;
 identifier constant text:='^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$';
BEGIN
 IF t.status IS DISTINCT FROM 'active' OR t.features->'booking' IS DISTINCT FROM 'true'::jsonb
    OR t.features->'technician'='false'::jsonb OR t.runtime_schema IS DISTINCT FROM ('business_'||replace(t.id::text,'-',''))
 THEN RAISE EXCEPTION 'TECHNICIAN_UNAVAILABLE'; END IF;
 IF jsonb_typeof(input) IS DISTINCT FROM 'object' OR input-ARRAY['rows','requestId']<>'{}'::jsonb
    OR coalesce(input->>'requestId','') !~* identifier OR jsonb_typeof(expected) IS DISTINCT FROM 'array'
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 IF jsonb_array_length(expected) NOT BETWEEN 2 AND 1000
    OR EXISTS(SELECT FROM jsonb_array_elements(expected) e WHERE jsonb_typeof(e)<>'array') THEN
  RAISE EXCEPTION 'PLATFORM_INVALID_INPUT';
 END IF;
 IF EXISTS(SELECT FROM jsonb_array_elements(expected) e WHERE jsonb_array_length(e)<>2
    OR coalesce(e->>0,'') !~ identifier
    OR coalesce(e->>1,'') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]{1,6})?(Z|[+-][0-9]{2}:[0-9]{2})$')
    OR (SELECT count(DISTINCT e->>0) FROM jsonb_array_elements(expected) e)<>jsonb_array_length(expected)
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 nonce:=(input->>'requestId')::uuid;
 request_hash:=encode(sha256(convert_to(expected::text,'UTF8')),'hex');
 operation_name:='technician:reorder:'||t.id::text;
 PERFORM pg_advisory_xact_lock(hashtextextended(nonce::text,0));
 EXECUTE format('LOCK TABLE %I.booking_technicians IN SHARE ROW EXCLUSIVE MODE',t.runtime_schema);
 IF t.expires_at<=clock_timestamp() THEN RAISE EXCEPTION 'BUSINESS_FORBIDDEN'; END IF;
 IF session_deadline<=clock_timestamp() THEN RAISE EXCEPTION 'WORKBENCH_SESSION_INVALID'; END IF;
 SELECT * INTO prior FROM platform_private.requests WHERE request_id=nonce;
 IF FOUND THEN
  IF prior.actor IS DISTINCT FROM actor_id OR prior.operation IS DISTINCT FROM operation_name
     OR prior.payload_hash IS DISTINCT FROM request_hash THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
  -- A retried response must never roll a client back past a newer edit.
  SELECT jsonb_agg(jsonb_build_array(r->'technicianId',r->'updatedAt')) INTO expected
    FROM jsonb_array_elements(prior.result->'rows') r;
 END IF;
 BEGIN
  EXECUTE format($sql$
   SELECT NOT EXISTS (
    SELECT 1 FROM (SELECT id,updated_at FROM %I.booking_technicians WHERE removed_at IS NULL) k
    FULL JOIN jsonb_array_elements($1) e ON k.id=(e->>0)::uuid
    WHERE k.id IS NULL OR e IS NULL OR k.updated_at IS DISTINCT FROM (e->>1)::timestamptz
   )$sql$,t.runtime_schema) INTO matched USING expected;
 EXCEPTION WHEN invalid_datetime_format OR datetime_field_overflow OR invalid_time_zone_displacement_value
  THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT';
 END;
 IF matched IS DISTINCT FROM true THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
 IF prior.request_id IS NOT NULL THEN RETURN prior.result; END IF;
 EXECUTE format($sql$
  UPDATE %I.booking_technicians k SET sort_order=e.pos-1,
      updated_at=greatest(clock_timestamp(),k.updated_at+interval '1 microsecond')
    FROM jsonb_array_elements($1) WITH ORDINALITY e(pair,pos)
    WHERE k.id=(e.pair->>0)::uuid AND k.removed_at IS NULL AND k.sort_order IS DISTINCT FROM e.pos-1
 $sql$,t.runtime_schema) USING expected;
 EXECUTE format($sql$
  SELECT jsonb_agg(jsonb_build_object('technicianId',id,'updatedAt',updated_at,'sortOrder',sort_order) ORDER BY sort_order)
   FROM %I.booking_technicians WHERE removed_at IS NULL
 $sql$,t.runtime_schema) INTO snapshot;
 result:=jsonb_build_object('rows',snapshot);
 INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
  VALUES(actor_id,t.id,'TECHNICIAN_ORDER_SAVED',jsonb_build_object('count',jsonb_array_length(snapshot)));
 INSERT INTO platform_private.requests(request_id,actor,operation,payload_hash,result)
  VALUES(nonce,actor_id,operation_name,request_hash,result);
 RETURN result;
END $function$;
REVOKE ALL ON FUNCTION platform_private.apply_technician_order(platform_private.tenants,text,jsonb,timestamptz)
 FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.platform_admin_reorder_technicians(
 p_tenant_id uuid, p_actor text, p_issued_at timestamptz, p_grant_version integer, p_input jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
DECLARE t platform_private.tenants; authorization_data jsonb; v integer; allowed boolean;
BEGIN
 IF coalesce(p_actor,'') !~ '^U[0-9a-f]{32}$' OR p_issued_at IS NULL OR NOT isfinite(p_issued_at)
  OR p_issued_at>clock_timestamp()+interval '60 seconds' THEN RAISE EXCEPTION 'ADMIN_REQUIRED'; END IF;
 SELECT * INTO t FROM platform_private.tenants WHERE id=p_tenant_id FOR UPDATE;
 IF NOT FOUND OR t.runtime_schema IS DISTINCT FROM ('business_'||replace(t.id::text,'-',''))
    OR p_issued_at<=t.access_revoked_before THEN RAISE EXCEPTION 'BUSINESS_FORBIDDEN'; END IF;
 IF t.owner_line_user_id=p_actor THEN
  t:=platform_private.require_merchant_access(p_actor,t.id,p_issued_at);
  SELECT version INTO v FROM platform_private.merchant_owner_permissions
    WHERE tenant_id=t.id AND owner_line_user_id=p_actor FOR SHARE;
 ELSE
  PERFORM 1 FROM platform_private.applications ap JOIN platform_private.admin_qualifications q ON q.id=ap.qualification_id
    WHERE ap.tenant_id=t.id AND ap.applicant_line_user_id=t.owner_line_user_id
     AND ap.status='approved' AND q.status='approved' FOR SHARE OF ap,q;
  IF NOT FOUND THEN RAISE EXCEPTION 'BUSINESS_FORBIDDEN'; END IF;
  PERFORM 1 FROM platform_private.merchant_admin_grants WHERE tenant_id=t.id AND login_line_user_id=p_actor FOR SHARE;
  authorization_data:=public.platform_operator_authorization(p_actor,t.id,p_issued_at);
  v:=(authorization_data->>'_grantVersion')::integer;
  IF v IS NULL OR authorization_data->'booking' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'BUSINESS_FORBIDDEN'; END IF;
 END IF;
 IF p_grant_version IS DISTINCT FROM v THEN RAISE EXCEPTION 'BUSINESS_FORBIDDEN'; END IF;
 PERFORM platform_private.require_operator_action(p_actor,t.id,p_issued_at,'booking.roster');
 EXECUTE format('SELECT true FROM %I.admins WHERE line_user_id=$1 AND role=''admin'' AND status=''active'' FOR SHARE',t.runtime_schema)
   INTO allowed USING p_actor;
 IF allowed IS DISTINCT FROM true THEN RAISE EXCEPTION 'ADMIN_REQUIRED'; END IF;
 RETURN platform_private.apply_technician_order(t,p_actor,p_input,NULL);
END $function$;

CREATE OR REPLACE FUNCTION public.platform_root_reorder_technicians(p_slug text,p_session_hash text,p_input jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
DECLARE a jsonb; t platform_private.tenants;
BEGIN
 a:=public.platform_root_merchant_workbench_session(p_slug,'admin',p_session_hash);
 SELECT * INTO STRICT t FROM platform_private.tenants WHERE id=(a->>'tenantId')::uuid;
 PERFORM platform_private.booking_price_authority_lock();
 a:=platform_private.lock_root_native_workbench_session_target(p_slug,'admin',p_session_hash,t.id,t.runtime_schema);
 SELECT * INTO STRICT t FROM platform_private.tenants WHERE id=t.id;
 RETURN platform_private.apply_technician_order(t,a->>'actor',p_input,(a->>'sessionExpiresAt')::timestamptz);
END $function$;
REVOKE ALL ON FUNCTION public.platform_admin_reorder_technicians(uuid,text,timestamptz,integer,jsonb),
 public.platform_root_reorder_technicians(text,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_admin_reorder_technicians(uuid,text,timestamptz,integer,jsonb),
 public.platform_root_reorder_technicians(text,text,jsonb) TO service_role;

-- Exact root-scoped operations used by the original points/settings editor.
-- Its response is projected by the same JS mapper as the merchant workspace.
CREATE FUNCTION public.platform_root_native_admin_points(p_slug text,p_session_hash text,p_action text,p_input jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE a jsonb; t platform_private.tenants; actor text; issued timestamptz; profile text; v jsonb;
 id text; expected timestamptz; copied_id text; row_id uuid; orders jsonb; version_at timestamptz;
 cards jsonb; tickets jsonb; rewards jsonb; services jsonb:='[]'; changed jsonb:='{}';
 active_source jsonb; new_template uuid; new_card uuid; reward record; blocked boolean; prior platform_private.requests;
 request_key uuid; hash text; kind text;
BEGIN
 IF p_action IS NULL OR p_action NOT IN ('admin.pointcards.list','admin.pointcards.save','admin.pointcards.archive',
  'admin.pointcards.reorder','admin.pointcards.delete','admin.tickets.save','admin.tickets.delete','admin.settings.copy')
  OR jsonb_typeof(p_input) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 a:=public.platform_root_merchant_workbench_session(p_slug,'admin',p_session_hash);
 SELECT * INTO STRICT t FROM platform_private.tenants tenant WHERE tenant.id=(a->>'tenantId')::uuid;
 profile:=t.runtime_schema;
 IF p_action<>'admin.pointcards.list' THEN
  PERFORM platform_private.booking_price_authority_lock();
  a:=platform_private.lock_root_native_workbench_session_target(p_slug,'admin',p_session_hash,t.id,profile);
  SELECT * INTO STRICT t FROM platform_private.tenants tenant WHERE tenant.id=t.id;
 END IF;
 IF t.features->'points' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;
 actor:=a->>'actor'; issued:=(a->>'issuedAt')::timestamptz;
 id:=p_input->>'id';
 expected:=(p_input->>'expectedUpdatedAt')::timestamptz;
 IF p_action='admin.pointcards.save' THEN
  IF jsonb_typeof(p_input->'definition') IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
  v:=public.platform_root_merchant_point_cards(actor,p_slug,issued,id,expected,
    (p_input->>'requestId')::uuid,p_input->>'payloadHash',p_input->'definition');
  changed:=jsonb_build_object('cardId',v->'id');
 ELSIF p_action='admin.tickets.save' THEN
  IF jsonb_typeof(p_input->'definition') IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
  v:=public.platform_root_merchant_point_ticket_templates(actor,p_slug,issued,id,expected,
    (p_input->>'requestId')::uuid,p_input->>'payloadHash',p_input->'definition');
  changed:=jsonb_build_object('ticketTemplateId',v->'id');
 ELSIF p_action IN ('admin.pointcards.archive','admin.pointcards.delete') THEN
  EXECUTE format('SELECT pc.id,pc.updated_at FROM %I.point_cards pc WHERE pc.card_id=$1 FOR UPDATE',profile)
    INTO row_id,version_at USING id;
  IF row_id IS NULL THEN RAISE EXCEPTION 'POINT_CARD_NOT_FOUND'; END IF;
  IF expected IS DISTINCT FROM version_at THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
  IF p_action='admin.pointcards.archive' THEN
   EXECUTE format('UPDATE %I.point_cards SET status=''archived'',updated_by=$1,updated_at=clock_timestamp()
     WHERE id=$2',profile) USING actor,row_id;
   changed:=jsonb_build_object('cardId',id);
  ELSE
   -- Only unused configuration is removable here. Do not use a cascading
   -- cleanup function to delete a member's points or issued-ticket history.
   EXECUTE format('SELECT EXISTS(SELECT 1 FROM %1$I.point_entries WHERE point_card_id=$1)
      OR EXISTS(SELECT 1 FROM %1$I.point_balances WHERE point_card_id=$1)
      OR EXISTS(SELECT 1 FROM %1$I.point_tickets WHERE point_card_id=$1)
      OR EXISTS(SELECT 1 FROM %1$I.point_transfers WHERE point_card_id=$1)',profile) INTO blocked USING row_id;
   IF blocked THEN RAISE EXCEPTION 'WORKBENCH_POINT_CARD_HISTORY'; END IF;
   EXECUTE format('SELECT EXISTS(SELECT 1 FROM %I.booking_service_type_rewards WHERE point_card_id=$1)',profile)
     INTO blocked USING row_id;
   IF blocked THEN RAISE EXCEPTION 'WORKBENCH_POINT_CARD_IN_USE'; END IF;
   EXECUTE format('DELETE FROM %I.point_cards WHERE id=$1',profile) USING row_id;
   changed:=jsonb_build_object('deleted',true,'cardId',id);
  END IF;
 ELSIF p_action='admin.tickets.delete' THEN
  EXECUTE format('SELECT %I.delete_point_ticket_template($1,$2,$3)',profile)
    INTO changed USING actor,id,p_input->>'expectedUpdatedAt';
 ELSIF p_action='admin.pointcards.reorder' THEN
  orders:=p_input->'cardOrders';
  IF jsonb_typeof(orders) IS DISTINCT FROM 'array' OR jsonb_array_length(orders) NOT BETWEEN 1 AND 200
    OR EXISTS (SELECT 1 FROM jsonb_array_elements(orders) o WHERE
     jsonb_typeof(o) IS DISTINCT FROM 'object' OR o->>'cardId' IS NULL OR o->>'expectedUpdatedAt' IS NULL
     OR jsonb_typeof(o->'sortOrder') IS DISTINCT FROM 'number'
     OR o->>'sortOrder' !~ '^(0|[1-9][0-9]{0,2})$')
    OR (SELECT count(DISTINCT o->>'cardId') FROM jsonb_array_elements(orders) o)<>jsonb_array_length(orders)
  THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
  EXECUTE format('SELECT %I.reorder_point_cards($1,$2)',profile) USING actor,orders;
 ELSIF p_action='admin.settings.copy' THEN
  kind:=p_input->>'kind';
  IF kind IS NULL OR kind NOT IN ('card','ticket') OR char_length(btrim(coalesce(p_input->>'title',''))) NOT BETWEEN 1 AND 100
    OR p_input->>'requestId' IS NULL OR coalesce(p_input->>'payloadHash','') !~ '^[a-f0-9]{64}$'
   THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
  request_key:=(p_input->>'requestId')::uuid;
  hash:=encode(sha256(convert_to(t.id::text||':'||(p_input->>'payloadHash'),'UTF8')),'hex');
  PERFORM pg_advisory_xact_lock(hashtextextended(request_key::text,0));
  SELECT * INTO prior FROM platform_private.requests WHERE request_id=request_key;
  IF FOUND THEN
   IF prior.actor IS DISTINCT FROM actor OR prior.operation IS DISTINCT FROM 'native_root_points_copy'
      OR prior.payload_hash IS DISTINCT FROM hash THEN RAISE EXCEPTION 'PLATFORM_REQUEST_CONFLICT'; END IF;
   RETURN prior.result;
  END IF;
  IF kind='card' THEN
   EXECUTE format('SELECT to_jsonb(pc) FROM %I.point_cards pc WHERE pc.card_id=$1 FOR SHARE',profile)
     INTO active_source USING id;
   IF active_source IS NULL THEN RAISE EXCEPTION 'POINT_CARD_NOT_FOUND'; END IF;
   row_id:=(active_source->>'id')::uuid;
   IF t.entitlements->'pointLotteryEnabled'='false'::jsonb THEN
    EXECUTE format('SELECT EXISTS(SELECT 1 FROM %1$I.point_card_rewards r JOIN %1$I.ticket_templates tt ON tt.id=r.ticket_template_id
      WHERE r.point_card_id=$1 AND tt.ticket_type=''lottery'')',profile) INTO blocked USING row_id;
    IF blocked THEN RAISE EXCEPTION 'PLATFORM_LOTTERY_DISABLED'; END IF;
   END IF;
   EXECUTE format('SELECT %I.new_public_id(''PC'')',profile) INTO copied_id;
   new_card:=gen_random_uuid();
   EXECUTE format($copy_card$
    INSERT INTO %1$I.point_cards SELECT (jsonb_populate_record(NULL::%1$I.point_cards,$1||jsonb_build_object(
     'id',$2,'card_id',$3,'title',$4,'status','draft','created_by',$5,'updated_by',$5,'created_at',now(),'updated_at',now()))).*
   $copy_card$,profile) USING active_source,new_card,copied_id,btrim(p_input->>'title'),actor;
   FOR reward IN EXECUTE format('SELECT to_jsonb(r) AS config,to_jsonb(tt) AS template
      FROM %1$I.point_card_rewards r JOIN %1$I.ticket_templates tt ON tt.id=r.ticket_template_id
      WHERE r.point_card_id=$1 ORDER BY r.threshold_stamps FOR SHARE OF r,tt',profile) USING row_id LOOP
    new_template:=gen_random_uuid();
    EXECUTE format($copy_child$
     INSERT INTO %1$I.ticket_templates SELECT (jsonb_populate_record(NULL::%1$I.ticket_templates,$1||jsonb_build_object(
      'id',$2,'ticket_template_id',%1$I.new_public_id('TT'),'status','draft','created_by',$3,'updated_by',$3,'created_at',now(),'updated_at',now()))).*
    $copy_child$,profile) USING reward.template,new_template,actor;
    EXECUTE format($copy_reward$
     INSERT INTO %1$I.point_card_rewards SELECT (jsonb_populate_record(NULL::%1$I.point_card_rewards,$1||jsonb_build_object(
      'id',gen_random_uuid(),'reward_id',%1$I.new_public_id('RW'),'point_card_id',$2,'ticket_template_id',$3,'created_at',now(),'updated_at',now()))).*
    $copy_reward$,profile) USING reward.config,new_card,new_template;
   END LOOP;
  ELSE
   EXECUTE format('SELECT to_jsonb(tt) FROM %I.ticket_templates tt WHERE tt.ticket_template_id=$1 FOR SHARE',profile)
     INTO active_source USING id;
   IF active_source IS NULL THEN RAISE EXCEPTION 'TICKET_TEMPLATE_DELETE_NOT_FOUND'; END IF;
   IF active_source->>'ticket_type'='lottery' AND t.entitlements->'pointLotteryEnabled'='false'::jsonb
    THEN RAISE EXCEPTION 'PLATFORM_LOTTERY_DISABLED'; END IF;
   EXECUTE format('SELECT %I.new_public_id(''TT'')',profile) INTO copied_id;
   EXECUTE format($copy_ticket$
    INSERT INTO %1$I.ticket_templates SELECT (jsonb_populate_record(NULL::%1$I.ticket_templates,$1||jsonb_build_object(
     'id',gen_random_uuid(),'ticket_template_id',$2,'title',$3,'status','draft',
     'created_by',$4,'updated_by',$4,'created_at',now(),'updated_at',now()))).*
   $copy_ticket$,profile) USING active_source,copied_id,btrim(p_input->>'title'),actor;
  END IF;
  changed:=jsonb_build_object('kind',kind,'publicId',copied_id,'status','draft');
  INSERT INTO platform_private.requests(request_id,actor,operation,payload_hash,result)
   VALUES(request_key,actor,'native_root_points_copy',hash,changed);
 END IF;
 IF p_action IN ('admin.pointcards.archive','admin.pointcards.delete','admin.pointcards.reorder','admin.tickets.delete','admin.settings.copy') THEN
  INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
    VALUES(actor,t.id,'ROOT_NATIVE_POINTS_EDIT',jsonb_build_object('action',p_action,'id',id,'kind',kind,'result',changed));
  EXECUTE format('INSERT INTO %I.realtime_events(scope,event_type) VALUES (''points'',$1),(''admin'',$1)',profile) USING p_action;
 END IF;
 IF p_action IN ('admin.pointcards.delete','admin.tickets.delete','admin.settings.copy') THEN RETURN changed; END IF;

 EXECUTE format($projection$
  SELECT coalesce((SELECT jsonb_agg(to_jsonb(c) ORDER BY c.sort_order,c.created_at,c.id) FROM
   (SELECT id,card_id,title,description,status,accent,style_key,expiry_mode,expires_on,sort_order,usage_method,usage_instructions,
    benefit_description,created_at,updated_at FROM %1$I.point_cards) c),'[]'),
   coalesce((SELECT jsonb_agg(to_jsonb(tt) ORDER BY tt.created_at DESC,tt.id) FROM
   (SELECT id,ticket_template_id,title,ticket_type,description,usage_method,usage_instructions,prizes,status,
    requires_location,redemption_locations,created_at,updated_at FROM %1$I.ticket_templates) tt),'[]'),
   coalesce((SELECT jsonb_agg(to_jsonb(r) ORDER BY r.threshold_stamps,r.id) FROM
   (SELECT id,reward_id,point_card_id,ticket_template_id,threshold_stamps,required_service_ids,
     required_service_match_mode,required_service_groups,updated_at FROM %1$I.point_card_rewards) r),'[]')
 $projection$,profile) INTO cards,tickets,rewards;
 IF t.features->'booking'='true'::jsonb THEN
  EXECUTE format($catalog$
   SELECT coalesce(jsonb_agg(jsonb_build_object('serviceId',id,'title',title,'serviceType',service_type,'isActive',is_active)
     ORDER BY created_at,id),'[]') FROM %I.booking_services WHERE deleted_at IS NULL
     AND id<>'00000000-0000-4000-8000-000000000010'::uuid
  $catalog$,profile) INTO services;
 END IF;
 RETURN changed||jsonb_build_object('cardRows',cards,'templateRows',tickets,'rewardRows',rewards,'bookingServices',services);
EXCEPTION WHEN raise_exception THEN
 IF SQLERRM='CONFLICT' THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
 RAISE;
END $fn$;
REVOKE ALL ON FUNCTION public.platform_root_native_admin_points(text,text,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_root_native_admin_points(text,text,text,jsonb) TO service_role;
NOTIFY pgrst,'reload schema';

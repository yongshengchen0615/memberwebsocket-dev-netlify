-- Change only the label within existing time-detail lines. Store-service
-- names come from the booking item's saved title, never the current catalog.
CREATE FUNCTION platform_private.patch_store_service_notice(p_target regprocedure)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $patch$
DECLARE d text; n text; f text; a text; replacement text; expected int;
BEGIN
 SELECT p.proname,s.nspname,pg_get_functiondef(p.oid) INTO STRICT f,n,d
 FROM pg_proc p JOIN pg_namespace s ON s.oid=p.pronamespace WHERE p.oid=p_target;
 IF NOT ((n='booking_notifications' AND f='enqueue')
      OR (n='public' AND f='platform_frontdesk_request')
      OR (n='platform_private' AND f IN ('execute_shared_frontdesk_booking','execute_source_frontdesk_booking'))
      OR (n~'^business_[0-9a-f]{32}$' AND f='notice_enqueue'
          AND EXISTS(SELECT 1 FROM platform_private.tenants WHERE runtime_schema=n)))
 THEN RAISE EXCEPTION 'BOOKING_STORE_NOTICE_SCHEMA_INVALID'; END IF;
 -- Provisioning can run more than once. Only accept a complete prior patch.
 IF position('含店內服務 ' IN d)=0 AND position('store_service_name text' IN d)>0
  AND position('booking_store_service_display_name(max(bi.service_title))' IN d)>0 THEN RETURN; END IF;
 IF f IN ('notice_enqueue','enqueue') THEN
  FOR a,replacement,expected IN VALUES
   ($old$store_service_minutes integer := 0;$old$,$new$store_service_minutes integer := 0;
  store_service_name text;$new$,1),
   ($old$), 0)::integer
    into store_service_minutes$old$,$new$), 0)::integer, platform_private.booking_store_service_display_name(max(bi.service_title))
    into store_service_minutes,store_service_name$new$,1),
   ($old$'（含店內服務 ' || store_service_minutes::text$old$,
    $new$'（含' || store_service_name || ' ' || store_service_minutes::text$new$,2)
  LOOP
   IF length(d)-length(replace(d,a,''))<>expected*length(a) THEN
    RAISE EXCEPTION 'BOOKING_STORE_NOTICE_CONTRACT_CHANGED: %',f;
   END IF;
   d:=replace(d,a,replacement);
  END LOOP;
 ELSE
  FOR a,replacement IN VALUES
   ($old$store_service_minutes integer;$old$,$new$store_service_minutes integer;store_service_name text;$new$),
   ($old$select coalesce(sum(bi.unit_duration_minutes * greatest(coalesce(bi.quantity,1),1)),0)::integer$old$,
    $new$select coalesce(sum(bi.unit_duration_minutes * greatest(coalesce(bi.quantity,1),1)),0)::integer,
       platform_private.booking_store_service_display_name(max(bi.service_title))$new$),
   ($old$into store_service_minutes using bid;$old$,$new$into store_service_minutes,store_service_name using bid;$new$),
   ($old$'（含店內服務 '||$2::text$old$,$new$'（含'||$3||' '||$2::text$new$),
   ($old$using bid,store_service_minutes;$old$,$new$using bid,store_service_minutes,store_service_name;$new$),
   ($old$'（含店內服務 '||store_service_minutes::text$old$,
    $new$'（含'||store_service_name||' '||store_service_minutes::text$new$)
  LOOP
   IF length(d)-length(replace(d,a,''))<>length(a) THEN
    RAISE EXCEPTION 'BOOKING_STORE_NOTICE_CONTRACT_CHANGED: %',f;
   END IF;
   d:=replace(d,a,replacement);
  END LOOP;
 END IF;
 EXECUTE d;
END;
$patch$;
REVOKE ALL ON FUNCTION platform_private.patch_store_service_notice(regprocedure) FROM PUBLIC,anon,authenticated,service_role;

-- Rejection cards already hide preparation entries. Filter by the fixed
-- service identity here so a renamed preparation entry cannot reappear.
CREATE FUNCTION platform_private.frontdesk_rejection_store_filtered_json(p_schema text,p_id uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path='' AS $fn$
DECLARE result jsonb; allowed jsonb;
 store_id constant uuid:='00000000-0000-4000-8000-000000000010';
BEGIN
 result:=platform_private.frontdesk_booking_json(p_schema,p_id);
 IF result IS NULL THEN RETURN NULL; END IF;
 EXECUTE format($query$
  SELECT jsonb_build_object(
   'services',(SELECT coalesce(jsonb_agg(
      jsonb_build_object('title',i.service_title,'quantity',i.quantity) ORDER BY i.created_at,i.id),'[]'::jsonb)
     FROM %1$I.booking_items i WHERE i.booking_id=$1 AND i.service_id<>$3),
   'participants',(SELECT coalesce(jsonb_agg(jsonb_set(person.data,'{services}',(
       SELECT coalesce(jsonb_agg(
         jsonb_build_object('title',i.service_title,'quantity',i.quantity) ORDER BY i.created_at,i.id),'[]'::jsonb)
        FROM %1$I.booking_participant_items i JOIN %1$I.booking_participants person_row ON person_row.id=i.participant_id
        WHERE person_row.booking_id=$1 AND person_row.position=(person.data->>'position')::integer AND i.service_id<>$3
     )) ORDER BY person.ord),'[]'::jsonb)
    FROM jsonb_array_elements(coalesce($2->'participants','[]'::jsonb)) WITH ORDINALITY person(data,ord)))
 $query$,p_schema) INTO allowed USING p_id,result,store_id;
 RETURN result||allowed;
END;
$fn$;
REVOKE ALL ON FUNCTION platform_private.frontdesk_rejection_store_filtered_json(text,uuid) FROM PUBLIC,anon,authenticated,service_role;

-- Install the verified functions on live schemas only. No outbox row is
-- rewritten or requeued, and authorization/notification routing stays put.
DO $install$
DECLARE s text; d text;
 old_text constant text:='platform_private.frontdesk_booking_json(v_schema,';
BEGIN
 d:=pg_get_functiondef('platform_private.append_booking_rejection_notice()'::regprocedure);
 IF length(d)-length(replace(d,old_text,''))<>2*length(old_text) THEN
  RAISE EXCEPTION 'BOOKING_STORE_REJECTION_CONTRACT_CHANGED';
 END IF;
 EXECUTE replace(d,old_text,'platform_private.frontdesk_rejection_store_filtered_json(v_schema,');
 PERFORM platform_private.patch_store_service_notice('booking_notifications.enqueue()'::regprocedure);
 PERFORM platform_private.patch_store_service_notice('public.platform_frontdesk_request(uuid,text,text,timestamptz,text,jsonb)'::regprocedure);
 PERFORM platform_private.patch_store_service_notice('platform_private.execute_shared_frontdesk_booking(uuid,text,text,timestamptz,text,jsonb)'::regprocedure);
 PERFORM platform_private.patch_store_service_notice('platform_private.execute_source_frontdesk_booking(uuid,uuid,text,text,timestamptz,text,jsonb)'::regprocedure);
 FOR s IN SELECT runtime_schema FROM platform_private.tenants WHERE runtime_schema IS NOT NULL LOOP
  PERFORM platform_private.patch_store_service_notice(format('%I.notice_enqueue()',s)::regprocedure);
 END LOOP;
END;
$install$;

ALTER FUNCTION public.platform_provision_business(uuid) RENAME TO platform_provision_before_store_service_notice_name;
REVOKE ALL ON FUNCTION public.platform_provision_before_store_service_notice_name(uuid) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.platform_provision_business(p_tenant_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE s text;
BEGIN
 PERFORM public.platform_provision_before_store_service_notice_name(p_tenant_id);
 SELECT runtime_schema INTO STRICT s FROM platform_private.tenants WHERE id=p_tenant_id;
 PERFORM platform_private.patch_store_service_notice(format('%I.notice_enqueue()',s)::regprocedure);
END;
$fn$;
REVOKE ALL ON FUNCTION public.platform_provision_business(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_provision_business(uuid) TO service_role;
NOTIFY pgrst,'reload schema';

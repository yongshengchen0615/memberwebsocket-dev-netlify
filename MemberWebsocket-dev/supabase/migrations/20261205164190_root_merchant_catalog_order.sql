-- Reorder only a complete current snapshot of the selected merchant's catalog.
CREATE FUNCTION public.platform_root_merchant_catalog_order(
 p_actor text,p_slug text,p_issued_at timestamptz,p_catalog text,p_order jsonb
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE t platform_private.tenants; table_name text; key_col text; n int; have int; stale boolean; entry jsonb;
 expected_ids text[]:='{}'; expected_versions timestamptz[]:='{}'; asof timestamptz; id_value text;
BEGIN
 IF p_catalog IS NULL OR p_catalog NOT IN ('booking-types','point-cards') OR jsonb_typeof(p_order) IS DISTINCT FROM 'array'
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 n:=jsonb_array_length(p_order);
 IF n NOT BETWEEN 1 AND 1001 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 PERFORM platform_private.booking_price_authority_lock();
 t:=platform_private.require_root_merchant_settings_target(p_actor,p_slug,p_issued_at);
 IF (p_catalog='booking-types' AND t.features->'booking' IS DISTINCT FROM 'true'::jsonb)
    OR (p_catalog='point-cards' AND t.features->'points' IS DISTINCT FROM 'true'::jsonb)
 THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;
 table_name:=CASE p_catalog WHEN 'booking-types' THEN 'booking_service_types' ELSE 'point_cards' END;
 key_col:=CASE p_catalog WHEN 'booking-types' THEN 'id' ELSE 'card_id' END;
 FOR entry IN SELECT value FROM jsonb_array_elements(p_order) LOOP
    IF jsonb_typeof(entry) IS DISTINCT FROM 'object' OR entry - ARRAY['id','updatedAt']<>'{}'::jsonb
       OR jsonb_typeof(entry->'id') IS DISTINCT FROM 'string' OR jsonb_typeof(entry->'updatedAt') IS DISTINCT FROM 'string'
       OR entry->>'id' !~ '^[A-Za-z0-9_-]{1,120}$'
       OR length(entry->>'updatedAt')>40 OR entry->>'updatedAt' !~ '^\d{4}-\d{2}-\d{2}T'
    THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
    id_value:=entry->>'id';
    IF id_value=ANY(expected_ids) THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
    BEGIN asof:=(entry->>'updatedAt')::timestamptz;
    EXCEPTION WHEN invalid_datetime_format OR datetime_field_overflow THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END;
    expected_ids:=array_append(expected_ids,id_value);
    expected_versions:=array_append(expected_versions,asof);
 END LOOP;
 EXECUTE format('LOCK TABLE %I.%I IN SHARE ROW EXCLUSIVE MODE',t.runtime_schema,table_name);
 EXECUTE format('SELECT count(*)::int FROM %I.%I',t.runtime_schema,table_name) INTO have;
 EXECUTE format($check$SELECT EXISTS(
   SELECT 1 FROM unnest($1,$2) requested(id,version)
   LEFT JOIN %I.%I actual ON actual.%I::text=requested.id
   WHERE actual.updated_at IS DISTINCT FROM requested.version
 )$check$,t.runtime_schema,table_name,key_col) INTO stale USING expected_ids,expected_versions;
 IF have<>n OR stale THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
 EXECUTE format($save$UPDATE %I.%I as actual SET sort_order=requested.ordinality-1,updated_at=clock_timestamp()
   FROM unnest($1) WITH ORDINALITY requested(id,ordinality)
   WHERE actual.%I::text=requested.id AND actual.sort_order IS DISTINCT FROM requested.ordinality-1
 $save$,t.runtime_schema,table_name,key_col) USING expected_ids;
 IF p_catalog='point-cards' THEN
   EXECUTE format('INSERT INTO %I.realtime_events(scope,event_type) VALUES
     (''points'',''admin.pointcards.reorder''),(''admin'',''admin.pointcards.reorder'')',t.runtime_schema);
 END IF;
 INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
   VALUES(p_actor,t.id,'ROOT_MERCHANT_CATALOG_ORDER_SAVED',jsonb_build_object('catalog',p_catalog,'count',n));
 RETURN jsonb_build_object('business',t.slug,'catalog',p_catalog);
END $fn$;
REVOKE ALL ON FUNCTION public.platform_root_merchant_catalog_order(text,text,timestamptz,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_root_merchant_catalog_order(text,text,timestamptz,text,jsonb) TO service_role;
NOTIFY pgrst,'reload schema';

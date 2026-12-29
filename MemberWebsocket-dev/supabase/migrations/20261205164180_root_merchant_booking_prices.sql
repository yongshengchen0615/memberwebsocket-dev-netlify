-- Root shares the real price publication table and the native quote resolver.
-- Separate provenance records let root revocation cancel only future root
-- publications, without reusing the merchant owner's identity.
CREATE TABLE platform_private.root_booking_price_publications(
 tenant_id uuid NOT NULL REFERENCES platform_private.tenants(id) ON DELETE CASCADE,
 publication_id uuid NOT NULL,
 root_line_id text NOT NULL,
 platform_admin_id uuid NOT NULL,
 PRIMARY KEY(tenant_id,publication_id)
);
CREATE INDEX root_booking_prices_author_idx ON platform_private.root_booking_price_publications(root_line_id,platform_admin_id,tenant_id);
REVOKE ALL ON platform_private.root_booking_price_publications FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION platform_private.cancel_revoked_root_booking_prices() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE merchant record; author text; admin uuid; cutoff timestamptz:=clock_timestamp();
BEGIN
 IF TG_TABLE_NAME='super_admins' THEN
    IF NOT (OLD.singleton IS TRUE AND OLD.enabled IS TRUE) THEN RETURN NULL; END IF;
    IF TG_OP='UPDATE' AND NEW.singleton IS TRUE AND NEW.enabled IS TRUE
       AND NEW.line_user_id IS NOT DISTINCT FROM OLD.line_user_id AND NEW.admin_id IS NOT DISTINCT FROM OLD.admin_id
    THEN RETURN NULL; END IF;
    author:=OLD.line_user_id;admin:=OLD.admin_id;
 ELSE
    IF OLD.role IS DISTINCT FROM 'admin' OR OLD.status IS DISTINCT FROM 'active' THEN RETURN NULL; END IF;
    IF TG_OP='UPDATE' AND NEW.role='admin' AND NEW.status='active' AND NEW.line_user_id IS NOT DISTINCT FROM OLD.line_user_id
    THEN RETURN NULL; END IF;
    author:=OLD.line_user_id;admin:=OLD.id;
 END IF;
 FOR merchant IN SELECT t.runtime_schema,array_agg(r.publication_id) AS ids
    FROM platform_private.root_booking_price_publications r JOIN platform_private.tenants t ON t.id=r.tenant_id
    WHERE r.root_line_id=author AND r.platform_admin_id=admin
      AND t.runtime_schema=('business_'||replace(t.id::text,'-','')) GROUP BY t.runtime_schema
 LOOP
    IF to_regclass(format('%I.booking_service_price_publications',merchant.runtime_schema)) IS NOT NULL THEN
       EXECUTE format('UPDATE %I.booking_service_price_publications SET cancelled_at=$2,updated_at=$2,
         cancelled_by=''system'',cancellation_reason=''authority_revoked'' WHERE id=ANY($1)
         AND cancelled_at IS NULL AND publish_at>$2',merchant.runtime_schema) USING merchant.ids,cutoff;
    END IF;
 END LOOP;
 RETURN NULL;
END $fn$;
REVOKE ALL ON FUNCTION platform_private.cancel_revoked_root_booking_prices() FROM PUBLIC,anon,authenticated,service_role;
-- Match the lock order of native quote/price operations. Take authority
-- locks before SUPER/ADMIN rows, not inside an AFTER trigger.
CREATE TRIGGER root_price_authority_lock BEFORE UPDATE OF singleton,enabled,line_user_id,admin_id OR DELETE
 ON platform_private.super_admins FOR EACH STATEMENT EXECUTE FUNCTION platform_private.booking_price_authority_before_statement();
CREATE TRIGGER root_price_authority_revoke AFTER UPDATE OF singleton,enabled,line_user_id,admin_id OR DELETE
 ON platform_private.super_admins FOR EACH ROW EXECUTE FUNCTION platform_private.cancel_revoked_root_booking_prices();
CREATE TRIGGER root_price_authority_lock BEFORE UPDATE OF role,status,line_user_id OR DELETE
 ON public.admins FOR EACH STATEMENT EXECUTE FUNCTION platform_private.booking_price_authority_before_statement();
CREATE TRIGGER root_price_authority_revoke AFTER UPDATE OF role,status,line_user_id OR DELETE
 ON public.admins FOR EACH ROW EXECUTE FUNCTION platform_private.cancel_revoked_root_booking_prices();

CREATE FUNCTION public.platform_root_merchant_booking_prices(
 p_actor text,p_slug text,p_issued_at timestamptz,p_command text,p_service uuid DEFAULT NULL,
 p_publication uuid DEFAULT NULL,p_expected_revision uuid DEFAULT NULL,p_price integer DEFAULT NULL,
 p_publish_at timestamptz DEFAULT NULL,p_expected_updated_at timestamptz DEFAULT NULL,
 p_request_id uuid DEFAULT NULL,p_payload_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE t platform_private.tenants; result jsonb; prior platform_private.requests; price_state jsonb; selected jsonb;
 h text; now_at timestamptz; publish_id uuid; current_root uuid; exists_service boolean;
 immut constant uuid:='00000000-0000-4000-8000-000000000010';
BEGIN
 IF p_command IS NULL OR p_command NOT IN ('list','get','publish','reschedule','cancel')
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 PERFORM platform_private.booking_price_authority_lock();
 t:=platform_private.require_root_merchant_settings_target(p_actor,p_slug,p_issued_at);
 IF t.features->'booking' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;
 IF p_command='list' THEN
    EXECUTE format($list$ SELECT jsonb_build_object('business',$1,'services',
      coalesce(jsonb_agg(jsonb_build_object('id',id,'title',title) ORDER BY title,id),'[]'))
      FROM %I.booking_services WHERE id<>$2 AND deleted_at IS NULL
    $list$,t.runtime_schema) INTO result USING t.slug,immut;
    RETURN result;
 END IF;
 IF p_service IS NULL OR p_service=immut THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 EXECUTE format('SELECT true FROM %I.booking_services WHERE id=$1 AND deleted_at IS NULL FOR SHARE',t.runtime_schema)
    INTO exists_service USING p_service;
 IF exists_service IS DISTINCT FROM true THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
 EXECUTE format('SELECT %I.booking_price_context_time()',t.runtime_schema) INTO now_at;
 EXECUTE format('SELECT %I.booking_price_resolve($1)',t.runtime_schema) INTO price_state USING p_service;
 IF p_command='get' THEN
    EXECUTE format($read$SELECT coalesce(jsonb_agg(jsonb_build_object('id',p.id,'priceAmount',p.price_amount,
      'mode',p.publish_mode,'publishAt',p.publish_at,'updatedAt',p.updated_at,
      'status',CASE WHEN p.cancelled_at IS NOT NULL THEN 'cancelled' WHEN p.publish_at<=$2 THEN 'published' ELSE 'scheduled' END)
      ORDER BY p.publish_at DESC,p.id),'[]')
      FROM (SELECT * FROM %I.booking_service_price_publications WHERE service_id=$1 ORDER BY publish_at DESC,id LIMIT 200) p
    $read$,t.runtime_schema) INTO result USING p_service,now_at;
    RETURN jsonb_build_object('business',t.slug,'serviceId',p_service,'current',price_state,'publications',result);
 END IF;
 IF p_request_id IS NULL OR coalesce(p_payload_hash,'') !~ '^[a-f0-9]{64}$'
    OR (p_command='publish' AND (p_publication IS NOT NULL OR p_expected_updated_at IS NOT NULL))
    OR (p_command<>'publish' AND (p_publication IS NULL OR p_expected_updated_at IS NULL OR NOT isfinite(p_expected_updated_at)))
    OR (p_command='cancel' AND (p_expected_revision IS NOT NULL OR p_price IS NOT NULL OR p_publish_at IS NOT NULL))
    OR (p_command<>'cancel' AND (p_expected_revision IS NULL OR p_price IS NULL OR p_price NOT BETWEEN 0 AND 10000000))
    OR (p_command='reschedule' AND p_publish_at IS NULL)
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));
 h:=encode(sha256(convert_to(t.id::text||':'||p_payload_hash,'UTF8')),'hex');
 SELECT * INTO prior FROM platform_private.requests WHERE request_id=p_request_id;
 IF FOUND THEN
    IF prior.actor IS DISTINCT FROM p_actor OR prior.operation IS DISTINCT FROM 'root_merchant_booking_prices'
       OR prior.payload_hash IS DISTINCT FROM h THEN RAISE EXCEPTION 'PLATFORM_REQUEST_CONFLICT'; END IF;
    RETURN prior.result;
 END IF;
 IF p_publish_at IS NOT NULL AND (NOT isfinite(p_publish_at) OR p_publish_at<=clock_timestamp()
       OR date_trunc('minute',p_publish_at)<>p_publish_at OR (t.expires_at IS NOT NULL AND p_publish_at>=t.expires_at))
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 IF p_command<>'cancel' AND price_state->>'priceVersion' IS DISTINCT FROM p_expected_revision::text
 THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
 IF p_command<>'publish' THEN
    EXECUTE format($cancel$UPDATE %I.booking_service_price_publications SET cancelled_at=clock_timestamp(),updated_at=clock_timestamp(),
      cancelled_by=$3,cancel_request_id=$4,cancellation_reason='admin_cancelled'
      WHERE id=$1 AND service_id=$2 AND updated_at=$5 AND cancelled_at IS NULL AND publish_at>clock_timestamp() RETURNING id
    $cancel$,t.runtime_schema) INTO publish_id USING p_publication,p_service,p_actor,'root:'||p_request_id::text,p_expected_updated_at;
    IF publish_id IS NULL THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
 END IF;
 IF p_command<>'cancel' THEN
    SELECT admin_id INTO STRICT current_root FROM platform_private.super_admins WHERE line_user_id=p_actor AND singleton IS TRUE AND enabled IS TRUE;
    BEGIN
      EXECUTE format($save$INSERT INTO %I.booking_service_price_publications
          (service_id,price_amount,publish_at,publish_mode,request_id,actor_line_user_id) VALUES($1,$2,$3,$4,$5,$6) RETURNING id
      $save$,t.runtime_schema) INTO publish_id USING p_service,p_price,coalesce(p_publish_at,now_at),
        CASE WHEN p_publish_at IS NULL THEN 'immediate' ELSE 'scheduled' END,'root:'||p_request_id::text,p_actor;
    EXCEPTION WHEN unique_violation THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END;
    IF p_publish_at IS NOT NULL THEN
      INSERT INTO platform_private.root_booking_price_publications(tenant_id,publication_id,root_line_id,platform_admin_id)
       VALUES(t.id,publish_id,p_actor,current_root);
    END IF;
 END IF;
 result:=jsonb_build_object('business',t.slug,'serviceId',p_service,'publicationId',publish_id);
 INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
   VALUES(p_actor,t.id,'ROOT_MERCHANT_BOOKING_PRICE_SAVED',jsonb_build_object('serviceId',p_service,
    'operation',p_command,'publicationId',publish_id,'previousPublicationId',p_publication,'price',p_price,'publishAt',p_publish_at));
 INSERT INTO platform_private.requests(request_id,actor,operation,payload_hash,result)
    VALUES(p_request_id,p_actor,'root_merchant_booking_prices',h,result);
 RETURN result;
END $fn$;
REVOKE ALL ON FUNCTION public.platform_root_merchant_booking_prices(text,text,timestamptz,text,uuid,uuid,uuid,integer,timestamptz,timestamptz,uuid,text)
 FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_root_merchant_booking_prices(text,text,timestamptz,text,uuid,uuid,uuid,integer,timestamptz,timestamptz,uuid,text)
 TO service_role;
NOTIFY pgrst,'reload schema';

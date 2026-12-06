-- This label identifies the booking merchant only in its authorized adopted
-- frontdesk route. It never renames the merchant or routes an operation.
ALTER TABLE platform_private.merchant_frontdesk_shared_choices
 ADD COLUMN display_name text,
 ADD COLUMN display_name_version integer NOT NULL DEFAULT 0,
 ADD CONSTRAINT merchant_frontdesk_shared_label_check CHECK (
   (display_name IS NULL OR (char_length(display_name) BETWEEN 1 AND 60
     AND display_name=btrim(display_name) AND display_name !~ '[[:cntrl:]]' AND display_name !~ '^[[:space:]]*$'))
   AND display_name_version>=0
 );

-- A remove/re-adopt cycle must not make an old label edit valid again.
CREATE SEQUENCE platform_private.shared_frontdesk_display_name_revision AS integer;
REVOKE ALL ON SEQUENCE platform_private.shared_frontdesk_display_name_revision FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.platform_merchant_frontdesk_labeled_choice(
 p_actor text,p_tenant_id uuid,p_issued_at timestamptz,p_action text,p_enabled boolean,p_source_version integer,
 p_display_name text,p_display_name_version integer
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE initial jsonb; result jsonb; named text; prior platform_private.merchant_frontdesk_shared_choices;
BEGIN
 IF p_action IS NULL OR p_action NOT IN ('get','save') THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 IF p_action='save' THEN
  -- Keep the same global source -> tenant -> choice lock order.
  PERFORM 1 FROM platform_private.merchant_frontdesk_shared_source WHERE singleton FOR SHARE;
 END IF;
 initial:=public.platform_merchant_frontdesk_shared_choice(p_actor,p_tenant_id,p_issued_at,'get',NULL,NULL);
 IF p_action='get' THEN
  SELECT * INTO prior FROM platform_private.merchant_frontdesk_shared_choices WHERE tenant_id=p_tenant_id;
  RETURN initial||jsonb_build_object('displayName',prior.display_name,'displayNameVersion',coalesce(prior.display_name_version,0));
 END IF;
 IF p_enabled IS NULL OR p_display_name_version IS NULL OR p_display_name_version<0
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 IF p_enabled THEN
  named:=btrim(p_display_name);
  IF named IS NULL OR char_length(named) NOT BETWEEN 1 AND 60 OR named ~ '[[:cntrl:]]' OR named ~ '^[[:space:]]*$'
  THEN RAISE EXCEPTION 'MERCHANT_SHARED_FRONTDESK_DISPLAY_NAME_INVALID'; END IF;
 END IF;
 SELECT * INTO prior FROM platform_private.merchant_frontdesk_shared_choices WHERE tenant_id=p_tenant_id FOR UPDATE;
 IF coalesce(prior.display_name_version,0)<>p_display_name_version
 THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
 result:=public.platform_merchant_frontdesk_shared_choice(p_actor,p_tenant_id,p_issued_at,'save',p_enabled,p_source_version);
 IF NOT p_enabled THEN RETURN result||jsonb_build_object('displayName',NULL,'displayNameVersion',0); END IF;
 UPDATE platform_private.merchant_frontdesk_shared_choices SET
  display_name=named,display_name_version=nextval('platform_private.shared_frontdesk_display_name_revision')
  WHERE tenant_id=p_tenant_id AND display_name_version=p_display_name_version
  RETURNING * INTO prior;
 IF NOT FOUND THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
 INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
 VALUES(p_actor,p_tenant_id,'MERCHANT_SHARED_FRONTDESK_LABEL_UPDATED',
   jsonb_build_object('displayNameVersion',prior.display_name_version,'sourceVersion',prior.source_version));
 RETURN result||jsonb_build_object('displayName',prior.display_name,'displayNameVersion',prior.display_name_version);
END $fn$;
REVOKE ALL ON FUNCTION public.platform_merchant_frontdesk_labeled_choice(text,uuid,timestamptz,text,boolean,integer,text,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_merchant_frontdesk_labeled_choice(text,uuid,timestamptz,text,boolean,integer,text,integer) TO service_role;

CREATE FUNCTION platform_private.source_frontdesk_shop_label(t platform_private.tenants)
RETURNS text LANGUAGE sql STABLE SET search_path='' AS $fn$
 SELECT coalesce((SELECT c.display_name FROM platform_private.merchant_frontdesk_shared_choices c
   JOIN platform_private.merchant_frontdesk_shared_source cfg ON cfg.singleton AND c.source_version=cfg.version
   WHERE c.tenant_id=t.id AND cfg.tenant_id<>t.id),t.name);
$fn$;
REVOKE ALL ON FUNCTION platform_private.source_frontdesk_shop_label(platform_private.tenants) FROM PUBLIC,anon,authenticated,service_role;

DO $patch$
DECLARE src text;
BEGIN
 SELECT pg_get_functiondef('public.platform_shared_frontdesk_notice_delivery(uuid,uuid,integer)'::regprocedure) INTO STRICT src;
 IF position('''bookingBusinessName'',t.name' IN src)=0 THEN RAISE EXCEPTION 'SHARED_FRONTDESK_LABEL_NOTICE_CONTRACT'; END IF;
 EXECUTE replace(src,'''bookingBusinessName'',t.name','''bookingBusinessName'',platform_private.source_frontdesk_shop_label(t)');
END $patch$;

NOTIFY pgrst,'reload schema';

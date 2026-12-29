-- Show the adoption label only after the existing authorized source-store lookup.
DO $patch$
DECLARE src text;
BEGIN
 -- The existing grants, source pins and recipient checks stay intact.
 SELECT pg_get_functiondef('public.platform_merchant_source_frontdesk_stores(uuid,text,text,timestamptz)'::regprocedure) INTO STRICT src;
 IF position('''name'',t.name' IN src)=0 THEN RAISE EXCEPTION 'SHARED_FRONTDESK_LABEL_STORES_CONTRACT'; END IF;
 EXECUTE replace(src,'''name'',t.name','''name'',coalesce(c.display_name,t.name)');
 SELECT pg_get_functiondef('public.platform_merchant_source_frontdesk_request(uuid,text,text,timestamptz,text,text,jsonb)'::regprocedure) INTO STRICT src;
 IF position('return platform_private.frontdesk_technician_workspace(v_tenant,p_action,p_body,' IN src)=0
    OR position('platform_private.require_source_frontdesk_store(' IN src)=0
 THEN RAISE EXCEPTION 'SHARED_FRONTDESK_LABEL_TECHNICIAN_CONTRACT'; END IF;
 EXECUTE replace(src,
  $old$coalesce(v_tenant.module_line#>'{booking,frontdesk,rejectionSettings}',platform_private.frontdesk_rejection_defaults()));
 end if;$old$,
  $new$coalesce(v_tenant.module_line#>'{booking,frontdesk,rejectionSettings}',platform_private.frontdesk_rejection_defaults()))
   ||case when p_action='booking.technicians'
      then jsonb_build_object('storeName',platform_private.source_frontdesk_shop_label(v_tenant))
      else '{}'::jsonb end;
 end if;$new$);
END $patch$;
NOTIFY pgrst,'reload schema';

-- The original review form needs display names and known roster/catalog IDs.
-- LINE identifiers, channel proof and credentials do not leave this endpoint.
CREATE FUNCTION public.platform_root_native_technician_review_read(p_slug text,p_session_hash text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE a jsonb; t platform_private.tenants; cfg jsonb; configured boolean;
 applications jsonb; sources jsonb; services jsonb;
BEGIN
 a:=public.platform_root_merchant_workbench_session(p_slug,'admin',p_session_hash);
 SELECT * INTO STRICT t FROM platform_private.tenants WHERE id=(a->>'tenantId')::uuid;
 IF t.features->'booking' IS DISTINCT FROM 'true'::jsonb OR t.features->'technician'='false'::jsonb
   OR t.runtime_schema IS DISTINCT FROM ('business_'||replace(t.id::text,'-',''))
 THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;
 SELECT r.config,r.envelope IS NOT NULL INTO cfg,configured
   FROM platform_private.technician_routes r WHERE r.tenant_id=t.id;
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',app.id,'displayName',app.display_name,'status',app.status,
    'technicianId',app.technician_id,'version',app.version,'requestedAt',app.requested_at,'reviewedAt',app.reviewed_at)
   ORDER BY CASE WHEN app.status='pending' THEN 0 ELSE 1 END,app.requested_at DESC,app.id),'[]'::jsonb)
 INTO applications FROM platform_private.technician_applications app
 WHERE app.tenant_id=t.id AND app.login_channel_id=cfg->>'loginChannelId';
 EXECUTE format($sql$SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'name',name,'active',is_active)
    ORDER BY is_active DESC,sort_order,name,id),'[]'::jsonb) FROM %I.booking_technicians WHERE removed_at IS NULL$sql$,
    t.runtime_schema) INTO sources;
 EXECUTE format($sql$SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'name',title)
    ORDER BY service_type,title,id),'[]'::jsonb) FROM %I.booking_services
    WHERE is_active AND deleted_at IS NULL AND id<>'00000000-0000-4000-8000-000000000010'::uuid$sql$,
    t.runtime_schema) INTO services;
 RETURN jsonb_build_object('business',t.slug,'version',coalesce((cfg->>'revision')::int,1),
  'technician',jsonb_build_object('enabled',coalesce(cfg->'enabled'='true'::jsonb,false),
   'liffId',cfg->>'liffId','loginChannelId',cfg->>'loginChannelId','messagingChannelId',cfg->>'messagingChannelId',
   'oaId',cfg->>'oaId','hasChannelAccessToken',coalesce(configured,false)),
  'applications',applications,'technicians',sources,'reviewServices',services);
END $fn$;
REVOKE ALL ON FUNCTION public.platform_root_native_technician_review_read(text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_root_native_technician_review_read(text,text) TO service_role;
NOTIFY pgrst,'reload schema';

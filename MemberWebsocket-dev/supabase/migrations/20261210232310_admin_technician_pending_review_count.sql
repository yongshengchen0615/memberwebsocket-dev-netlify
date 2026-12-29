-- Only the authenticated Edge handler or a validated native admin workspace
-- may ask for this aggregate. Do not fetch applicant names, IDs or credentials.
CREATE INDEX technician_applications_pending_by_route
 ON platform_private.technician_applications(tenant_id,login_channel_id)
 WHERE status='pending';

CREATE FUNCTION public.platform_technician_pending_review_count(p_tenant_id uuid)
RETURNS integer LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $fn$
 SELECT (
  SELECT count(*)::integer
    FROM platform_private.technician_routes r
    JOIN platform_private.technician_applications a
      ON a.tenant_id=r.tenant_id AND a.login_channel_id=r.config->>'loginChannelId'
   WHERE r.tenant_id=t.id AND a.status='pending'
 )
 FROM platform_private.tenants t
 WHERE t.id=p_tenant_id AND t.features->'booking'='true'::jsonb
   AND t.features->'technician' IS DISTINCT FROM 'false'::jsonb
   AND t.runtime_schema IS NOT NULL
$fn$;
REVOKE ALL ON FUNCTION public.platform_technician_pending_review_count(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_technician_pending_review_count(uuid) TO service_role;

-- Root's existing session and merchant checks run before projecting the count.
DO $patch$
DECLARE definition text;
 anchor constant text := $anchor$RETURN jsonb_build_object('authorization','platform-root','business',$anchor$;
BEGIN
 definition:=pg_get_functiondef('public.platform_root_native_admin_settings(text,text,text,jsonb)'::regprocedure);
 IF length(definition)-length(replace(definition,anchor,''))<>length(anchor)
 THEN RAISE EXCEPTION 'ROOT_NATIVE_TECHNICIAN_PENDING_COUNT_CONTRACT_CHANGED'; END IF;
 EXECUTE replace(definition,anchor,$projection$RETURN jsonb_build_object('authorization','platform-root',
   'pendingTechnicianReviewCount',CASE WHEN a->'features'->'booking'='true'::jsonb
      AND a->'features'->'technician' IS DISTINCT FROM 'false'::jsonb
    THEN public.platform_technician_pending_review_count(t.id) END,'business',$projection$);
END $patch$;

NOTIFY pgrst,'reload schema';

-- A brand-new, tenant-bound roster draft is not a live technician yet, but
-- root may complete its settings. Never widen the live or operational lookup.
DO $patch$
DECLARE definition text; anchor constant text:=
  'IF present IS DISTINCT FROM true THEN RAISE EXCEPTION ''TECHNICIAN_NOT_FOUND''; END IF;';
BEGIN
 definition:=pg_get_functiondef('platform_private.root_closed_technician_schedule(platform_private.tenants,text,timestamptz,text,uuid,jsonb)'::regprocedure);
 IF length(definition)-length(replace(definition,anchor,''))<>length(anchor)
 THEN RAISE EXCEPTION 'ROOT_UNPUBLISHED_TECHNICIAN_SETTINGS_CONTRACT_CHANGED'; END IF;
 EXECUTE replace(definition,anchor,$new$
 IF present IS DISTINCT FROM true AND NOT EXISTS(
  SELECT 1 FROM platform_private.root_technician_roster_drafts d
  WHERE d.tenant_id=t.id AND d.technician_id=p_technician AND d.base_version IS NULL
 ) THEN RAISE EXCEPTION 'TECHNICIAN_NOT_FOUND'; END IF;$new$);
END $patch$;
NOTIFY pgrst,'reload schema';

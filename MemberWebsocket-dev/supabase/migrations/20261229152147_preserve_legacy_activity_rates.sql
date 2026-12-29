-- #449. During the rollout, a form without the retired percentage must
-- preserve the previous value. Existing explicit writes (including 0) still
-- use the existing validators. Never recalculate a member's award history.
CREATE FUNCTION platform_private.install_legacy_activity_rate_compat(p_schema text)
RETURNS void LANGUAGE plpgsql SET search_path='' AS $install$
DECLARE
 writer text;
 anchor constant text:=$old$activity_bonus_percent = coalesce((item->>'activityBonusPercent')::integer,0),$old$;
BEGIN
 IF p_schema IS NULL OR (p_schema<>'public' AND NOT EXISTS (
   SELECT 1 FROM platform_private.tenants t WHERE t.runtime_schema=p_schema
     AND p_schema='business_'||replace(t.id::text,'-','')
 )) THEN RAISE EXCEPTION 'PLATFORM_INVALID_BUSINESS_SCHEMA'; END IF;
 SELECT pg_get_functiondef(to_regprocedure(format('%I.save_tier_settings_with_privileges(text,jsonb)',p_schema))) INTO writer;
 IF writer IS NULL OR length(writer)-length(replace(writer,anchor,''))<>length(anchor)
 THEN RAISE EXCEPTION 'ACTIVITY_RATE_WRITER_CHANGED'; END IF;
 -- Both the merchant and root active paths use this writer. Read the current
 -- column in the locked UPDATE instead of copying a stale browser snapshot.
 EXECUTE replace(writer,anchor,$new$activity_bonus_percent = CASE WHEN item ? 'activityBonusPercent'
                THEN coalesce((item->>'activityBonusPercent')::integer,0) ELSE activity_bonus_percent END,$new$);
END $install$;
REVOKE ALL ON FUNCTION platform_private.install_legacy_activity_rate_compat(text) FROM PUBLIC,anon,authenticated,service_role;

DO $rollout$
DECLARE
 scope text;
 writer text;
 anchor constant text:=$old$'activityBonusPercent',coalesce((item->>'activityBonusPercent')::int,0),$old$;
BEGIN
 -- Include businesses finishing provisioning during this rollout.
 LOCK TABLE platform_private.tenants IN SHARE ROW EXCLUSIVE MODE;
 -- The visible draft can differ from the active tiers. Retain its value
 -- after the existing conflict, version, session, and permission checks.
 SELECT pg_get_functiondef('platform_private.root_closed_member_tiers(platform_private.tenants,jsonb,jsonb)'::regprocedure)
 INTO STRICT writer;
 IF length(writer)-length(replace(writer,anchor,''))<>length(anchor)
 THEN RAISE EXCEPTION 'ACTIVITY_RATE_DRAFT_CHANGED'; END IF;
 EXECUTE replace(writer,anchor,$new$'activityBonusPercent',CASE WHEN item ? 'activityBonusPercent'
        THEN coalesce((item->>'activityBonusPercent')::int,0)
        ELSE (visible_rows->i->>'activityBonusPercent')::int END,$new$);
 PERFORM platform_private.install_legacy_activity_rate_compat('public');
 FOR scope IN SELECT runtime_schema FROM platform_private.tenants WHERE runtime_schema IS NOT NULL ORDER BY runtime_schema LOOP
  PERFORM platform_private.install_legacy_activity_rate_compat(scope);
 END LOOP;
END $rollout$;

ALTER FUNCTION public.platform_provision_business(uuid) RENAME TO platform_provision_before_activity_rate_compat;
REVOKE ALL ON FUNCTION public.platform_provision_before_activity_rate_compat(uuid) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.platform_provision_business(p_tenant_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $provision$
DECLARE scope text;
BEGIN
 PERFORM public.platform_provision_before_activity_rate_compat(p_tenant_id);
 SELECT runtime_schema INTO STRICT scope FROM platform_private.tenants WHERE id=p_tenant_id;
 PERFORM platform_private.install_legacy_activity_rate_compat(scope);
END $provision$;
REVOKE ALL ON FUNCTION public.platform_provision_business(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_provision_business(uuid) TO service_role;

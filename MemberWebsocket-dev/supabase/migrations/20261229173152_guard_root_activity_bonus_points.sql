-- #449. Merchant and both root forms converge on one tenant writer.
-- Keep the existing version checks, audit, locks on the four tiers, and
-- activation of the exact draft saved before membership was available.
CREATE FUNCTION platform_private.guard_tier_activity_points(writer text,p_schema text)
RETURNS text LANGUAGE plpgsql IMMUTABLE SET search_path='' AS $guard$
DECLARE anchor text; replacement text; save_call text;
BEGIN
 IF p_schema='public' THEN RETURN writer; END IF;
 IF p_schema IS NULL OR p_schema !~ '^business_[a-f0-9]{32}$'
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_BUSINESS_SCHEMA'; END IF;
 save_call:=format('PERFORM %I.save_tier_settings(p_actor_line_user_id,p_settings);',p_schema);
 FOR anchor,replacement IN VALUES
  ('bonus_percent integer; bonus_points integer;',
   'bonus_percent integer; bonus_points integer; keep_activity_points boolean;'),
  (save_call,format($lock$
        -- Match the root lock order. A feature update must finish before
        -- checking versions or locking tier rows in save_tier_settings.
        SELECT t.features->'points' IS DISTINCT FROM 'true'::jsonb
          AND NOT (pg_trigger_depth()>0 AND EXISTS (
            SELECT 1 FROM platform_private.root_membership_tier_drafts d
            WHERE d.tenant_id=t.id AND d.actor=p_actor_line_user_id AND d.settings=p_settings
          ))
        INTO STRICT keep_activity_points
        FROM platform_private.tenants t WHERE t.runtime_schema=%L FOR NO KEY UPDATE OF t;
        $lock$,p_schema)||save_call),
  ($old$activity_bonus_points = coalesce((item->>'activityBonusPoints')::integer,0),$old$,
   $new$activity_bonus_points = CASE WHEN keep_activity_points THEN activity_bonus_points
                ELSE coalesce((item->>'activityBonusPoints')::integer,0) END,$new$),
  ($old$WHERE tier_key = item->>'tierKey';$old$,
   $new$WHERE tier_key = item->>'tierKey' AND (NOT keep_activity_points
            OR NOT (item ? 'activityBonusPoints')
            OR item->'activityBonusPoints'=to_jsonb(activity_bonus_points));
          IF keep_activity_points AND NOT FOUND THEN RAISE EXCEPTION 'INVALID_TIER_PRIVILEGES'; END IF;$new$)
 LOOP
  IF writer IS NULL OR length(writer)-length(replace(writer,anchor,''))<>length(anchor)
  THEN RAISE EXCEPTION 'TIER_ACTIVITY_WRITER_CHANGED'; END IF;
  writer:=replace(writer,anchor,replacement);
 END LOOP;
 RETURN writer;
END $guard$;
REVOKE ALL ON FUNCTION platform_private.guard_tier_activity_points(text,text) FROM PUBLIC,anon,authenticated,service_role;

DO $rollout$
DECLARE scope text; installer text; anchor constant text:='EXECUTE replace(writer,anchor,';
BEGIN
 LOCK TABLE platform_private.tenants IN SHARE ROW EXCLUSIVE MODE;
 FOR scope IN SELECT runtime_schema FROM platform_private.tenants WHERE runtime_schema IS NOT NULL ORDER BY runtime_schema LOOP
  EXECUTE platform_private.guard_tier_activity_points(
    pg_get_functiondef(format('%I.save_tier_settings_with_privileges(text,jsonb)',scope)::regprocedure),scope);
 END LOOP;
 -- Reuse the existing validated installer for future shops and provision
 -- retries. It already reads and replaces this same writer once.
 installer:=pg_get_functiondef('platform_private.install_legacy_activity_rate_compat(text)'::regprocedure);
 IF length(installer)-length(replace(installer,anchor,''))<>length(anchor)
 THEN RAISE EXCEPTION 'TIER_ACTIVITY_INSTALLER_CHANGED'; END IF;
 EXECUTE replace(installer,anchor,'writer:=platform_private.guard_tier_activity_points(writer,p_schema);
 '||anchor);
END $rollout$;

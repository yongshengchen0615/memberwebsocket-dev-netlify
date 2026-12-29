-- #449. Both live root tier editors call this RPC. It already locks the
-- tenant and tier table and checks all four versions before the tenant save.
-- Keep the existing draft activation trigger and merchant writer unchanged.
DO $patch$
DECLARE
 writer text;
 anchor constant text:=$old$EXECUTE format('select %I.save_tier_settings_with_privileges($1,$2)',t.runtime_schema) USING p_actor,p_settings;$old$;
BEGIN
 SELECT pg_get_functiondef('public.platform_root_merchant_membership_tiers(text,text,timestamptz,jsonb)'::regprocedure)
 INTO STRICT writer;
 IF length(writer)-length(replace(writer,anchor,''))<>length(anchor)
 THEN RAISE EXCEPTION 'ROOT_TIER_ACTIVITY_WRITER_CHANGED'; END IF;
 EXECUTE replace(writer,anchor,$guard$IF t.features->'points' IS DISTINCT FROM 'true'::jsonb
     AND NOT (pg_trigger_depth()>0 AND EXISTS(
       SELECT 1 FROM platform_private.root_membership_tier_drafts d
       WHERE d.tenant_id=t.id AND d.actor=p_actor AND d.issued_at=p_issued_at AND d.settings=p_settings
     )) THEN
   -- Only the activation trigger may apply the exact staged document. On a
   -- direct edit, fill omitted values from the locked rows. A changed value
   -- invalidates the entire form before any write or audit occurs.
   EXECUTE format($points$
    SELECT jsonb_agg(jsonb_build_object('activityBonusPoints',s.activity_bonus_points)||x.entry ORDER BY x.n)
    FROM jsonb_array_elements($1) WITH ORDINALITY x(entry,n)
    JOIN %I.membership_tier_settings s ON s.tier_key=x.entry->>'tierKey'
    WHERE NOT (x.entry ? 'activityBonusPoints')
       OR x.entry->'activityBonusPoints'=to_jsonb(s.activity_bonus_points)
   $points$,t.runtime_schema) INTO p_settings USING p_settings;
   IF jsonb_array_length(p_settings) IS DISTINCT FROM 4 THEN RAISE EXCEPTION 'INVALID_TIER_PRIVILEGES'; END IF;
  END IF;
  $guard$||anchor);
END $patch$;

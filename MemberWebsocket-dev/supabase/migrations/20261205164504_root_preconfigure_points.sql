-- Permit settings-only point-card work for the scoped platform root. Do not
-- alter the tenant's feature flag or any gift/reward/redemption handler.
DO $patch$
DECLARE target regprocedure; definition text; anchor text; patch text;
 points_gate constant text:='IF t.features->''points'' IS DISTINCT FROM ''true''::jsonb THEN RAISE EXCEPTION ''PLATFORM_FEATURE_DISABLED''; END IF;';
BEGIN
 FOR target,anchor,patch IN VALUES
 ('public.platform_root_native_admin_points(text,text,text,jsonb)'::regprocedure,points_gate,
  'IF t.features->''points'' IS DISTINCT FROM ''true''::jsonb AND p_action IN (''admin.pointcards.delete'',''admin.tickets.delete'')
   THEN RAISE EXCEPTION ''PLATFORM_FEATURE_DISABLED''; END IF;'),
 ('public.platform_root_merchant_point_cards(text,text,timestamptz,text,timestamptz,uuid,text,jsonb)'::regprocedure,points_gate,
  '-- Point card definitions may be prepared before the feature opens.'),
 ('public.platform_root_merchant_point_ticket_templates(text,text,timestamptz,text,timestamptz,uuid,text,jsonb)'::regprocedure,points_gate,
  '-- Point ticket definitions may be prepared before the feature opens.'),
 ('public.platform_root_merchant_ticket_rules(text,text,timestamptz,text,timestamptz,jsonb)'::regprocedure,
  'IF (p_rule IN (''pointcard-limit'',''visibility'') AND t.features->''points'' IS DISTINCT FROM ''true''::jsonb)',
  'IF (p_rule=''visibility'' AND t.features->''points'' IS DISTINCT FROM ''true''::jsonb)'),
 ('public.platform_root_native_admin_settings(text,text,text,jsonb)'::regprocedure,
  '''features'',a->''features'',''entitlements'',t.entitlements',
  '''features'',a->''features'',''configurableFeatures'',jsonb_build_object(''points'',true),''entitlements'',t.entitlements')
 LOOP
  definition:=pg_get_functiondef(target);
  IF length(definition)-length(replace(definition,anchor,''))<>length(anchor)
  THEN RAISE EXCEPTION 'ROOT_PRECONFIGURE_POINTS_CONTRACT_CHANGED: %',target; END IF;
  EXECUTE replace(definition,anchor,patch);
 END LOOP;
END $patch$;
NOTIFY pgrst,'reload schema';

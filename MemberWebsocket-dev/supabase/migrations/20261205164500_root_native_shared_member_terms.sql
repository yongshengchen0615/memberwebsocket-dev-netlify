-- A root can preconfigure membership terms even when all member-facing
-- modules are off. This changes only the two verified root routes; the
-- public member-policy and activation gates for merchant modules stay intact.
DO $patch$
DECLARE target regprocedure; definition text; anchor text; patch text;
BEGIN
 FOR target,anchor,patch IN VALUES
   ('public.platform_root_merchant_membership_terms(text,text,timestamptz,text,jsonb)'::regprocedure,
    'IF t.features->''membership'' IS DISTINCT FROM ''true''::jsonb THEN RAISE EXCEPTION ''PLATFORM_FEATURE_DISABLED''; END IF;',
    '-- Root may prepare this policy without opening any customer module.'),
   ('public.platform_root_native_admin_settings(text,text,text,jsonb)'::regprocedure,
    'IF p_action<>''admin.bootstrap'' AND t.features->''membership'' IS DISTINCT FROM ''true''::jsonb',
    'IF p_action=''admin.member-tiers.save'' AND t.features->''membership'' IS DISTINCT FROM ''true''::jsonb')
 LOOP
  definition:=pg_get_functiondef(target);
  IF length(definition)-length(replace(definition,anchor,''))<>length(anchor)
  THEN RAISE EXCEPTION 'ROOT_MEMBER_TERMS_CONTRACT_CHANGED: %',target; END IF;
  EXECUTE replace(definition,anchor,patch);
 END LOOP;
END $patch$;
NOTIFY pgrst,'reload schema';

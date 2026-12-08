-- Enrollment terms belong to every member-facing module, not just the
-- membership-card surface. Keep the ordinary runtime's existing feature
-- boundary without treating it as an individual merchant-admin grant.
CREATE FUNCTION platform_private.root_merchant_has_member_terms(p_features jsonb)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path='' AS $fn$
 SELECT EXISTS (
  SELECT 1 FROM unnest(ARRAY['membership','points','events','calendar','booking']) AS surface(feature)
   WHERE p_features->surface.feature='true'::jsonb
 )
$fn$;
REVOKE ALL ON FUNCTION platform_private.root_merchant_has_member_terms(jsonb)
 FROM PUBLIC,anon,authenticated,service_role;

DO $patch$
DECLARE target regprocedure; definition text; anchor text; patch text;
BEGIN
 FOR target,anchor,patch IN VALUES
   ('public.platform_root_merchant_membership_terms(text,text,timestamptz,text,jsonb)'::regprocedure,
    'IF t.features->''membership'' IS DISTINCT FROM ''true''::jsonb THEN',
    'IF NOT platform_private.root_merchant_has_member_terms(t.features) THEN'),
   ('public.platform_root_native_admin_settings(text,text,text,jsonb)'::regprocedure,
    'IF p_action<>''admin.bootstrap'' AND t.features->''membership'' IS DISTINCT FROM ''true''::jsonb',
    'IF (p_action=''admin.member-tiers.save'' AND t.features->''membership'' IS DISTINCT FROM ''true''::jsonb)
       OR (p_action LIKE ''admin.terms.%'' AND NOT platform_private.root_merchant_has_member_terms(t.features))')
 LOOP
  definition:=pg_get_functiondef(target);
  IF length(definition)-length(replace(definition,anchor,''))<>length(anchor)
  THEN RAISE EXCEPTION 'ROOT_MEMBER_TERMS_CONTRACT_CHANGED: %',target; END IF;
  EXECUTE replace(definition,anchor,patch);
 END LOOP;
END $patch$;
NOTIFY pgrst,'reload schema';

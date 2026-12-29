-- Root display preferences can be stored before the corresponding client is
-- open. The known keys, actor/tenant checks, version fence and audit stay
-- unchanged. Merchant writes and public capability checks are untouched.
DO $patch$
DECLARE
 target constant regprocedure:='public.platform_root_merchant_settings_title(text,text,timestamptz,integer,uuid,text,text,jsonb)'::regprocedure;
 definition text;
 anchor constant text:=$anchor$IF p_visibility IS NOT NULL AND EXISTS(
  SELECT 1 FROM jsonb_object_keys(p_visibility) AS k(feature)
   WHERE t.features->k.feature IS DISTINCT FROM 'true'::jsonb)
 THEN RAISE EXCEPTION 'FEATURE_DISABLED'; END IF;$anchor$;
BEGIN
 definition:=pg_get_functiondef(target);
 IF length(definition)-length(replace(definition,anchor,''))<>length(anchor)
 THEN RAISE EXCEPTION 'ROOT_CLIENT_DISPLAY_CONTRACT_CHANGED'; END IF;
 EXECUTE replace(definition,anchor,'-- Root can prepare any supported client display preference.');
END $patch$;
NOTIFY pgrst,'reload schema';

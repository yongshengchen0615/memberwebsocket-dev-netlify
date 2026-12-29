-- Text templates are settings; storage does not award points or send LINE.
-- Ordinary membership operations and permission routes are not changed.
DO $patch$
DECLARE
 target constant regprocedure:='public.platform_root_merchant_grant_messages(text,text,timestamptz,text,timestamptz,uuid,text,jsonb)'::regprocedure;
 definition text;
 anchor constant text:='IF t.features->''membership'' IS DISTINCT FROM ''true''::jsonb THEN RAISE EXCEPTION ''PLATFORM_FEATURE_DISABLED''; END IF;';
BEGIN
 definition:=pg_get_functiondef(target);
 IF length(definition)-length(replace(definition,anchor,''))<>length(anchor)
 THEN RAISE EXCEPTION 'ROOT_PRECONFIGURE_PRESET_CONTRACT_CHANGED'; END IF;
 EXECUTE replace(definition,anchor,'-- An unopened membership module can retain templates for future use.');
END $patch$;
NOTIFY pgrst,'reload schema';

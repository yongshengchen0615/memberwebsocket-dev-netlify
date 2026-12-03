-- A merchant's member-side module LIFF must remain configurable even before
-- platform root has assigned the administrative Login Channel and LIFF.
-- This forward migration preserves the established writer (transactions,
-- grants, credentials, replay and audit), changing ONLY its root-login guard.
-- All module caller-provided admin identifiers must equal tenant-authoritative
-- values, including the initial unconfigured/empty case. Never seed a Login
-- Channel from the first member-side configuration write.
DO $module_root_guard$
DECLARE signature text; definition text;
 old_channel text; new_channel text;
 old_liff text; new_liff text;
 old_guard_channel text; new_guard_channel text;
 old_guard_liff text; new_guard_liff text;
BEGIN
 old_channel:=$old$  or not coalesce(p_line->>'adminChannelId' ~ '^[0-9]{5,30}$',false)$old$;
 new_channel:=$new$  or (coalesce(t.line_config->>'adminChannelId','')<>'' and not coalesce(p_line->>'adminChannelId' ~ '^[0-9]{5,30}$',false))$new$;
 old_liff:=$old$  or not coalesce(p_line->>'adminLiffId' ~ ('^'||(p_line->>'adminChannelId')||'-[A-Za-z0-9_-]+$'),false)$old$;
 new_liff:=$new$  or (coalesce(t.line_config->>'adminLiffId','')<>'' and not coalesce(p_line->>'adminLiffId' ~ ('^'||(p_line->>'adminChannelId')||'-[A-Za-z0-9_-]+$'),false))$new$;
 old_guard_channel:=$old$  or (coalesce(t.line_config->>'adminChannelId','')<>'' and p_line->>'adminChannelId' is distinct from t.line_config->>'adminChannelId')$old$;
 new_guard_channel:=$new$  or coalesce(p_line->>'adminChannelId','') is distinct from coalesce(t.line_config->>'adminChannelId','')$new$;
 old_guard_liff:=$old$  or (coalesce(t.line_config->>'adminLiffId','')<>'' and p_line->>'adminLiffId' is distinct from t.line_config->>'adminLiffId')$old$;
 new_guard_liff:=$new$  or coalesce(p_line->>'adminLiffId','') is distinct from coalesce(t.line_config->>'adminLiffId','')$new$;
 FOREACH signature IN ARRAY ARRAY[
  'public.platform_save_module_line(text,text,integer,uuid,text,jsonb,jsonb)',
  'public.platform_save_module_line_for_merchant(text,uuid,timestamptz,text,integer,uuid,text,jsonb,jsonb)'
 ] LOOP
   SELECT pg_get_functiondef(signature::regprocedure) INTO definition;
   IF definition IS NULL
    OR position(old_channel IN definition)=0
    OR position(old_liff IN definition)=0
    OR position(old_guard_channel IN definition)=0
    OR position(old_guard_liff IN definition)=0
   THEN RAISE EXCEPTION 'MODULE_ADMIN_GUARD_DEFINITION_DRIFT: %',signature; END IF;
   definition:=replace(definition,old_channel,new_channel);
   definition:=replace(definition,old_liff,new_liff);
   definition:=replace(definition,old_guard_channel,new_guard_channel);
   definition:=replace(definition,old_guard_liff,new_guard_liff);
   EXECUTE definition;
 END LOOP;
END $module_root_guard$;

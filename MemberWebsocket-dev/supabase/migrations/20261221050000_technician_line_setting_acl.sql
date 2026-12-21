-- Apply the independent LINE setting grant to the ordinary owner route.
-- The public RPC remains an unchanged wrapper around the deployed private implementation.
-- Leave roster/application operations and the separately scoped platform-root
-- workbench unchanged. The writer rechecks under the settings grant's lock.
DO $install$
DECLARE
 src text;
 write_anchor constant text := $anchor$ if p_action='settings.save' then
  if p_body->'expectedVersion' is distinct from to_jsonb(version_value) then raise exception 'PLATFORM_CONFLICT';end if;$anchor$;
 read_anchor constant text := $anchor$'canEditSettings',t.owner_line_user_id=p_actor
   and platform_private.merchant_owner_permission_allows(p_actor,p_tenant_id,array['booking'],array['booking.roster']),$anchor$;
BEGIN
 SELECT pg_get_functiondef('platform_private.operator_technician_admin_impl(text,uuid,timestamptz,text,jsonb,uuid)'::regprocedure)
 INTO STRICT src;
 IF length(src)-length(replace(src,write_anchor,''))<>length(write_anchor)
    OR length(src)-length(replace(src,read_anchor,''))<>length(read_anchor)
 THEN RAISE EXCEPTION 'TECHNICIAN_LINE_SETTING_ACL_CONTRACT_CHANGED'; END IF;
 src:=replace(src,write_anchor,$replacement$ if p_action='settings.save' then
  PERFORM platform_private.require_merchant_setting_access(p_actor,t.id,p_issued_at,'memberLineSettings');
  if p_body->'expectedVersion' is distinct from to_jsonb(version_value) then raise exception 'PLATFORM_CONFLICT';end if;$replacement$);
 src:=replace(src,read_anchor,$replacement$'canEditSettings',t.owner_line_user_id=p_actor
   and platform_private.merchant_owner_permission_allows(p_actor,p_tenant_id,array['booking'],array['booking.roster'])
   and platform_private.merchant_setting_acl(t.id,p_actor,true)->'memberLineSettings'='true'::jsonb,$replacement$);
 EXECUTE src;
END $install$;

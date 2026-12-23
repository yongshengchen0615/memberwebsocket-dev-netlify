-- Cached single-booking writers have no explicit technician selection.
-- Preserve their replay/ownership checks and reject a new ambiguous write
-- when the member has opted out of the configured primary. The modern group
-- route can represent both a named permitted technician and legal onsite.
CREATE FUNCTION platform_private.install_member_optional_legacy_guard(s text)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $fn$
DECLARE sig text; d text; anchor text;
BEGIN
 IF s IS DISTINCT FROM 'public' AND NOT EXISTS(SELECT 1 FROM platform_private.tenants t WHERE t.runtime_schema=s AND s=('business_'||replace(t.id::text,'-',''))) THEN
  RAISE EXCEPTION 'PLATFORM_INVALID_BUSINESS_SCHEMA'; END IF;
 FOREACH sig IN ARRAY ARRAY['create_booking_bundle_request(text,uuid,date,time,jsonb,text)','update_booking_bundle_request(uuid,timestamptz,text,text,uuid,date,time,jsonb,text)'] LOOP
  d:=pg_get_functiondef(format('%I.%s',s,sig)::regprocedure);
  IF position('v_member.booking_require_primary_technician IS FALSE' IN d)>0 THEN CONTINUE; END IF;
  -- Both old core writers resolve replay and lock the booking before this member read.
  anchor:='from '||format('%I.members',s)||E'\n  where id = p_member_id;';
  d:=platform_private.booking_roster_replace_once(d,anchor,replace(anchor,';',' FOR SHARE;'));
  anchor:='if not found then raise exception ''BOOKING_SETTINGS_MISSING''; end if;';
  d:=platform_private.booking_roster_replace_once(d,anchor,anchor||E'\n  IF v_member.booking_require_primary_technician IS FALSE AND v_settings.primary_technician_id IS NOT NULL THEN RAISE EXCEPTION ''MEMBER_TECHNICIAN_RESTRICTED''; END IF;');
  EXECUTE d;
 END LOOP;
END $fn$;
REVOKE ALL ON FUNCTION platform_private.install_member_optional_legacy_guard(text) FROM PUBLIC,anon,authenticated,service_role;
DO $install$
DECLARE s text;
BEGIN
 PERFORM platform_private.install_member_optional_legacy_guard('public');
 FOR s IN SELECT runtime_schema FROM platform_private.tenants WHERE runtime_schema IS NOT NULL LOOP
  PERFORM platform_private.install_member_optional_legacy_guard(s);
 END LOOP;
END $install$;
ALTER FUNCTION public.platform_provision_business(uuid) RENAME TO platform_provision_before_member_optional_legacy_guard;
REVOKE ALL ON FUNCTION public.platform_provision_before_member_optional_legacy_guard(uuid) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.platform_provision_business(p_tenant_id uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE s text;
BEGIN
 PERFORM public.platform_provision_before_member_optional_legacy_guard(p_tenant_id);
 SELECT runtime_schema INTO STRICT s FROM platform_private.tenants WHERE id=p_tenant_id;
 PERFORM platform_private.install_member_optional_legacy_guard(s);
END $fn$;
REVOKE ALL ON FUNCTION public.platform_provision_business(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_provision_business(uuid) TO service_role;

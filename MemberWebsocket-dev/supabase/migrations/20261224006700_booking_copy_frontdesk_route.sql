-- Resolve only the public entrance for the exact authorized merchant. Never
-- return source credentials, staff identifiers, or booking/member data.
CREATE FUNCTION public.platform_booking_copy_frontdesk(p_tenant_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE t platform_private.tenants; r jsonb; cfg jsonb; appends boolean; liff text; channel text; source_slug text; route text:='';
BEGIN
 t:=platform_private.frontdesk_tenant(p_tenant_id);
 IF t.features->'booking' IS DISTINCT FROM 'true'::jsonb OR t.features->'frontdesk' IS DISTINCT FROM 'true'::jsonb
    OR t.slug !~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*$' OR length(t.slug)>40
    OR t.runtime_schema !~ '^business_[0-9a-f]{32}$' THEN
  RETURN jsonb_build_object('business',t.slug,'appendFrontdeskCopyLink',false,'frontdeskCopyRoute','');
 END IF;
 EXECUTE format('SELECT append_frontdesk_copy_link FROM %I.booking_settings WHERE id=1',t.runtime_schema) INTO appends;
 IF appends IS DISTINCT FROM true THEN
  RETURN jsonb_build_object('business',t.slug,'appendFrontdeskCopyLink',false,'frontdeskCopyRoute','');
 END IF;
 -- Follow effective current-generation merchant source (same priority as
 -- the existing shared booking notice routing); if inactive, ordinary
 -- settings are used as the existing source editor describes.
 r:=platform_private.merchant_frontdesk_shared_active(t);
 IF r IS NOT NULL THEN
  liff:=r->>'liffId'; channel:=r->>'loginChannelId'; source_slug:=r->>'business';
 ELSE
  -- Root shared entrance must be active AND specifically authorized by
  -- both the root's store configuration and this merchant's consent.
  SELECT p.liff_id,p.login_channel_id INTO liff,channel
   FROM platform_private.shared_frontdesk_portal p
   JOIN platform_private.shared_frontdesk_stores s ON s.tenant_id=t.id AND s.enabled
   JOIN platform_private.shared_frontdesk_merchant_consents c ON c.tenant_id=t.id AND c.enabled
   WHERE p.singleton AND p.enabled AND p.liff_id IS NOT NULL;
  IF NOT FOUND THEN
   cfg:=t.module_line#>'{booking,frontdesk}';
   IF cfg->'enabled'='true'::jsonb AND cfg->'sharedOutboundOnly' IS DISTINCT FROM 'true'::jsonb THEN
    liff:=cfg->>'liffId'; channel:=cfg->>'loginChannelId';
   END IF;
  END IF;
  source_slug:=t.slug;
 END IF;
 IF source_slug ~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*$' AND length(source_slug)<=40
    AND liff ~ '^[0-9]{5,30}-[A-Za-z0-9_-]{1,80}$'
    AND channel ~ '^[0-9]{5,30}$' AND split_part(liff,'-',1)=channel THEN
  route:='https://liff.line.me/'||liff||'?business='||source_slug||
    CASE WHEN source_slug<>t.slug THEN '&targetBusiness='||t.slug ELSE '' END;
 END IF;
 RETURN jsonb_build_object('business',t.slug,'appendFrontdeskCopyLink',true,'frontdeskCopyRoute',route);
END;
$fn$;
REVOKE ALL ON FUNCTION public.platform_booking_copy_frontdesk(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_booking_copy_frontdesk(uuid) TO service_role;
NOTIFY pgrst,'reload schema';

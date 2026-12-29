-- Native admin settings use the platform actor and exact tenant, never an
-- ordinary admin bootstrap (which also includes private member information).
CREATE FUNCTION public.platform_root_native_admin_settings(
 p_slug text,p_session_hash text,p_action text,p_input jsonb DEFAULT '{}'::jsonb
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE a jsonb; t platform_private.tenants; actor text; issued timestamptz; tiers jsonb:='[]'; out jsonb;
BEGIN
 IF p_action IS NULL OR p_action NOT IN ('admin.bootstrap','admin.member-tiers.save',
   'admin.terms.list','admin.terms.draft.save','admin.terms.activate')
   OR jsonb_typeof(p_input) IS DISTINCT FROM 'object'
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 a:=public.platform_root_merchant_workbench_session(p_slug,'admin',p_session_hash);
 SELECT * INTO STRICT t FROM platform_private.tenants WHERE id=(a->>'tenantId')::uuid;
 IF p_action<>'admin.bootstrap' AND t.features->'membership' IS DISTINCT FROM 'true'::jsonb
 THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;
 IF p_action IN ('admin.member-tiers.save','admin.terms.draft.save','admin.terms.activate') THEN
  a:=platform_private.lock_root_native_workbench_session_target(p_slug,'admin',p_session_hash,t.id,t.runtime_schema);
 END IF;
 actor:=a->>'actor';
 issued:=(a->>'issuedAt')::timestamptz;

 IF p_action='admin.member-tiers.save' THEN
  IF jsonb_typeof(p_input->'tierSettings') IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'INVALID_TIER_SETTINGS'; END IF;
  PERFORM public.platform_root_merchant_membership_tiers(actor,p_slug,issued,p_input->'tierSettings');
 END IF;
 IF p_action IN ('admin.bootstrap','admin.member-tiers.save') AND
    t.features->'membership'='true'::jsonb AND t.entitlements->'membershipTierEnabled' IS DISTINCT FROM 'false'::jsonb
 THEN
  EXECUTE format($sql$
   SELECT coalesce(jsonb_agg(jsonb_build_object('tierKey',tier_key,'label',tier_label,'styleKey',style_key,
    'requiredServiceMinutes',required_service_minutes,'updatedAt',updated_at,
    'usableTicketsPerBooking',usable_tickets_per_booking,'minOnlineBookingDays',min_online_booking_days,
    'maxOnlineBookingDays',max_online_booking_days,'activityBonusPercent',activity_bonus_percent,
    'activityBonusPoints',activity_bonus_points,'showMonthlyPrivileges',show_monthly_privileges)
    ORDER BY required_service_minutes,tier_key),'[]') FROM %I.membership_tier_settings
  $sql$,t.runtime_schema) INTO tiers;
 END IF;
 IF p_action='admin.member-tiers.save' THEN RETURN jsonb_build_object('tierSettings',tiers); END IF;
 IF p_action='admin.bootstrap' THEN
  RETURN jsonb_build_object('authorization','platform-root','business',jsonb_build_object('slug',t.slug,'name',t.name),
   'features',a->'features','entitlements',t.entitlements,'role','總管理員',
   'profile',jsonb_build_object('displayName',t.name),
   'members','[]'::jsonb,'memberPage',jsonb_build_object('page',1,'pageSize',100,'total',0,'totalPages',1,'query',''),
   'stats','{}'::jsonb,'tierSettings',tiers,'cards','[]'::jsonb,'tickets','[]'::jsonb,
   'eventTickets','[]'::jsonb,'calendarItems','[]'::jsonb,'bookingServices','[]'::jsonb,'messagePresets','[]'::jsonb);
 END IF;
 IF p_action='admin.terms.list' THEN
  -- Native editor contract uses snake-case columns. No writer or consenter
  -- LINE identifiers are needed, nor synthetic-only versions.
  EXECUTE format($sql$
   SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY created_at DESC,id),'[]')
   FROM (SELECT id,version,title,summary,body,required,effective_at,activated_at,reconsent_existing,
     scope,status,created_at,updated_at FROM %I.membership_terms WHERE scope='production') x
  $sql$,t.runtime_schema) INTO out;
  RETURN jsonb_build_object('terms',out);
 END IF;
 RETURN public.platform_root_merchant_membership_terms(actor,p_slug,issued,
  substr(p_action,length('admin.terms.')+1),p_input);
END $fn$;
REVOKE ALL ON FUNCTION public.platform_root_native_admin_settings(text,text,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_root_native_admin_settings(text,text,text,jsonb) TO service_role;
NOTIFY pgrst,'reload schema';

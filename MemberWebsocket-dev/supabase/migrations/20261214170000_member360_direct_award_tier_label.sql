-- Shared, scoped read projection. Does not change issuance or eligibility.
CREATE OR REPLACE FUNCTION platform_private.member_direct_event_award_catalog(t platform_private.tenants,p_expires timestamptz)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SET search_path='' AS $catalog$
DECLARE result jsonb; today date := (clock_timestamp() AT TIME ZONE 'Asia/Taipei')::date;
BEGIN
 EXECUTE format($list$
   SELECT jsonb_build_object('tickets',coalesce(jsonb_agg(
     jsonb_build_object('eventId',e.id,'title',e.title,'type',e.kind, 'endsOn',e.ends_on,'minimumTierLabel',CASE
       WHEN NOT $3 OR 'general'=ANY(e.allowed_tier_keys) THEN '不限階級'
       WHEN tier.key IS NULL THEN '未設定階級'
       ELSE '最低：'||coalesce(nullif(btrim(ms.tier_label),''),tier.label)
     END)
     ORDER BY e.title,e.id),'[]'::jsonb))
   FROM (
     SELECT x.id,x.title,x.ends_on,x.allowed_tier_keys, CASE
       WHEN x.fixed_ticket_template_id IS NULL THEN x.ticket_type
       WHEN f.schedule_type='birthday_month' THEN 'birthday' ELSE 'fixed' END AS kind
     FROM %1$I.event_tickets x LEFT JOIN %1$I.fixed_ticket_templates f ON f.id=x.fixed_ticket_template_id
     WHERE x.status='active' AND x.deleted_at IS NULL
       AND (x.starts_on IS NULL OR x.starts_on<=$1) AND (x.ends_on IS NULL OR x.ends_on>=$1)
   ) e
   LEFT JOIN LATERAL (
     SELECT v.key,v.label FROM (VALUES
       (1,'general','銅級會員'),(2,'silver','銀級會員'),
       (3,'gold','金級會員'),(4,'platinum','白金會員')
     ) v(rank,key,label)
     WHERE v.key=ANY(e.allowed_tier_keys)
     ORDER BY v.rank LIMIT 1
   ) tier ON true
   LEFT JOIN %1$I.membership_tier_settings ms ON ms.tier_key=tier.key
   WHERE platform_private.activity_ticket_type_enabled($2,e.kind)
 $list$,t.runtime_schema) INTO result USING today,t.runtime_schema,t.entitlements->'membershipTierEnabled' IS DISTINCT FROM 'false'::jsonb;
 IF p_expires<=clock_timestamp() THEN RAISE EXCEPTION 'WORKBENCH_SESSION_INVALID'; END IF;
 RETURN result;
END $catalog$;
REVOKE ALL ON FUNCTION platform_private.member_direct_event_award_catalog(platform_private.tenants,timestamptz) FROM PUBLIC,anon,authenticated,service_role;

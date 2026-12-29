-- Keep the established API names. A tier's zero is an explicit absence of
-- an extra ceiling, while NULL is unset. Both inherit the merchant cap.
-- Existing values, issued tickets and bookings are left untouched.
CREATE FUNCTION platform_private.install_tier_daily_ticket_settings(p_schema text)
RETURNS void LANGUAGE plpgsql SET search_path='' AS $install$
DECLARE writer text; caps text; col text; field text; anchor text;
BEGIN
 IF p_schema IS NULL OR (p_schema<>'public' AND (p_schema !~ '^business_[a-f0-9]{32}$'
    OR NOT EXISTS (SELECT 1 FROM platform_private.tenants WHERE runtime_schema=p_schema)))
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_BUSINESS_SCHEMA'; END IF;

 SELECT pg_get_functiondef(to_regprocedure(format('%I.save_tier_settings_with_privileges(text,jsonb)',p_schema))) INTO writer;
 SELECT pg_get_functiondef(to_regprocedure(format('%I.member_ticket_category_caps(uuid)',p_schema))) INTO caps;
 IF writer IS NULL OR caps IS NULL THEN RAISE EXCEPTION 'TIER_TICKET_SETTINGS_MISSING'; END IF;

 -- Keep the tenant's existing validation, version checks, audit and bonus fields.
 FOR col,field IN VALUES ('point_tickets_per_use','pointTicketsPerUse'),('event_tickets_per_day','eventTicketsPerDay') LOOP
   anchor:=format('nullif((item->>%L)::integer,0)',field);
   IF length(writer)-length(replace(writer,anchor,''))<>length(anchor)
   THEN RAISE EXCEPTION 'TIER_TICKET_WRITER_CHANGED: %',field; END IF;
   writer:=replace(writer,anchor,format('(item->>%L)::integer',field));

   -- A raw zero passed to LEAST would mistakenly remove a positive shop limit.
   anchor:=format('t.%I),0)',col);
   IF length(caps)-length(replace(caps,anchor,''))<>length(anchor)
   THEN RAISE EXCEPTION 'TIER_TICKET_CAPS_CHANGED: %',field; END IF;
   caps:=replace(caps,anchor,format('nullif(t.%I,0)),0)',col));
   EXECUTE format('ALTER TABLE %I.membership_tier_settings DROP CONSTRAINT %I,
     ADD CONSTRAINT %I CHECK (%I BETWEEN 0 AND 50)',p_schema,
     'membership_tier_settings_'||col||'_check','membership_tier_settings_'||col||'_check',col);
 END LOOP;
 EXECUTE writer;
 EXECUTE caps;
END $install$;
REVOKE ALL ON FUNCTION platform_private.install_tier_daily_ticket_settings(text) FROM PUBLIC,anon,authenticated,service_role;

DO $rollout$
DECLARE src text; scope text; field text; anchor text;
BEGIN
 -- The root active path already delegates to the tenant writer. Its draft
 -- path also needs to retain an omitted field's previous explicit zero.
 SELECT pg_get_functiondef('platform_private.root_closed_member_tiers(platform_private.tenants,jsonb,jsonb)'::regprocedure) INTO STRICT src;
 FOREACH field IN ARRAY ARRAY['pointTicketsPerUse','eventTicketsPerDay'] LOOP
   anchor:=format('CASE WHEN item ? %1$L THEN nullif((item->>%1$L)::int,0)
        ELSE nullif((visible_rows->i->>%1$L)::int,0) END',field);
   IF length(src)-length(replace(src,anchor,''))<>length(anchor)
   THEN RAISE EXCEPTION 'TIER_TICKET_DRAFT_CHANGED: %',field; END IF;
   src:=replace(src,anchor,format('CASE WHEN item ? %1$L THEN (item->>%1$L)::int
        ELSE (visible_rows->i->>%1$L)::int END',field));
 END LOOP;
 EXECUTE src;
 PERFORM platform_private.install_tier_daily_ticket_settings('public');
 FOR scope IN SELECT runtime_schema FROM platform_private.tenants WHERE runtime_schema IS NOT NULL ORDER BY runtime_schema
 LOOP
   PERFORM platform_private.install_tier_daily_ticket_settings(scope);
 END LOOP;
END $rollout$;

ALTER FUNCTION public.platform_provision_business(uuid) RENAME TO platform_provision_before_daily_ticket_settings;
REVOKE ALL ON FUNCTION public.platform_provision_before_daily_ticket_settings(uuid) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.platform_provision_business(p_tenant_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $provision$
DECLARE scope text;
BEGIN
 PERFORM public.platform_provision_before_daily_ticket_settings(p_tenant_id);
 SELECT runtime_schema INTO STRICT scope FROM platform_private.tenants WHERE id=p_tenant_id;
 PERFORM platform_private.install_tier_daily_ticket_settings(scope);
END $provision$;
REVOKE ALL ON FUNCTION public.platform_provision_business(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_provision_business(uuid) TO service_role;

NOTIFY pgrst,'reload schema';

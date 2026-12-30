-- #449. Limit the original member activity to its selected service days.
-- #448 still validates the owner, technician, party, services, amount and
-- tier. Use each existing booking date, never the clock or a new client field.
CREATE FUNCTION platform_private.install_activity_usable_day(p_schema text)
RETURNS void LANGUAGE plpgsql SET search_path='' AS $install$
DECLARE source text; anchor text; guarded text;
BEGIN
 IF p_schema IS NULL OR (p_schema<>'public' AND NOT EXISTS (
   SELECT FROM platform_private.tenants t WHERE t.runtime_schema=p_schema
    AND p_schema='business_'||replace(t.id::text,'-','')
 )) THEN RAISE EXCEPTION 'PLATFORM_INVALID_BUSINESS_SCHEMA'; END IF;
 IF NOT EXISTS(SELECT FROM pg_catalog.pg_attribute
    WHERE attrelid=format('%I.calendar_items',p_schema)::regclass AND attname='usable_dates'
      AND atttypid='jsonb'::regtype AND NOT attisdropped)
 THEN RAISE EXCEPTION 'OFFER_USABLE_DATES_SCHEMA_CHANGED'; END IF;

 -- Keep NULL as the complete original period. Filter before collecting the
 -- qualifying activities so an unselected date earns neither award type.
 source:=pg_get_functiondef(format('%I.award_booking_tier_activity_bonus()',p_schema)::regprocedure);
 anchor:='AND c.starts_on<=v_date AND coalesce(c.ends_on,c.starts_on)>=v_date';
 guarded:=anchor||$day$
          AND (c.usable_dates IS NULL OR platform_private.offer_usable_on(c.usable_dates,v_date))$day$;
 IF strpos(source,guarded)=0 THEN
  EXECUTE platform_private.booking_roster_replace_once(source,anchor,guarded);
 END IF;

 -- Only merchant schemas have the read-only owner quote.
 IF p_schema='public' THEN RETURN; END IF;
 source:=pg_get_functiondef(format('%I.booking_owner_activity_reward_preview(uuid,uuid,date,integer,jsonb)',p_schema)::regprocedure);
 anchor:='AND c.starts_on<=p_date AND coalesce(c.ends_on,c.starts_on)>=p_date';
 guarded:=anchor||$day$
      AND (c.usable_dates IS NULL OR platform_private.offer_usable_on(c.usable_dates,p_date))$day$;
 IF strpos(source,guarded)=0 THEN
  EXECUTE platform_private.booking_roster_replace_once(source,anchor,guarded);
 END IF;
END $install$;
REVOKE ALL ON FUNCTION platform_private.install_activity_usable_day(text) FROM PUBLIC,anon,authenticated,service_role;

DO $rollout$
DECLARE scope text;
BEGIN
 LOCK TABLE platform_private.tenants IN SHARE ROW EXCLUSIVE MODE;
 PERFORM platform_private.install_activity_usable_day('public');
 FOR scope IN SELECT runtime_schema FROM platform_private.tenants WHERE runtime_schema IS NOT NULL ORDER BY runtime_schema LOOP
  PERFORM platform_private.install_activity_usable_day(scope);
 END LOOP;
END $rollout$;

-- The initial tenant row trigger creates the date columns before the quote
-- exists. Finish after all prior provisioning steps, including on retries.
ALTER FUNCTION public.platform_provision_business(uuid) RENAME TO platform_provision_before_activity_usable_day;
REVOKE ALL ON FUNCTION public.platform_provision_before_activity_usable_day(uuid) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.platform_provision_business(p_tenant_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $provision$
DECLARE scope text;
BEGIN
 PERFORM public.platform_provision_before_activity_usable_day(p_tenant_id);
 SELECT runtime_schema INTO STRICT scope FROM platform_private.tenants WHERE id=p_tenant_id;
 PERFORM platform_private.install_activity_usable_day(scope);
END $provision$;
REVOKE ALL ON FUNCTION public.platform_provision_business(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_provision_business(uuid) TO service_role;

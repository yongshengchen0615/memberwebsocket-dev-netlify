-- #449. NULL retains the legacy inclusive range. No historical rewrite or new
-- endpoint. Do not enable writes until every eligibility/award path is ready.
CREATE FUNCTION platform_private.offer_usable_dates_enabled()
RETURNS boolean LANGUAGE sql STABLE SET search_path='' AS $$SELECT false$$;
REVOKE ALL ON FUNCTION platform_private.offer_usable_dates_enabled() FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION platform_private.guard_offer_usable_dates()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE
 previous jsonb; last_day date; tenant_id uuid; window_ record; roster jsonb;
BEGIN
 IF TG_OP='UPDATE' THEN previous:=OLD.usable_dates; END IF;
 IF NEW.usable_dates IS NULL AND previous IS NULL THEN RETURN NEW; END IF;
 IF NEW.usable_dates IS DISTINCT FROM previous AND platform_private.offer_usable_dates_enabled() IS NOT TRUE THEN
  RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED';
 END IF;
 -- Removing a selection widens the offer. Require the same merchant
 -- authorization as adding dates, even if the caller is an older editor.
 IF NEW.usable_dates IS DISTINCT FROM previous AND TG_TABLE_SCHEMA<>'public' THEN
  SELECT t.id INTO tenant_id FROM platform_private.tenants t
  JOIN platform_private.admin_qualifications q ON q.applicant_line_user_id=t.owner_line_user_id AND q.status='approved'
  WHERE t.runtime_schema=TG_TABLE_SCHEMA AND t.runtime_schema='business_'||replace(t.id::text,'-','')
   AND t.status='active' AND (t.expires_at IS NULL OR t.expires_at>clock_timestamp())
   AND t.features->'booking'='true'::jsonb AND t.features->'technician' IS DISTINCT FROM 'false'::jsonb
   AND t.features->(CASE TG_TABLE_NAME WHEN 'calendar_items' THEN 'calendar' WHEN 'event_tickets' THEN 'events' END)='true'::jsonb;
  IF tenant_id IS NULL THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;
 END IF;
 IF NEW.usable_dates IS NULL THEN RETURN NEW; END IF;

 last_day:=NEW.ends_on;
 IF TG_TABLE_NAME='calendar_items' THEN
  IF NEW.starts_on IS NULL OR NEW.item_type IS DISTINCT FROM 'event' OR NEW.source_event_ticket_id IS NOT NULL
     OR coalesce(NEW.link_url,'')~'[?&]source=event-ticket-calendar(&|$)' THEN
   RAISE EXCEPTION 'PLATFORM_INVALID_INPUT';
  END IF;
  IF TG_OP='UPDATE' AND (OLD.source_event_ticket_id IS NOT NULL OR
      coalesce(OLD.link_url,'')~'[?&]source=event-ticket-calendar(&|$)') THEN
   RAISE EXCEPTION 'PLATFORM_INVALID_INPUT';
  END IF;
  last_day:=coalesce(last_day,NEW.starts_on);
 ELSIF TG_TABLE_NAME='event_tickets' THEN
  IF NEW.ticket_type IS NULL OR NEW.ticket_type NOT IN ('coupon','lottery')
     OR NEW.referral_source_event_ticket_id IS NOT NULL OR NEW.fixed_ticket_template_id IS NOT NULL THEN
   RAISE EXCEPTION 'PLATFORM_INVALID_INPUT';
  END IF;
  IF TG_OP='UPDATE' AND (OLD.referral_source_event_ticket_id IS NOT NULL OR OLD.fixed_ticket_template_id IS NOT NULL
     OR OLD.ticket_type IN ('membership_join','referral')) THEN
   RAISE EXCEPTION 'PLATFORM_INVALID_INPUT';
  END IF;
 ELSE RAISE EXCEPTION 'PLATFORM_INVALID_INPUT';
 END IF;

 -- Validate the final row, including old clients changing a range without
 -- sending usableDates. Never silently truncate a selection or widen to NULL.
 IF jsonb_typeof(NEW.usable_dates)<>'array' OR NEW.usable_dates='[]' THEN
  RAISE EXCEPTION 'PLATFORM_INVALID_INPUT';
 END IF;
 IF EXISTS(
  SELECT FROM (
   SELECT value AS d,lag(value) OVER (ORDER BY ord) AS prior
   FROM jsonb_array_elements_text(NEW.usable_dates) WITH ORDINALITY AS days(value,ord)
  ) a WHERE d IS NULL OR d !~ '^[1-9][0-9]{3}-[0-9]{2}-[0-9]{2}$' OR d::date<NEW.starts_on
    OR d::date>last_day OR d::date<=prior::date
 ) THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 IF NEW.usable_dates IS NOT DISTINCT FROM previous THEN RETURN NEW; END IF;

 -- Only merchant schemas have a #505 leave calendar. Never use a tenant
 -- chosen in the request or treat an unreadable schedule as permission.
 IF TG_TABLE_SCHEMA='public' THEN
  IF EXISTS(SELECT FROM public.booking_settings WHERE id=1 AND cardinality(primary_technician_ids)>0)
   THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;
  RETURN NEW;
 END IF;

 -- Keep a previously saved selection when leave is added later. One lookup
 -- per touched year, within the existing leave RPC's 366-day limit.
 FOR window_ IN
  WITH added AS (
   SELECT value::date AS d FROM jsonb_array_elements_text(NEW.usable_dates)
   EXCEPT SELECT value::date FROM jsonb_array_elements_text(previous)
  )
  SELECT min(d) AS first_day,max(d) AS final_day,array_agg(d) AS dates FROM added GROUP BY extract(year FROM d)
 LOOP
  roster:=public.platform_admin_booking_activity_exclusive_leave_calendar(tenant_id,window_.first_day,window_.final_day);
  IF roster->>'scope' IS DISTINCT FROM 'activity-exclusive'
    OR jsonb_typeof(roster->'technicianIds') IS DISTINCT FROM 'array'
    OR jsonb_typeof(roster->'technicianLeaves') IS DISTINCT FROM 'array'
  THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;
  IF jsonb_array_length(roster->'technicianIds')>0 AND EXISTS(
   SELECT FROM unnest(window_.dates) d
   WHERE NOT EXISTS(
    SELECT FROM jsonb_array_elements_text(roster->'technicianIds') tech
    WHERE NOT EXISTS(
     SELECT FROM jsonb_array_elements(roster->'technicianLeaves') l
     WHERE l->>'technicianId'=tech AND d BETWEEN (l->>'startDate')::date AND (l->>'endDate')::date
    )
   )
  ) THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 END LOOP;
 RETURN NEW;
EXCEPTION WHEN invalid_datetime_format OR datetime_field_overflow THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT';
END $fn$;
REVOKE ALL ON FUNCTION platform_private.guard_offer_usable_dates() FROM PUBLIC,anon,authenticated,service_role;

-- Patch only the original insert/update in the canonical batch transaction.
-- Existing locks, bonus wrapper, versions and row authorization remain intact.
CREATE FUNCTION platform_private.install_offer_usable_dates(p_schema text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE d text; target text;
BEGIN
 IF p_schema IS NULL OR (p_schema<>'public' AND NOT EXISTS(
  SELECT FROM platform_private.tenants t WHERE t.runtime_schema=p_schema AND p_schema='business_'||replace(t.id::text,'-','')
 )) THEN RAISE EXCEPTION 'PLATFORM_INVALID_BUSINESS_SCHEMA'; END IF;
 FOREACH target IN ARRAY ARRAY['calendar_items','event_tickets'] LOOP
  EXECUTE format('ALTER TABLE %I.%I ADD COLUMN IF NOT EXISTS usable_dates jsonb',p_schema,target);
  IF NOT EXISTS(SELECT FROM pg_catalog.pg_attribute
   WHERE attrelid=format('%I.%I',p_schema,target)::regclass AND attname='usable_dates'
     AND atttypid='jsonb'::regtype AND NOT attnotnull AND NOT atthasdef AND NOT attisdropped)
  THEN RAISE EXCEPTION 'OFFER_USABLE_DATES_SCHEMA_CHANGED'; END IF;
  -- Skip the procedure entirely for historic rows and unselected offers.
  EXECUTE format('CREATE OR REPLACE TRIGGER guard_offer_dates_insert BEFORE INSERT ON %I.%I
    FOR EACH ROW WHEN (NEW.usable_dates IS NOT NULL)
    EXECUTE FUNCTION platform_private.guard_offer_usable_dates()',p_schema,target);
  EXECUTE format('CREATE OR REPLACE TRIGGER guard_offer_dates_update BEFORE UPDATE ON %I.%I
    FOR EACH ROW WHEN (NEW.usable_dates IS NOT NULL OR OLD.usable_dates IS NOT NULL)
    EXECUTE FUNCTION platform_private.guard_offer_usable_dates()',p_schema,target);
 END LOOP;
 d:=pg_get_functiondef(format('%I.apply_calendar_batch(text,jsonb)',p_schema)::regprocedure);
 IF strpos(d,$signature$usable_dates = case when v_item ? 'usableDates'$signature$)>0 THEN
  IF strpos(d,$signature$nullif(v_item->'usableDates','null'::jsonb), v_id,$signature$)=0 OR
     strpos(d,$signature$if v_item ? 'usableDates' and v_expected is null$signature$)=0
  THEN RAISE EXCEPTION 'OFFER_USABLE_DATES_WRITER_CHANGED'; END IF;
  RETURN;
 END IF;
 d:=platform_private.booking_roster_replace_once(d,
  $old$calendar_item_id, title, item_type, description, starts_on, ends_on,$old$,
  $new$usable_dates, calendar_item_id, title, item_type, description, starts_on, ends_on,$new$);
 d:=platform_private.booking_roster_replace_once(d,
  $old$v_id, trim(v_item->>'title'), v_item->>'itemType',$old$,
  $new$nullif(v_item->'usableDates','null'::jsonb), v_id, trim(v_item->>'title'), v_item->>'itemType',$new$);
 d:=platform_private.booking_roster_replace_once(d,
  $old$title = trim(v_item->>'title'),$old$,
  $new$usable_dates = case when v_item ? 'usableDates' then nullif(v_item->'usableDates','null'::jsonb) else usable_dates end,
          title = trim(v_item->>'title'),$new$);
 d:=platform_private.booking_roster_replace_once(d,
  $old$if not exists(select 1 from $old$||format('%I',p_schema)||$old$.calendar_items where calendar_item_id = v_id for update) then
          raise exception 'CALENDAR_ITEM_NOT_FOUND';$old$,
  $new$if v_item ? 'usableDates' and v_expected is null then raise exception 'CONFLICT'; end if;
        if not exists(select 1 from $new$||format('%I',p_schema)||$new$.calendar_items where calendar_item_id = v_id for update) then
          raise exception 'CALENDAR_ITEM_NOT_FOUND';$new$);
 EXECUTE d;
END $fn$;

CREATE FUNCTION platform_private.provision_offer_usable_dates()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
BEGIN
 IF NEW.runtime_schema IS NOT NULL AND (TG_OP='INSERT' OR NEW.runtime_schema IS DISTINCT FROM OLD.runtime_schema) THEN
  PERFORM platform_private.install_offer_usable_dates(NEW.runtime_schema);
 END IF;
 RETURN NULL;
END $fn$;
REVOKE ALL ON FUNCTION platform_private.install_offer_usable_dates(text),
 platform_private.provision_offer_usable_dates() FROM PUBLIC,anon,authenticated,service_role;
DO $install$
DECLARE merchant record;
BEGIN
 -- Serialize activation writes before the tenant scan. Match CREATE TRIGGER's
 -- lock through release commit, without blocking tenant reads or row locks.
 LOCK TABLE platform_private.tenants IN SHARE ROW EXCLUSIVE MODE;
 PERFORM platform_private.install_offer_usable_dates('public');
 FOR merchant IN SELECT runtime_schema FROM platform_private.tenants WHERE runtime_schema IS NOT NULL ORDER BY runtime_schema LOOP
  PERFORM platform_private.install_offer_usable_dates(merchant.runtime_schema);
 END LOOP;
END $install$;
CREATE TRIGGER zzzz_offer_usable_dates AFTER INSERT OR UPDATE OF runtime_schema
 ON platform_private.tenants FOR EACH ROW EXECUTE FUNCTION platform_private.provision_offer_usable_dates();

-- Root settings use the same row guards. Bind dates to the original write,
-- never to a second UPDATE after claims, audit, mirror sync or replay checks.
DO $root$
DECLARE d text;
BEGIN
 d:=pg_get_functiondef('public.platform_root_merchant_member_activities(text,text,timestamptz,text,timestamptz,uuid,text,jsonb)'::regprocedure);
 d:=platform_private.booking_roster_replace_once(d,
  $old$p_activity-ARRAY['title','description',$old$,
  $new$p_activity-ARRAY['usableDates','title','description',$new$);
 -- Only live writes have a separate date guard. Keep the shared validators
 -- unchanged so a draft can never silently accept an unsupported date list.
 d:=platform_private.booking_roster_replace_once(d,
  $old$PERFORM platform_private.validate_root_member_activity(p_activity);$old$,
  $new$PERFORM platform_private.validate_root_member_activity(p_activity-'usableDates');$new$);
 EXECUTE d;

 d:=pg_get_functiondef('public.platform_root_merchant_event_tickets(text,text,timestamptz,text,timestamptz,uuid,text,jsonb)'::regprocedure);
 d:=platform_private.booking_roster_replace_once(d,
  $old$validated:=platform_private.validate_root_event_ticket_payload(p_event);$old$,
  $new$validated:=platform_private.validate_root_event_ticket_payload(
    CASE WHEN jsonb_typeof(p_event)='object' THEN p_event-'usableDates' ELSE p_event END);$new$);
 d:=platform_private.booking_roster_replace_once(d,
  $old$event_tickets(event_ticket_id,title,$old$,
  $new$event_tickets(usable_dates,event_ticket_id,title,$new$);
 d:=platform_private.booking_roster_replace_once(d,
  $old$VALUES(coalesce($9,%1$I.new_public_id('EVT')),$old$,
  $new$VALUES(nullif($10->'usableDates','null'::jsonb),coalesce($9,%1$I.new_public_id('EVT')),$new$);
 d:=platform_private.booking_roster_replace_once(d,
  $old$INTO saved USING norm,rules,starts,ends,validity,days,capacity,p_actor,draft_id;$old$,
  $new$INTO saved USING norm,rules,starts,ends,validity,days,capacity,p_actor,draft_id,p_event;$new$);
 d:=platform_private.booking_roster_replace_once(d,
  $old$event_tickets SET title=$1->>'title',$old$,
  $new$event_tickets SET usable_dates=CASE WHEN $10 ? 'usableDates' THEN nullif($10->'usableDates','null'::jsonb) ELSE usable_dates END,
      title=$1->>'title',$new$);
 d:=platform_private.booking_roster_replace_once(d,
  $old$validity,days,capacity,p_actor,p_ticket_id;$old$,
  $new$validity,days,capacity,p_actor,p_ticket_id,p_event;$new$);
 EXECUTE d;

 d:=pg_get_functiondef('public.platform_root_native_admin_offers(text,text,text,jsonb)'::regprocedure);
 d:=platform_private.booking_roster_replace_once(d,
  $old$ profile:=t.runtime_schema;$old$,
  $new$ profile:=t.runtime_schema;
 IF (p_input->'offer') ? 'usableDates' AND
    (p_input->'draftOnly'='true'::jsonb OR p_input->'calendarDraftOnly'='true'::jsonb)
 THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;$new$);
 d:=platform_private.booking_roster_replace_once(d,
  $old$SELECT id,event_ticket_id,title,ticket_type,$old$,
  $new$SELECT id,usable_dates,fixed_ticket_template_id,referral_source_event_ticket_id,event_ticket_id,title,ticket_type,$new$);
 d:=platform_private.booking_roster_replace_once(d,
  $old$SELECT calendar_item_id,title,item_type,$old$,
  $new$SELECT usable_dates,source_event_ticket_id,calendar_item_id,title,item_type,$new$);
 EXECUTE d;
END $root$;
NOTIFY pgrst,'reload schema';

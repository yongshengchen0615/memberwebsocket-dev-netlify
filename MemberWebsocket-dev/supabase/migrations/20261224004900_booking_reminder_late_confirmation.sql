-- A pending reservation can become confirmed after its chosen reminder point.
-- Queue only that reservation in its existing outbox on the confirmed transition.
-- The normal reminder worker, dispatch eligibility and cron remain authoritative.
CREATE FUNCTION platform_private.enqueue_late_booking_reminder()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $trigger$
DECLARE tenant uuid; queued integer; queue_schema text; queue_name text;
BEGIN
 IF OLD.status IS NOT DISTINCT FROM NEW.status OR NEW.status <> 'confirmed'
    OR NOT NEW.reminder_enabled OR NEW.reminder_lead_hours IS NULL
    OR NEW.cancellation_requested_at IS NOT NULL
    OR NEW.start_at <= now() AT TIME ZONE 'Asia/Taipei'
    OR platform_private.booking_reminder_due(NEW.start_at,NEW.reminder_time,NEW.reminder_lead_hours)>now()
 THEN RETURN NEW; END IF;
 IF TG_TABLE_SCHEMA='public' THEN
   queue_schema:='booking_notifications'; queue_name:='enqueue_late_confirmed_reminder';
 ELSE
   SELECT id INTO tenant FROM platform_private.tenants WHERE runtime_schema=TG_TABLE_SCHEMA;
   IF tenant IS NULL OR TG_TABLE_SCHEMA !~ '^business_[a-f0-9]{32}$' THEN
     RAISE EXCEPTION 'BUSINESS_SCHEMA_INVALID';
   END IF;
   queue_schema:=TG_TABLE_SCHEMA; queue_name:='notice_enqueue_late_confirmed_reminder';
 END IF;
 EXECUTE format('SELECT %I.%I($1)',queue_schema,queue_name) INTO queued USING NEW.id;
 IF queued>0 THEN
   -- pg_net queues an asynchronous wake only after the surrounding transaction
   -- commits; failure to wake must not roll back an already queued reminder.
   BEGIN
     IF tenant IS NULL THEN PERFORM booking_notifications.dispatch(20);
     ELSE PERFORM public.platform_dispatch_booking(tenant); END IF;
   EXCEPTION WHEN OTHERS THEN
     RAISE LOG 'booking reminder wake deferred to existing scheduler';
   END;
 END IF;
 RETURN NEW;
END $trigger$;
REVOKE ALL ON FUNCTION platform_private.enqueue_late_booking_reminder() FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION platform_private.install_late_booking_reminder(p_schema text)
RETURNS void LANGUAGE plpgsql SET search_path='' AS $install$
DECLARE queue_schema text; sync_name text; queue_name text; config_name text;
  source text; insert_sql text; anchor constant text:='where b.status = ''confirmed'' and b.cancellation_requested_at is null';
BEGIN
 IF p_schema IS NULL OR (p_schema<>'public' AND
    (p_schema !~ '^business_[a-f0-9]{32}$' OR
    NOT EXISTS(SELECT 1 FROM platform_private.tenants WHERE runtime_schema=p_schema)))
 THEN RAISE EXCEPTION 'BUSINESS_SCHEMA_INVALID'; END IF;
 IF p_schema='public' THEN
   queue_schema:='booking_notifications'; sync_name:='sync_day_before_reminders';
   queue_name:='enqueue_late_confirmed_reminder'; config_name:='config';
 ELSE
   queue_schema:=p_schema; sync_name:='notice_sync_day_before_reminders';
   queue_name:='notice_enqueue_late_confirmed_reminder'; config_name:='notice_config';
 END IF;
 -- Reuse precisely the installed reminder insertion, including its template,
 -- member eligibility, partial unique event key and unattempted-only update.
 -- Fail the migration if that contract is absent instead of inventing a second
 -- implementation. The new function narrows the existing insert to one ID.
 SELECT pg_get_functiondef(to_regprocedure(format('%I.%I()',queue_schema,sync_name))) INTO source;
 insert_sql:=substring(source from '(?s)(insert into.*?;)[[:space:]]+get diagnostics v_count = row_count;');
 IF insert_sql IS NULL OR
    length(insert_sql)-length(replace(insert_sql,anchor,''))<>length(anchor) OR
    strpos(insert_sql,'platform_private.booking_reminder_due(')=0 OR
    strpos(insert_sql,':reminder:day_before')=0 OR
    strpos(insert_sql,'first_attempt_at is null')=0
 THEN RAISE EXCEPTION 'BOOKING_REMINDER_LATE_INSERT_CONTRACT_CHANGED'; END IF;
 insert_sql:=replace(insert_sql,anchor,
   anchor||' and b.id=p_booking and b.reminder_lead_hours is not null and platform_private.booking_reminder_due(b.start_at,b.reminder_time,b.reminder_lead_hours)<=now()');
 EXECUTE format($ddl$
 CREATE OR REPLACE FUNCTION %1$I.%2$I(p_booking uuid)
 RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $enqueue$
 DECLARE v_count integer:=0; v_today date:=(now() AT TIME ZONE 'Asia/Taipei')::date;
 BEGIN
   IF NOT coalesce((SELECT enabled FROM %1$I.%3$I WHERE id),false) THEN RETURN 0; END IF;
   %4$s
   GET DIAGNOSTICS v_count = ROW_COUNT;
   RETURN v_count;
 END $enqueue$;
 $ddl$,queue_schema,queue_name,config_name,insert_sql);
 EXECUTE format('REVOKE ALL ON FUNCTION %I.%I(uuid) FROM PUBLIC,anon,authenticated,service_role',queue_schema,queue_name);
 EXECUTE format('DROP TRIGGER IF EXISTS booking_late_reminder_on_confirm ON %I.bookings',p_schema);
 EXECUTE format('CREATE TRIGGER booking_late_reminder_on_confirm AFTER UPDATE OF status ON %I.bookings FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status AND NEW.status = ''confirmed'') EXECUTE FUNCTION platform_private.enqueue_late_booking_reminder()',p_schema);
END $install$;
REVOKE ALL ON FUNCTION platform_private.install_late_booking_reminder(text) FROM PUBLIC,anon,authenticated,service_role;

DO $apply$
DECLARE scope text;
BEGIN
 PERFORM platform_private.install_late_booking_reminder('public');
 FOR scope IN SELECT runtime_schema FROM platform_private.tenants
   WHERE runtime_schema ~ '^business_[a-f0-9]{32}$' ORDER BY runtime_schema
 LOOP
   IF to_regclass(format('%I.bookings',scope)) IS NOT NULL THEN
     PERFORM platform_private.install_late_booking_reminder(scope);
   END IF;
 END LOOP;
END $apply$;

ALTER FUNCTION public.platform_provision_business(uuid) RENAME TO platform_provision_business_before_late_reminder;
REVOKE ALL ON FUNCTION public.platform_provision_business_before_late_reminder(uuid) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.platform_provision_business(p_tenant_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $provision$
DECLARE scope text;
BEGIN
 PERFORM public.platform_provision_business_before_late_reminder(p_tenant_id);
 SELECT runtime_schema INTO STRICT scope FROM platform_private.tenants WHERE id=p_tenant_id;
 PERFORM platform_private.install_late_booking_reminder(scope);
END $provision$;
REVOKE ALL ON FUNCTION public.platform_provision_business(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_provision_business(uuid) TO service_role;

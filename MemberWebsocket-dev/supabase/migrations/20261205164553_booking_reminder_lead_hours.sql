-- Relative member reminder, using the existing tenant outbox and dispatcher.
-- NULL preserves the persisted legacy fixed clock time, with no backfill.
CREATE FUNCTION platform_private.booking_reminder_due(p_start timestamp,p_clock time,p_hours integer)
RETURNS timestamptz LANGUAGE sql IMMUTABLE SET search_path='' AS $due$
 SELECT CASE WHEN p_hours IS NULL
   THEN ((p_start::date-1)+p_clock) AT TIME ZONE 'Asia/Taipei'
   ELSE (p_start - make_interval(hours=>p_hours)) AT TIME ZONE 'Asia/Taipei'
 END
$due$;
REVOKE ALL ON FUNCTION platform_private.booking_reminder_due(timestamp,time,integer) FROM PUBLIC,anon,authenticated,service_role;

-- Tenant provisioning first copies the old bodies, then attaches tenant-local
-- suspension and edit-audit guards to those bodies. Keep that input stable:
-- copying the public compatibility adapters (or the public relative overload
-- before tenant guards run) would break or bypass that historical sequence.
DO $provisioning_templates$
DECLARE v_source text; v_templates jsonb; v_search_path text:=current_setting('search_path');
 v_filter constant text:=$a$where n.nspname='public' and p.proname in ($a$;
 v_writer constant text:='pg_catalog.pg_get_functiondef(v_fn.oid)';
 v_sync constant text:='pg_catalog.pg_get_functiondef(v_sync)';
 v_guard constant text:='pg_catalog.pg_get_functiondef(v_guard)';
BEGIN
 PERFORM set_config('search_path','',true);
 SELECT pg_get_functiondef('platform_private.install_booking_reminder(text)'::regprocedure) INTO STRICT v_source;
 IF (length(v_source)-length(replace(v_source,v_filter,'')))<>length(v_filter)
 OR (length(v_source)-length(replace(v_source,v_writer,'')))<>length(v_writer)
 OR (length(v_source)-length(replace(v_source,v_sync,'')))<>length(v_sync)
 OR (length(v_source)-length(replace(v_source,v_guard,'')))<>length(v_guard)
 THEN RAISE EXCEPTION 'BOOKING_REMINDER_PROVISIONER_ANCHOR_MISMATCH'; END IF;
 SELECT jsonb_object_agg(p.proname,pg_get_functiondef(p.oid)) INTO STRICT v_templates
 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
 WHERE (n.nspname='public' AND (p.proargnames[p.pronargs]='p_reminder_time' AND p.proname IN
    ('create_booking_bundle_with_benefits_reminder','update_booking_bundle_with_benefits_reminder',
     'create_booking_bundle_with_contact_reminder','update_booking_bundle_with_contact_reminder',
     'create_group_booking_with_benefits_reminder_v2','update_group_booking_with_benefits_reminder_v2',
     'create_friend_booking_with_reminder') OR p.oid='public.skip_invalid_booking_reminder(uuid,integer)'::regprocedure))
    OR p.oid='booking_notifications.sync_day_before_reminders()'::regprocedure;
 EXECUTE format('CREATE FUNCTION platform_private.booking_reminder_provisioning_source(p_name text)
   RETURNS text LANGUAGE sql IMMUTABLE SET search_path='''' AS %L',
   format('SELECT %L::jsonb ->> p_name',v_templates::text));
 REVOKE ALL ON FUNCTION platform_private.booking_reminder_provisioning_source(text) FROM PUBLIC,anon,authenticated,service_role;
 v_source:=replace(v_source,v_filter,$a$where n.nspname='public' and p.proargnames[p.pronargs]='p_reminder_time' and p.proname in ($a$);
 v_source:=replace(v_source,v_writer,'platform_private.booking_reminder_provisioning_source(v_fn.proname::text)');
 v_source:=replace(v_source,v_sync,$a$platform_private.booking_reminder_provisioning_source('sync_day_before_reminders')$a$);
 v_source:=replace(v_source,v_guard,$a$platform_private.booking_reminder_provisioning_source('skip_invalid_booking_reminder')$a$);
 EXECUTE v_source;
 PERFORM set_config('search_path',v_search_path,true);
END $provisioning_templates$;

CREATE FUNCTION platform_private.install_booking_reminder_lead_hours(p_schema text)
RETURNS void LANGUAGE plpgsql SET search_path='' AS $install$
DECLARE f record; v_src text; v_args text; v_pat text; v_name text; v_sync_schema text;
 v_old_due text:=$a$((b.start_at::date - 1) + b.reminder_time) at time zone 'Asia/Taipei'$a$;
 v_new_due text:='platform_private.booking_reminder_due(b.start_at,b.reminder_time,b.reminder_lead_hours)';
 v_old_guard text:=$a$(now() at time zone 'Asia/Taipei')::date = v_start::date - 1
       and now() >= v_due$a$;
BEGIN
 IF p_schema IS NULL OR (p_schema<>'public' AND
    (p_schema !~ '^business_[a-f0-9]{32}$'
     OR NOT EXISTS(SELECT 1 FROM platform_private.tenants t WHERE t.runtime_schema=p_schema))) THEN
   RAISE EXCEPTION 'BUSINESS_SCHEMA_INVALID';
 END IF;
 EXECUTE format('ALTER TABLE %I.bookings ADD COLUMN IF NOT EXISTS reminder_lead_hours integer
   CHECK (reminder_lead_hours IS NULL OR (reminder_lead_hours BETWEEN 1 AND 24 AND reminder_enabled))',p_schema);

 -- Preserve the current tenant-native wrappers, authorization, transaction,
 -- write ordering and idempotent replay. Keep their old parameter contract as
 -- a NULL-hours adapter; the new parameter is mandatory (nullable, no default).
 FOR f IN SELECT p.oid,p.proname,p.pronargs,
       pg_catalog.pg_get_function_identity_arguments(p.oid) args,pg_catalog.oidvectortypes(p.proargtypes) types
     FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname=p_schema AND p.proargnames[p.pronargs]='p_reminder_time'
      AND p.proname IN ('create_booking_bundle_with_benefits_reminder','update_booking_bundle_with_benefits_reminder',
      'create_booking_bundle_with_contact_reminder','update_booking_bundle_with_contact_reminder',
      'create_group_booking_with_benefits_reminder_v2','update_group_booking_with_benefits_reminder_v2',
      'create_friend_booking_with_reminder')
 LOOP
   IF to_regprocedure(format('%I.%I(%s,integer)',p_schema,f.proname,f.types)) IS NULL THEN
     v_src:=pg_get_functiondef(f.oid);
     v_pat:=f.args||')';
     IF strpos(v_src,v_pat)=0 OR strpos(v_src,'extract(second from p_reminder_time) <> 0 then')=0
       OR strpos(v_src,'reminder_time = p_reminder_time')=0
       OR regexp_count(v_src,$a$\(\(\(v_booking\.start_at::date - 1\) \+ p_reminder_time\)\s+at time zone 'Asia/Taipei'\)$a$)<>1
       OR (f.proname LIKE 'create_%' AND (strpos(v_src,'v_prior_time time;')=0
         OR strpos(v_src,'b.reminder_enabled, b.reminder_time')=0
         OR strpos(v_src,'into v_prior_id, v_prior_enabled, v_prior_time')=0
         OR strpos(v_src,'v_prior_time is distinct from p_reminder_time')=0))
     THEN RAISE EXCEPTION 'BOOKING_REMINDER_ADAPTER_ANCHOR_MISMATCH: %',f.proname; END IF;
     v_src:=replace(v_src,v_pat,f.args||', p_reminder_lead_hours integer)');
     v_src:=replace(v_src,'extract(second from p_reminder_time) <> 0 then',
       'extract(second from p_reminder_time) <> 0
     or (p_reminder_lead_hours is not null and (not p_reminder_enabled or p_reminder_lead_hours not between 1 and 24)) then');
     v_src:=replace(v_src,'reminder_time = p_reminder_time','reminder_time = p_reminder_time,
         reminder_lead_hours = p_reminder_lead_hours');
     v_src:=regexp_replace(v_src,$a$\(\(\(v_booking\.start_at::date - 1\) \+ p_reminder_time\)\s+at time zone 'Asia/Taipei'\)$a$,
       'platform_private.booking_reminder_due(v_booking.start_at,p_reminder_time,p_reminder_lead_hours)');
     IF f.proname LIKE 'create_%' THEN
       v_src:=replace(v_src,'v_prior_time time;','v_prior_time time; v_prior_lead integer;');
       v_src:=replace(v_src,'b.reminder_enabled, b.reminder_time','b.reminder_enabled, b.reminder_time, b.reminder_lead_hours');
       v_src:=replace(v_src,'into v_prior_id, v_prior_enabled, v_prior_time','into v_prior_id, v_prior_enabled, v_prior_time, v_prior_lead');
       v_src:=replace(v_src,'v_prior_time is distinct from p_reminder_time',
         'v_prior_time is distinct from p_reminder_time or v_prior_lead is distinct from p_reminder_lead_hours');
     END IF;
     EXECUTE v_src;
   END IF;
   EXECUTE format('REVOKE ALL ON FUNCTION %I.%I(%s,integer) FROM PUBLIC,anon,authenticated',p_schema,f.proname,f.types);
   EXECUTE format('GRANT EXECUTE ON FUNCTION %I.%I(%s,integer) TO service_role',p_schema,f.proname,f.types);
   SELECT string_agg('$'||n,',' ORDER BY n) INTO v_args FROM generate_series(1,f.pronargs::int) n;
   EXECUTE format($ddl$
    CREATE OR REPLACE FUNCTION %1$I.%2$I(%3$s) RETURNS %1$I.bookings
    LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $compat$
      BEGIN RETURN %1$I.%2$I(%4$s,NULL::integer); END
    $compat$
   $ddl$,p_schema,f.proname,f.args,v_args);
 END LOOP;
 IF p_schema='public' THEN
   v_sync_schema:='booking_notifications'; v_name:='sync_day_before_reminders';
 ELSE
   v_sync_schema:=p_schema; v_name:='notice_sync_day_before_reminders';
 END IF;
 SELECT pg_get_functiondef(to_regprocedure(format('%I.%I()',v_sync_schema,v_name))) INTO v_src;
 IF v_src IS NULL THEN RAISE EXCEPTION 'BOOKING_REMINDER_QUEUE_MISSING'; END IF;
 IF strpos(v_src,'platform_private.booking_reminder_due(')=0 THEN
   IF strpos(v_src,v_old_due)=0 OR strpos(v_src,'b.start_at::date = v_today + 1')=0
     OR strpos(v_src,'b.start_at::date > v_today')=0 OR strpos(v_src,':reminder:day_before')=0 THEN
     RAISE EXCEPTION 'BOOKING_REMINDER_QUEUE_ANCHOR_MISMATCH';
   END IF;
   v_src:=replace(v_src,v_old_due,v_new_due);
   v_src:=replace(v_src,'b.start_at::date > v_today',
     $a$((b.reminder_lead_hours IS NULL AND b.start_at::date > v_today)
        OR (b.reminder_lead_hours IS NOT NULL AND b.start_at > (now() AT TIME ZONE 'Asia/Taipei')))$a$);
   v_src:=replace(v_src,'b.start_at::date = v_today + 1',
     $a$((b.reminder_lead_hours IS NULL AND b.start_at::date = v_today + 1)
        OR (b.reminder_lead_hours IS NOT NULL
          AND b.start_at > (now() AT TIME ZONE 'Asia/Taipei')
          AND b.start_at <= (now() AT TIME ZONE 'Asia/Taipei')+interval '24 hours'))$a$);
   EXECUTE v_src;
 END IF;
 SELECT pg_get_functiondef(to_regprocedure(format('%I.skip_invalid_booking_reminder(uuid,integer)',p_schema))) INTO v_src;
 IF v_src IS NULL THEN RAISE EXCEPTION 'BOOKING_REMINDER_DISPATCH_GUARD_MISSING'; END IF;
 IF strpos(v_src,'platform_private.booking_reminder_due(')=0 THEN
   IF strpos(v_src,v_old_due)=0 OR strpos(v_src,v_old_guard)=0
     OR strpos(v_src,'v_due timestamptz;')=0 OR strpos(v_src,'into v_start, v_due, v_valid')=0
     THEN RAISE EXCEPTION 'BOOKING_REMINDER_GUARD_ANCHOR_MISMATCH'; END IF;
   v_src:=replace(v_src,'v_due timestamptz;','v_due timestamptz; v_hours integer;');
   v_src:=replace(v_src,v_old_due,v_new_due||', b.reminder_lead_hours');
   v_src:=replace(v_src,'into v_start, v_due, v_valid','into v_start, v_due, v_hours, v_valid');
   v_src:=replace(v_src,v_old_guard,$a$now() >= v_due AND (
       (v_hours IS NULL AND (now() AT TIME ZONE 'Asia/Taipei')::date = v_start::date - 1)
       OR (v_hours IS NOT NULL AND now() < (v_start AT TIME ZONE 'Asia/Taipei'))
    )$a$);
   EXECUTE v_src;
 END IF;
END $install$;
REVOKE ALL ON FUNCTION platform_private.install_booking_reminder_lead_hours(text) FROM PUBLIC,anon,authenticated,service_role;

DO $apply$
DECLARE scope text;
BEGIN
 PERFORM platform_private.install_booking_reminder_lead_hours('public');
 FOR scope IN SELECT runtime_schema FROM platform_private.tenants
    WHERE runtime_schema ~ '^business_[a-f0-9]{32}$' ORDER BY runtime_schema
 LOOP
  IF to_regclass(format('%I.bookings',scope)) IS NOT NULL THEN
   PERFORM platform_private.install_booking_reminder_lead_hours(scope);
  END IF;
 END LOOP;
END $apply$;

ALTER FUNCTION public.platform_provision_business(uuid) RENAME TO platform_provision_business_before_reminder_lead_hours;
REVOKE ALL ON FUNCTION public.platform_provision_business_before_reminder_lead_hours(uuid) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.platform_provision_business(p_tenant_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $provision$
DECLARE scope text;
BEGIN
 PERFORM public.platform_provision_business_before_reminder_lead_hours(p_tenant_id);
 SELECT runtime_schema INTO STRICT scope FROM platform_private.tenants WHERE id=p_tenant_id;
 PERFORM platform_private.install_booking_reminder_lead_hours(scope);
END $provision$;
REVOKE ALL ON FUNCTION public.platform_provision_business(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_provision_business(uuid) TO service_role;

-- Store a versioned delta for each selected day, not a second operating calendar.
CREATE TABLE platform_private.root_technician_vacation_drafts(
 tenant_id uuid NOT NULL REFERENCES platform_private.tenants(id) ON DELETE CASCADE,
 technician_id uuid NOT NULL,
 day date NOT NULL,
 on_leave boolean NOT NULL,
 original_leave_id uuid,
 original_source text,
 updated_by text NOT NULL,
 PRIMARY KEY(tenant_id,technician_id,day),
 CHECK((original_leave_id IS NULL)=(original_source IS NULL))
);
ALTER TABLE platform_private.root_technician_vacation_drafts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON platform_private.root_technician_vacation_drafts FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION platform_private.root_closed_technician_vacation_projection(p_tenant uuid,p_technician uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $fn$
 WITH bounds AS (SELECT timezone('Asia/Taipei',statement_timestamp())::date AS today),
 draft AS (SELECT d.* FROM platform_private.root_technician_vacation_drafts d
  WHERE d.tenant_id=p_tenant AND d.technician_id=p_technician),
 live AS (SELECT v.id,v.start_date,v.end_date,v.source FROM platform_private.technician_vacations v,bounds b
  WHERE v.tenant_id=p_tenant AND v.technician_id=p_technician AND v.archived_at IS NULL AND v.end_date>=b.today
    AND v.start_date<=b.today+730),
 calendar AS (SELECT coalesce(d.day,g.day) AS day,coalesce(v.id::text,'draft') AS key,
   CASE WHEN d.on_leave IS TRUE THEN 'admin' ELSE v.source END AS source
  FROM (live v CROSS JOIN bounds b CROSS JOIN LATERAL
    (SELECT greatest(v.start_date,b.today)+n AS day FROM generate_series(0,least(v.end_date,b.today+730)-greatest(v.start_date,b.today)) AS s(n)) g)
  FULL JOIN draft d ON g.day=d.day
  WHERE d.on_leave IS TRUE OR d.day IS NULL),
 islands AS (SELECT day,key,source,day-row_number() OVER(PARTITION BY key,source ORDER BY day)::int AS segment FROM calendar),
 ranges AS (SELECT min(day) AS first,max(day) AS last,key,source FROM islands GROUP BY key,source,segment)
 SELECT jsonb_build_object(
  'vacations',coalesce((SELECT jsonb_agg(jsonb_build_object('id',r.key||':'||to_char(r.first,'YYYY-MM-DD'),
   'startDate',to_char(r.first,'YYYY-MM-DD'),'endDate',to_char(r.last,'YYYY-MM-DD'),'source',r.source)
   ORDER BY r.first,r.key) FROM ranges r),'[]'::jsonb),
  'hasVacationDraft',EXISTS(SELECT 1 FROM draft),
  'vacationDraftConflict',EXISTS(SELECT 1 FROM draft d CROSS JOIN bounds b
   LEFT JOIN live v ON d.day BETWEEN v.start_date AND v.end_date
   WHERE d.day<b.today OR d.original_leave_id IS DISTINCT FROM v.id OR d.original_source IS DISTINCT FROM v.source),
  'fingerprint',encode(sha256(convert_to(jsonb_build_array(
   coalesce((SELECT jsonb_agg(to_jsonb(v) ORDER BY v.start_date,v.id) FROM live v),'[]'::jsonb),
   coalesce((SELECT jsonb_agg(jsonb_build_array(d.day,d.on_leave,d.original_leave_id,d.original_source)
    ORDER BY d.day) FROM draft d),'[]'::jsonb))::text,'UTF8')),'hex'));
$fn$;
REVOKE ALL ON FUNCTION platform_private.root_closed_technician_vacation_projection(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION platform_private.save_root_closed_technician_vacations(
 p_tenant uuid,p_technician uuid,p_actor text,p_action text,p_input jsonb
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE today date:=timezone('Asia/Taipei',clock_timestamp())::date; which text; val jsonb;
 dte date; days date[]:='{}'; desired boolean; actual_id uuid; actual_source text;
 stored platform_private.root_technician_vacation_drafts;
BEGIN
 IF p_action='vacation.discard-draft' THEN
  DELETE FROM platform_private.root_technician_vacation_drafts d WHERE d.tenant_id=p_tenant AND d.technician_id=p_technician;
  IF NOT FOUND THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
 ELSE
  IF p_action IS DISTINCT FROM 'vacation.save'
   OR jsonb_typeof(p_input->'addDates') IS DISTINCT FROM 'array'
   OR jsonb_typeof(p_input->'removeDates') IS DISTINCT FROM 'array'
  THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
  IF jsonb_array_length(p_input->'addDates')+jsonb_array_length(p_input->'removeDates') NOT BETWEEN 1 AND 62
  THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
  FOREACH which IN ARRAY ARRAY['addDates','removeDates'] LOOP
   desired:=which='addDates';
   FOR val IN SELECT value FROM jsonb_array_elements(p_input->which) LOOP
    IF jsonb_typeof(val) IS DISTINCT FROM 'string' OR (val#>>'{}') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
    BEGIN dte:=(val#>>'{}')::date;
    EXCEPTION WHEN datetime_field_overflow OR invalid_datetime_format THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END;
    IF dte<today OR dte>today+730 OR dte=ANY(days) THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
    days:=array_append(days,dte);
    SELECT v.id,v.source INTO actual_id,actual_source FROM platform_private.technician_vacations v
     WHERE v.tenant_id=p_tenant AND v.technician_id=p_technician AND v.archived_at IS NULL AND dte BETWEEN v.start_date AND v.end_date;
    SELECT * INTO stored FROM platform_private.root_technician_vacation_drafts d
     WHERE d.tenant_id=p_tenant AND d.technician_id=p_technician AND d.day=dte;
    IF stored.day IS NOT NULL AND (stored.original_leave_id IS DISTINCT FROM actual_id OR stored.original_source IS DISTINCT FROM actual_source)
    THEN RAISE EXCEPTION 'TECHNICIAN_VACATION_DRAFT_CONFLICT'; END IF;
    IF desired=coalesce(stored.on_leave,actual_id IS NOT NULL) THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
    IF desired=(actual_id IS NOT NULL) THEN
     DELETE FROM platform_private.root_technician_vacation_drafts d WHERE d.tenant_id=p_tenant AND d.technician_id=p_technician AND d.day=dte;
    ELSE
     INSERT INTO platform_private.root_technician_vacation_drafts(tenant_id,technician_id,day,on_leave,original_leave_id,original_source,updated_by)
      VALUES(p_tenant,p_technician,dte,desired,actual_id,actual_source,p_actor);
    END IF;
   END LOOP;
  END LOOP;
 END IF;
 INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
  VALUES(p_actor,p_tenant,'ROOT_TECHNICIAN_VACATION_DRAFT_SAVED',jsonb_build_object('technicianId',p_technician,'operation',p_action));
END $fn$;
REVOKE ALL ON FUNCTION platform_private.save_root_closed_technician_vacations(uuid,uuid,text,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION platform_private.activate_root_technician_vacations()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE tech uuid; present boolean; batch record; state jsonb; projection jsonb;
BEGIN
 FOR tech IN SELECT DISTINCT technician_id FROM platform_private.root_technician_vacation_drafts WHERE tenant_id=NEW.id ORDER BY 1 LOOP
  IF NEW.runtime_schema IS DISTINCT FROM ('business_'||replace(NEW.id::text,'-','')) THEN RAISE EXCEPTION 'BUSINESS_FORBIDDEN'; END IF;
  EXECUTE format('SELECT true FROM %I.booking_technicians WHERE id=$1 AND removed_at IS NULL FOR SHARE',NEW.runtime_schema)
   INTO present USING tech;
  IF present IS DISTINCT FROM true THEN RAISE EXCEPTION 'TECHNICIAN_VACATION_DRAFT_CONFLICT'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('technician:availability:'||NEW.id::text||':'||tech::text,0));
  projection:=platform_private.root_closed_technician_vacation_projection(NEW.id,tech);
  IF projection->'vacationDraftConflict'='true'::jsonb THEN RAISE EXCEPTION 'TECHNICIAN_VACATION_DRAFT_CONFLICT'; END IF;
  -- Remove first so released quota is available before additions. Recheck
  -- through the canonical per-batch transaction with a fresh live fingerprint.
  FOR batch IN SELECT phase,grp,
   coalesce(jsonb_agg(to_char(day,'YYYY-MM-DD') ORDER BY day) FILTER(WHERE on_leave),'[]'::jsonb) AS added,
   coalesce(jsonb_agg(to_char(day,'YYYY-MM-DD') ORDER BY day) FILTER(WHERE NOT on_leave),'[]'::jsonb) AS removed
   FROM (SELECT d.*,CASE WHEN on_leave THEN 1 ELSE 0 END AS phase,
     (row_number() OVER(PARTITION BY on_leave ORDER BY day)-1)/62 AS grp
     FROM platform_private.root_technician_vacation_drafts d WHERE d.tenant_id=NEW.id AND d.technician_id=tech) q
   GROUP BY phase,grp ORDER BY phase,grp
  LOOP
   state:=platform_private.technician_availability_state(NEW,tech,false);
   PERFORM platform_private.technician_availability_edit_dates(NEW,tech,jsonb_build_object('addDates',batch.added,
    'removeDates',batch.removed,'expectedVersion',encode(sha256(convert_to(state::text,'UTF8')),'hex')),true);
  END LOOP;
  DELETE FROM platform_private.root_technician_vacation_drafts d WHERE d.tenant_id=NEW.id AND d.technician_id=tech;
  INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
   VALUES(NEW.updated_by,NEW.id,'ROOT_TECHNICIAN_VACATION_DRAFT_ACTIVATED',jsonb_build_object('technicianId',tech));
 END LOOP;
 RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION platform_private.activate_root_technician_vacations() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER apply_root_technician_work_vacations_on_activation AFTER UPDATE OF features ON platform_private.tenants FOR EACH ROW
 WHEN ((OLD.features->'booking' IS DISTINCT FROM 'true'::jsonb OR OLD.features->'technician'='false'::jsonb)
  AND NEW.features->'booking'='true'::jsonb AND NEW.features->'technician' IS DISTINCT FROM 'false'::jsonb)
 EXECUTE FUNCTION platform_private.activate_root_technician_vacations();

DO $patch$
DECLARE target regprocedure; definition text; anchor text; replacement text;
BEGIN
 FOR target,anchor,replacement IN VALUES
 ('public.platform_root_native_technician_availability(text,text,text,uuid,jsonb)'::regprocedure,
  $old$'vacation.add','vacation.remove')$old$,
  $new$'vacation.add','vacation.remove','vacation.discard-draft')$new$),
 ('public.platform_root_native_technician_availability(text,text,text,uuid,jsonb)'::regprocedure,
  $old$ IF p_action IN ('get','schedule.save')
  AND (t.features$old$,
  $new$ IF p_action IN ('get','schedule.save','vacation.save','vacation.discard-draft')
  AND (t.features$new$),
 ('platform_private.root_closed_technician_schedule(platform_private.tenants,text,timestamptz,text,uuid,jsonb)'::regprocedure,
  $old$DECLARE live jsonb; values_now jsonb;$old$,
  $new$DECLARE live jsonb; values_now jsonb; leave_state jsonb;$new$),
 ('platform_private.root_closed_technician_schedule(platform_private.tenants,text,timestamptz,text,uuid,jsonb)'::regprocedure,
  $old$p_action NOT IN ('get','schedule.save')$old$,
  $new$p_action NOT IN ('get','schedule.save','vacation.save','vacation.discard-draft')$new$),
 ('platform_private.root_closed_technician_schedule(platform_private.tenants,text,timestamptz,text,uuid,jsonb)'::regprocedure,
  $old$ fingerprint:=encode(sha256(convert_to(jsonb_build_array('closed-schedule',live,values_now->'schedule',draft.version)::text,'UTF8')),'hex');
 IF p_action='schedule.save' THEN$old$,
  $new$ leave_state:=platform_private.root_closed_technician_vacation_projection(t.id,p_technician);
 fingerprint:=encode(sha256(convert_to(jsonb_build_array('closed-schedule',live,values_now->'schedule',draft.version,leave_state->'fingerprint')::text,'UTF8')),'hex');
 IF p_action IN ('vacation.save','vacation.discard-draft') THEN
  IF p_input->>'expectedVersion' IS DISTINCT FROM fingerprint THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
  PERFORM platform_private.save_root_closed_technician_vacations(t.id,p_technician,p_actor,p_action,p_input);
  leave_state:=platform_private.root_closed_technician_vacation_projection(t.id,p_technician);
  fingerprint:=encode(sha256(convert_to(jsonb_build_array('closed-schedule',live,values_now->'schedule',draft.version,leave_state->'fingerprint')::text,'UTF8')),'hex');
 ELSIF p_action='schedule.save' THEN$new$),
 ('platform_private.root_closed_technician_schedule(platform_private.tenants,text,timestamptz,text,uuid,jsonb)'::regprocedure,
  $old$  fingerprint:=encode(sha256(convert_to(jsonb_build_array('closed-schedule',live,values_now->'schedule',draft.version)::text,'UTF8')),'hex');$old$,
  $new$  fingerprint:=encode(sha256(convert_to(jsonb_build_array('closed-schedule',live,values_now->'schedule',draft.version,leave_state->'fingerprint')::text,'UTF8')),'hex');$new$),
 ('platform_private.root_closed_technician_schedule(platform_private.tenants,text,timestamptz,text,uuid,jsonb)'::regprocedure,
  $old$ RETURN values_now||jsonb_build_object('version',fingerprint,'pendingActivation',true);$old$,
  $new$ RETURN values_now||(leave_state-'fingerprint')||jsonb_build_object('version',fingerprint,'pendingActivation',true);$new$)
 LOOP
  definition:=pg_get_functiondef(target);
  IF length(definition)-length(replace(definition,anchor,''))<>length(anchor)
  THEN RAISE EXCEPTION 'ROOT_PRECONFIGURE_TECHNICIAN_VACATIONS_CONTRACT_CHANGED: %',anchor; END IF;
  EXECUTE replace(definition,anchor,replacement);
 END LOOP;
END $patch$;
NOTIFY pgrst,'reload schema';

-- A separate per-roster draft keeps the operating availability unchanged.
CREATE TABLE platform_private.root_technician_schedule_drafts(
 tenant_id uuid NOT NULL REFERENCES platform_private.tenants(id) ON DELETE CASCADE,
 technician_id uuid NOT NULL,
 base_schedule jsonb,
 opens time NOT NULL,
 closes time NOT NULL,
 version uuid NOT NULL DEFAULT gen_random_uuid(),
 updated_by text NOT NULL,
 PRIMARY KEY(tenant_id,technician_id),
 CHECK(opens<>closes)
);
ALTER TABLE platform_private.root_technician_schedule_drafts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON platform_private.root_technician_schedule_drafts FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION platform_private.root_closed_technician_schedule(
 t platform_private.tenants,p_actor text,p_expires timestamptz,p_action text,p_technician uuid,p_input jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE live jsonb; values_now jsonb; present boolean; fingerprint text;
 draft platform_private.root_technician_schedule_drafts;
BEGIN
 IF (t.features->'booking'='true'::jsonb AND t.features->'technician' IS DISTINCT FROM 'false'::jsonb)
 OR p_action IS NULL OR p_action NOT IN ('get','schedule.save') THEN RAISE EXCEPTION 'TECHNICIAN_UNAVAILABLE'; END IF;
 EXECUTE format('SELECT true FROM %I.booking_technicians WHERE id=$1 AND removed_at IS NULL FOR SHARE',t.runtime_schema)
  INTO present USING p_technician;
 IF present IS DISTINCT FROM true THEN RAISE EXCEPTION 'TECHNICIAN_NOT_FOUND'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('technician:availability:'||t.id::text||':'||p_technician::text,0));
 IF p_expires<=clock_timestamp() THEN RAISE EXCEPTION 'WORKBENCH_SESSION_INVALID'; END IF;
 SELECT jsonb_build_array(h.id,h.work_start_time,h.work_end_time) INTO live FROM platform_private.technician_schedules h
  WHERE h.tenant_id=t.id AND h.technician_id=p_technician AND h.archived_at IS NULL;
 IF live IS NULL THEN
  EXECUTE format('SELECT jsonb_build_object(''workStartTime'',to_char(work_start_time,''HH24:MI''),
    ''workEndTime'',to_char(work_end_time,''HH24:MI'')) FROM %I.booking_settings WHERE id=1',t.runtime_schema) INTO values_now;
 ELSE
  values_now:=jsonb_build_object('workStartTime',left(live->>1,5),'workEndTime',left(live->>2,5));
 END IF;
 values_now:=jsonb_build_object('schedule',values_now,'vacations','[]'::jsonb);
 SELECT * INTO draft FROM platform_private.root_technician_schedule_drafts WHERE tenant_id=t.id AND technician_id=p_technician;
 fingerprint:=encode(sha256(convert_to(jsonb_build_array('closed-schedule',live,values_now->'schedule',draft.version)::text,'UTF8')),'hex');
 IF p_action='schedule.save' THEN
  IF p_input->>'expectedVersion' IS DISTINCT FROM fingerprint THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
  IF coalesce(p_input->>'workStartTime','') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
   OR coalesce(p_input->>'workEndTime','') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
   OR p_input->>'workStartTime'=p_input->>'workEndTime' THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
  INSERT INTO platform_private.root_technician_schedule_drafts(tenant_id,technician_id,base_schedule,opens,closes,updated_by)
   VALUES(t.id,p_technician,live,(p_input->>'workStartTime')::time,(p_input->>'workEndTime')::time,p_actor)
   ON CONFLICT(tenant_id,technician_id) DO UPDATE SET base_schedule=excluded.base_schedule,
    opens=excluded.opens,closes=excluded.closes,version=gen_random_uuid(),updated_by=excluded.updated_by
   RETURNING * INTO draft;
  fingerprint:=encode(sha256(convert_to(jsonb_build_array('closed-schedule',live,values_now->'schedule',draft.version)::text,'UTF8')),'hex');
  INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
   VALUES(p_actor,t.id,'ROOT_TECHNICIAN_SCHEDULE_DRAFT_SAVED',jsonb_build_object('technicianId',p_technician));
 END IF;
 IF draft.version IS NOT NULL THEN
  values_now:=jsonb_set(values_now,'{schedule}',jsonb_build_object('workStartTime',to_char(draft.opens,'HH24:MI'),
   'workEndTime',to_char(draft.closes,'HH24:MI')));
 END IF;
 RETURN values_now||jsonb_build_object('version',fingerprint,'pendingActivation',true);
END $fn$;
REVOKE ALL ON FUNCTION platform_private.root_closed_technician_schedule(platform_private.tenants,text,timestamptz,text,uuid,jsonb)
 FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION platform_private.activate_root_technician_schedules()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE draft platform_private.root_technician_schedule_drafts; v jsonb; present boolean;
BEGIN
 FOR draft IN SELECT * FROM platform_private.root_technician_schedule_drafts WHERE tenant_id=NEW.id ORDER BY technician_id LOOP
  IF NEW.runtime_schema IS DISTINCT FROM ('business_'||replace(NEW.id::text,'-','')) THEN RAISE EXCEPTION 'BUSINESS_FORBIDDEN'; END IF;
  EXECUTE format('SELECT true FROM %I.booking_technicians WHERE id=$1 AND removed_at IS NULL FOR SHARE',NEW.runtime_schema)
   INTO present USING draft.technician_id;
  IF present IS DISTINCT FROM true THEN RAISE EXCEPTION 'TECHNICIAN_SCHEDULE_DRAFT_CONFLICT'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('technician:availability:'||NEW.id::text||':'||draft.technician_id::text,0));
  SELECT jsonb_build_array(h.id,h.work_start_time,h.work_end_time) INTO v FROM platform_private.technician_schedules h
   WHERE h.tenant_id=NEW.id AND h.technician_id=draft.technician_id AND h.archived_at IS NULL;
  IF v IS DISTINCT FROM draft.base_schedule THEN RAISE EXCEPTION 'TECHNICIAN_SCHEDULE_DRAFT_CONFLICT'; END IF;
  -- Booking and leave conflict checks are the existing live transaction's.
  PERFORM platform_private.technician_availability_write_by_authority(NEW,draft.technician_id,'schedule.save',
   jsonb_build_object('workStartTime',to_char(draft.opens,'HH24:MI'),'workEndTime',to_char(draft.closes,'HH24:MI')),true);
  DELETE FROM platform_private.root_technician_schedule_drafts WHERE tenant_id=NEW.id AND technician_id=draft.technician_id;
  INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
   VALUES(draft.updated_by,NEW.id,'ROOT_TECHNICIAN_SCHEDULE_DRAFT_ACTIVATED',jsonb_build_object('technicianId',draft.technician_id));
 END LOOP;
 RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION platform_private.activate_root_technician_schedules() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER apply_root_technician_work_schedule_on_activation AFTER UPDATE OF features ON platform_private.tenants FOR EACH ROW
 WHEN ((OLD.features->'booking' IS DISTINCT FROM 'true'::jsonb OR OLD.features->'technician'='false'::jsonb)
  AND NEW.features->'booking'='true'::jsonb AND NEW.features->'technician' IS DISTINCT FROM 'false'::jsonb)
 EXECUTE FUNCTION platform_private.activate_root_technician_schedules();

DO $patch$
DECLARE definition text; anchor text:=$old$ actor:=a->>'actor';
 IF p_action IN ('policy.get','policy.save')$old$;
BEGIN
 definition:=pg_get_functiondef('public.platform_root_native_technician_availability(text,text,text,uuid,jsonb)'::regprocedure);
 IF length(definition)-length(replace(definition,anchor,''))<>length(anchor)
 THEN RAISE EXCEPTION 'ROOT_PRECONFIGURE_TECHNICIAN_SCHEDULE_CONTRACT_CHANGED'; END IF;
 EXECUTE replace(definition,anchor,$new$ actor:=a->>'actor';
 IF p_action IN ('get','schedule.save')
  AND (t.features->'booking' IS DISTINCT FROM 'true'::jsonb OR t.features->'technician'='false'::jsonb)
  AND t.runtime_schema=('business_'||replace(t.id::text,'-',''))
 THEN RETURN platform_private.root_closed_technician_schedule(t,actor,(a->>'sessionExpiresAt')::timestamptz,p_action,p_technician,p_input); END IF;
 IF p_action IN ('policy.get','policy.save')$new$);
END $patch$;
NOTIFY pgrst,'reload schema';

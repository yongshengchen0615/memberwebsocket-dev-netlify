-- Ticket definitions and the member calendar may be enabled independently.
-- Allow a scoped root to prepare the integration without opening the calendar.
DO $patch$
DECLARE src text; anchor text;
BEGIN
 src:=pg_get_functiondef('public.platform_root_native_admin_offers(text,text,text,jsonb)'::regprocedure);
 anchor:=$old$   IF p_input ? 'calendarEnabled' AND (jsonb_typeof(p_input->'calendarEnabled') IS DISTINCT FROM 'boolean'
       OR t.features->'calendar' IS DISTINCT FROM 'true'::jsonb)
   THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;$old$;
 IF length(src)-length(replace(src,anchor,''))<>length(anchor) THEN RAISE EXCEPTION 'ROOT_CALENDAR_DRAFT_CONTRACT_CHANGED'; END IF;
 src:=replace(src,anchor,$new$
   IF p_input ? 'calendarDraftOnly' AND (
      p_input->'calendarDraftOnly' IS DISTINCT FROM 'true'::jsonb OR
      t.features->'calendar'='true'::jsonb OR NOT p_input ? 'calendarEnabled')
    THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
   IF p_input ? 'calendarEnabled' AND (jsonb_typeof(p_input->'calendarEnabled') IS DISTINCT FROM 'boolean'
       OR (t.features->'calendar' IS DISTINCT FROM 'true'::jsonb AND NOT p_input ? 'calendarDraftOnly'))
    THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;
   IF p_input->'calendarDraftOnly'='true'::jsonb AND p_input->'calendarEnabled'='true'::jsonb
     AND (nullif(definition->>'startsOn','') IS NULL OR coalesce(p_input->>'origin','')!~'^https?://[A-Za-z0-9.-]+(:[0-9]{1,5})?$')
    THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;$new$);
 anchor:=$old$   IF p_input ? 'calendarEnabled' AND NOT repeated THEN
    PERFORM platform_private.sync_root_native_ticket_calendar(profile,actor,result->>'id',
       (p_input->>'calendarEnabled')::boolean,p_input->>'origin');
    EXECUTE format('INSERT INTO %I.realtime_events(scope,event_type) VALUES (''calendar'',''admin.event-tickets.save'')',profile);
   END IF;$old$;
 IF length(src)-length(replace(src,anchor,''))<>length(anchor) THEN RAISE EXCEPTION 'ROOT_CALENDAR_DRAFT_CONTRACT_CHANGED'; END IF;
 src:=replace(src,anchor,$new$
   IF p_input ? 'calendarEnabled' AND NOT repeated THEN
    IF p_input->'calendarDraftOnly'='true'::jsonb THEN
     INSERT INTO platform_private.root_event_ticket_calendar_drafts(tenant_id,event_ticket_id,actor,issued_at,calendar_origin,enabled,base_versions)
      VALUES(t.id,result->>'id',actor,issued,p_input->>'origin',(p_input->>'calendarEnabled')::boolean,
        platform_private.root_event_calendar_versions(profile,result->>'id',true))
      ON CONFLICT(tenant_id,event_ticket_id) DO UPDATE SET actor=excluded.actor,issued_at=excluded.issued_at,
       calendar_origin=excluded.calendar_origin,enabled=excluded.enabled,base_versions=excluded.base_versions;
     INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
      VALUES(actor,t.id,'ROOT_EVENT_CALENDAR_DRAFT_STAGED',jsonb_build_object('eventTicketId',result->>'id'));
    ELSE
     PERFORM platform_private.sync_root_native_ticket_calendar(profile,actor,result->>'id',
        (p_input->>'calendarEnabled')::boolean,p_input->>'origin');
     EXECUTE format('INSERT INTO %I.realtime_events(scope,event_type) VALUES (''calendar'',''admin.event-tickets.save'')',profile);
    END IF;
   END IF;$new$);
 anchor:=$old$  $sql$,profile) INTO offers USING changed->>'savedId';
 ELSE$old$;
 IF length(src)-length(replace(src,anchor,''))<>length(anchor) THEN RAISE EXCEPTION 'ROOT_CALENDAR_DRAFT_CONTRACT_CHANGED'; END IF;
 EXECUTE replace(src,anchor,$new$  $sql$,profile) INTO offers USING changed->>'savedId';
  IF t.features->'calendar' IS DISTINCT FROM 'true'::jsonb THEN
   SELECT coalesce(jsonb_agg(o.row||jsonb_build_object('calendar_enabled',
      coalesce(d.enabled,platform_private.root_event_calendar_versions(profile,o.row->>'event_ticket_id',false)<>'[]'))
      ORDER BY o.n),'[]')
   INTO offers FROM jsonb_array_elements(offers) WITH ORDINALITY o(row,n)
   LEFT JOIN platform_private.root_event_ticket_calendar_drafts d ON d.tenant_id=t.id AND d.event_ticket_id=o.row->>'event_ticket_id';
  END IF;
 ELSE$new$);
END $patch$;
NOTIFY pgrst,'reload schema';

DO $patch$
DECLARE src text; anchor text;
BEGIN
 src:=pg_get_functiondef('public.platform_root_native_fixed_offer_settings(text,text,text,jsonb)'::regprocedure);
 anchor:=$old$ id text; expected timestamptz; result jsonb:='{}'; data jsonb; settings jsonb; previous jsonb;$old$;
 IF length(src)-length(replace(src,anchor,''))<>length(anchor) THEN RAISE EXCEPTION 'ROOT_FIXED_CALENDAR_DRAFT_CONTRACT_CHANGED'; END IF;
 src:=replace(src,anchor,anchor||$new$
 calendar_choice boolean; repeated boolean; saved_version timestamptz; latest_templates jsonb;$new$);
 anchor:=$old$   IF t.features->'calendar' IS DISTINCT FROM 'true'::jsonb THEN
     settings:=jsonb_set(settings,'{calendarEnabled}',coalesce(previous->'calendar_enabled','false'));
   END IF;$old$;
 IF length(src)-length(replace(src,anchor,''))<>length(anchor) THEN RAISE EXCEPTION 'ROOT_FIXED_CALENDAR_DRAFT_CONTRACT_CHANGED'; END IF;
 src:=replace(src,anchor,$new$
   IF p_input ? 'calendarDraftOnly' THEN
    IF p_input->'calendarDraftOnly' IS DISTINCT FROM 'true'::jsonb OR t.features->'calendar'='true'::jsonb
       OR jsonb_typeof(settings->'calendarEnabled') IS DISTINCT FROM 'boolean'
     THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
    calendar_choice:=(settings->>'calendarEnabled')::boolean;
    IF calendar_choice AND NOT platform_private.activity_ticket_type_enabled(profile,
       CASE settings->>'scheduleType' WHEN 'birthday_month' THEN 'birthday' ELSE 'fixed' END)
     THEN RAISE EXCEPTION 'EVENT_TICKET_TYPE_DISABLED'; END IF;
   END IF;
   IF t.features->'calendar' IS DISTINCT FROM 'true'::jsonb THEN
    settings:=jsonb_set(settings,'{calendarEnabled}',coalesce(previous->'calendar_enabled','false'));
    PERFORM pg_advisory_xact_lock(hashtextextended(((p_input->>'requestId')::uuid)::text,0));
    SELECT EXISTS(SELECT 1 FROM platform_private.requests WHERE request_id=(p_input->>'requestId')::uuid) INTO repeated;
   END IF;$new$);
 anchor:=$old$   result:=jsonb_build_object('savedId',data->'id');$old$;
 IF length(src)-length(replace(src,anchor,''))<>length(anchor) THEN RAISE EXCEPTION 'ROOT_FIXED_CALENDAR_DRAFT_CONTRACT_CHANGED'; END IF;
 src:=replace(src,anchor,$new$
   IF t.features->'calendar' IS DISTINCT FROM 'true'::jsonb AND NOT repeated THEN
    EXECUTE format('SELECT updated_at FROM %I.fixed_ticket_templates WHERE fixed_ticket_id=$1 AND deleted_at IS NULL',profile)
     INTO STRICT saved_version USING data->>'id';
    IF calendar_choice IS NOT NULL THEN
     IF calendar_choice IS DISTINCT FROM coalesce((previous->>'calendar_enabled')::boolean,false) THEN
      INSERT INTO platform_private.root_fixed_ticket_calendar_drafts(tenant_id,template_id,actor,issued_at,base_version,enabled)
       VALUES(t.id,data->>'id',actor,issued,saved_version,calendar_choice)
       ON CONFLICT(tenant_id,template_id) DO UPDATE SET actor=excluded.actor,issued_at=excluded.issued_at,
        base_version=excluded.base_version,enabled=excluded.enabled;
     ELSE
      DELETE FROM platform_private.root_fixed_ticket_calendar_drafts WHERE tenant_id=t.id AND template_id=data->>'id';
     END IF;
     INSERT INTO platform_private.audit_events(actor,tenant_id,action,detail)
      VALUES(actor,t.id,'ROOT_FIXED_CALENDAR_DRAFT_STAGED',jsonb_build_object('templateId',data->>'id','enabled',calendar_choice));
    ELSE
     UPDATE platform_private.root_fixed_ticket_calendar_drafts SET base_version=saved_version
      WHERE tenant_id=t.id AND template_id=data->>'id' AND base_version=(previous->>'updated_at')::timestamptz;
    END IF;
   END IF;
   result:=jsonb_build_object('savedId',data->'id');$new$);
 anchor:=$old$   EXECUTE format('INSERT INTO %I.realtime_events(scope,event_type) VALUES
     (''event'',$1),(''calendar'',$1),(''admin'',$1)',profile) USING p_action;$old$;
 IF length(src)-length(replace(src,anchor,''))<>length(anchor) THEN RAISE EXCEPTION 'ROOT_FIXED_CALENDAR_DRAFT_CONTRACT_CHANGED'; END IF;
 src:=replace(src,anchor,$new$
   EXECUTE format('INSERT INTO %I.realtime_events(scope,event_type) VALUES (''event'',$1),(''admin'',$1)',profile) USING p_action;
   IF t.features->'calendar'='true'::jsonb THEN
    EXECUTE format('INSERT INTO %I.realtime_events(scope,event_type) VALUES (''calendar'',$1)',profile) USING p_action;
   END IF;$new$);
 anchor:=$old$ RETURN result||jsonb_build_object('templates',data->'templates');$old$;
 IF length(src)-length(replace(src,anchor,''))<>length(anchor) THEN RAISE EXCEPTION 'ROOT_FIXED_CALENDAR_DRAFT_CONTRACT_CHANGED'; END IF;
 EXECUTE replace(src,anchor,$new$
 IF t.features->'calendar' IS DISTINCT FROM 'true'::jsonb THEN
  SELECT coalesce(jsonb_agg(
     CASE WHEN d.enabled IS NULL THEN o.row ELSE jsonb_set(o.row,'{calendarEnabled}',to_jsonb(d.enabled)) END
     ORDER BY o.n),'[]') INTO latest_templates
   FROM jsonb_array_elements(data->'templates') WITH ORDINALITY o(row,n)
   LEFT JOIN platform_private.root_fixed_ticket_calendar_drafts d ON d.tenant_id=t.id AND d.template_id=o.row->>'id'
     AND d.base_version=(o.row->>'updatedAt')::timestamptz;
  data:=jsonb_set(data,'{templates}',latest_templates);
 END IF;
 RETURN result||jsonb_build_object('templates',data->'templates');$new$);
END $patch$;
NOTIFY pgrst,'reload schema';

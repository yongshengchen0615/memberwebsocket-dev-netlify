-- A member-specific policy is a nullable allowlist. Existing members retain
-- prior behavior. Only verified management routes use the setter; member
-- self-service never writes this field.
ALTER TABLE public.members ADD COLUMN IF NOT EXISTS booking_allowed_technician_ids uuid[];

CREATE FUNCTION public.admin_member_booking_technician_policy(
 p_actor text,p_line_user_id text,p_write boolean,p_expected_updated_at timestamptz,p_technicians jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $fn$
DECLARE m public.members%ROWTYPE; permitted uuid[]; roster jsonb; raw jsonb;
BEGIN
 IF p_actor IS NULL OR length(p_actor) NOT BETWEEN 1 AND 120
    OR p_line_user_id IS NULL OR length(p_line_user_id) NOT BETWEEN 1 AND 120 OR p_write IS NULL
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
 IF p_write THEN
  SELECT * INTO m FROM public.members WHERE line_user_id=p_line_user_id FOR UPDATE;
 ELSE
  SELECT * INTO m FROM public.members WHERE line_user_id=p_line_user_id;
 END IF;
 IF m.id IS NULL OR m.membership_status IS DISTINCT FROM 'active' THEN RAISE EXCEPTION 'PLATFORM_MEMBER_NOT_FOUND'; END IF;
 IF p_write THEN
  IF p_expected_updated_at IS NULL OR m.updated_at IS DISTINCT FROM p_expected_updated_at THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
  raw:=coalesce(p_technicians,'null'::jsonb);
  IF raw='null'::jsonb THEN permitted:=NULL;
  ELSIF jsonb_typeof(raw)='array' THEN
   IF jsonb_array_length(raw)>500 OR EXISTS(SELECT 1 FROM jsonb_array_elements(raw) i
      WHERE jsonb_typeof(i)<>'string' OR (i#>>'{}') !~* '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$')
   THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
   SELECT coalesce(array_agg(value::uuid ORDER BY ord),'{}'::uuid[]) INTO permitted
   FROM jsonb_array_elements_text(raw) WITH ORDINALITY AS a(value,ord);
   IF cardinality(permitted)<>(SELECT count(DISTINCT id) FROM unnest(permitted) a(id))
      OR EXISTS(SELECT 1 FROM unnest(permitted) a(id) WHERE NOT EXISTS(
       SELECT 1 FROM public.booking_technicians k WHERE k.id=a.id AND k.is_active))
   THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
  ELSE RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
  IF m.booking_allowed_technician_ids IS DISTINCT FROM permitted THEN
   UPDATE public.members SET booking_allowed_technician_ids=permitted,updated_at=clock_timestamp()
    WHERE id=m.id RETURNING * INTO STRICT m;
   INSERT INTO public.booking_audit_events(actor_line_user_id,actor_role,action,target_type,target_id,result,metadata)
    VALUES(p_actor,'admin','MEMBER_BOOKING_TECHNICIAN_POLICY_UPDATED','member',m.id::text,'success',
      jsonb_build_object('restricted',permitted IS NOT NULL,'technicianIds',to_jsonb(permitted),'version',m.updated_at));
   PERFORM public.emit_realtime_invalidation(ARRAY['member','admin']::text[],'booking.member.technician-policy.changed');
  END IF;
 END IF;
 SELECT coalesce(jsonb_agg(jsonb_build_object('technicianId',k.id,'name',k.name) ORDER BY k.sort_order,k.name,k.id),'[]'::jsonb)
  INTO roster FROM public.booking_technicians k WHERE k.is_active;
 RETURN jsonb_build_object('member',jsonb_build_object('lineUserId',m.line_user_id,'updatedAt',m.updated_at,
  'allowedTechnicianIds',to_jsonb(m.booking_allowed_technician_ids)),'technicians',roster);
END;
$fn$;

-- Check the final persisted assignments, not any caller-provided ids. The
-- member row lock serializes new requests with a management policy update.
-- The enclosing member-only write transaction rolls back everything on
-- failure, including benefits and queued notifications. Old idempotent
-- create replays return before this new-write guard.
CREATE FUNCTION public.assert_member_booking_technician_policy(p_member_id uuid,p_booking_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $fn$
DECLARE permitted uuid[]; booking public.bookings%ROWTYPE; actual uuid[]; participant_count int;
BEGIN
 SELECT m.booking_allowed_technician_ids INTO permitted FROM public.members m WHERE m.id=p_member_id FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'MEMBER_TECHNICIAN_RESTRICTED'; END IF;
 IF permitted IS NULL THEN RETURN; END IF;
 SELECT * INTO booking FROM public.bookings b WHERE b.id=p_booking_id AND b.member_id=p_member_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'MEMBER_TECHNICIAN_RESTRICTED'; END IF;
 SELECT count(*)::int,array_agg(p.technician_id) INTO participant_count,actual FROM public.booking_participants p WHERE p.booking_id=booking.id;
 IF participant_count=0 AND coalesce(booking.party_size,1)=1 THEN actual:=ARRAY[booking.technician_id];participant_count:=1;END IF;
 IF participant_count<>coalesce(booking.party_size,1) OR actual IS NULL
  OR EXISTS(SELECT 1 FROM unnest(actual) a(id) WHERE a.id IS NULL OR (a.id=ANY(permitted)) IS NOT TRUE)
 THEN RAISE EXCEPTION 'MEMBER_TECHNICIAN_RESTRICTED'; END IF;
END;
$fn$;

CREATE FUNCTION platform_private.install_member_booking_technician_policy(p_schema text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE sig text; d text; f record; count_writers integer:=0;
BEGIN
 IF p_schema IS NULL OR (p_schema<>'public' AND (p_schema !~ '^business_[0-9a-f]{32}$'
  OR NOT EXISTS(SELECT 1 FROM platform_private.tenants WHERE runtime_schema=p_schema))) THEN
  RAISE EXCEPTION 'PLATFORM_INVALID_BUSINESS_SCHEMA';
 END IF;
 EXECUTE format('ALTER TABLE %I.members ADD COLUMN IF NOT EXISTS booking_allowed_technician_ids uuid[]',p_schema);
 FOREACH sig IN ARRAY ARRAY['admin_member_booking_technician_policy(text,text,boolean,timestamptz,jsonb)','assert_member_booking_technician_policy(uuid,uuid)'] LOOP
  IF p_schema<>'public' THEN
   d:=pg_get_functiondef(('public.'||sig)::regprocedure);
   EXECUTE replace(d,'public.',format('%I.',p_schema));
  END IF;
  EXECUTE format('REVOKE ALL ON FUNCTION %I.%s FROM PUBLIC,anon,authenticated,service_role',p_schema,sig);
  -- Only the verified Edge and workbench management routes can call the setter.
  IF sig LIKE 'admin_%' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %I.%s TO service_role',p_schema,sig); END IF;
 END LOOP;
 -- The six current write overloads serve both modern and cached member
 -- clients. Older overloads delegate to these, with NULL reminder hours.
 FOR f IN SELECT p.oid,p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
   WHERE n.nspname=p_schema AND p.proargnames[p.pronargs]='p_reminder_lead_hours'
    AND p.proname IN ('create_booking_bundle_with_benefits_reminder','update_booking_bundle_with_benefits_reminder',
     'create_booking_bundle_with_contact_reminder','update_booking_bundle_with_contact_reminder',
     'create_group_booking_with_benefits_reminder_v2','update_group_booking_with_benefits_reminder_v2')
 LOOP
  count_writers:=count_writers+1;
  d:=pg_get_functiondef(f.oid);
  IF position('assert_member_booking_technician_policy(' IN d)=0 THEN
   d:=platform_private.booking_roster_replace_once(d,'  if p_reminder_enabled and (',
     format('  perform %I.assert_member_booking_technician_policy(p_member_id,v_booking.id);',p_schema)||E'\n  if p_reminder_enabled and (');
   EXECUTE d;
  END IF;
 END LOOP;
 IF count_writers<>6 THEN RAISE EXCEPTION 'MEMBER_BOOKING_TECHNICIAN_WRITER_CONTRACT_CHANGED: %',p_schema; END IF;
END;
$fn$;
REVOKE ALL ON FUNCTION platform_private.install_member_booking_technician_policy(text) FROM PUBLIC,anon,authenticated,service_role;

DO $install$
DECLARE s text;
BEGIN
 PERFORM platform_private.install_member_booking_technician_policy('public');
 FOR s IN SELECT runtime_schema FROM platform_private.tenants WHERE runtime_schema IS NOT NULL LOOP
  PERFORM platform_private.install_member_booking_technician_policy(s);
 END LOOP;
END;
$install$;

ALTER FUNCTION public.platform_provision_business(uuid) RENAME TO platform_provision_before_member_technician_policy;
REVOKE ALL ON FUNCTION public.platform_provision_before_member_technician_policy(uuid) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.platform_provision_business(p_tenant_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE s text;
BEGIN
 PERFORM public.platform_provision_before_member_technician_policy(p_tenant_id);
 SELECT runtime_schema INTO STRICT s FROM platform_private.tenants WHERE id=p_tenant_id;
 PERFORM platform_private.install_member_booking_technician_policy(s);
END;
$fn$;
REVOKE ALL ON FUNCTION public.platform_provision_business(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_provision_business(uuid) TO service_role;
-- Root workbench: same tenant-local setter, with existing verified root
-- session and write-target lock. Never accept a schema from the request.
DO $root$
DECLARE d text;
BEGIN
 d:=pg_get_functiondef('public.platform_root_native_booking_settings(text,text,text,jsonb)'::regprocedure);
 d:=platform_private.booking_roster_replace_once(d,
  $old$'admin.booking.legacy-closures.list','admin.booking.legacy-closures.archive')$old$,
  $new$'admin.booking.legacy-closures.list','admin.booking.legacy-closures.archive',
   'admin.booking.member-technicians.get','admin.booking.member-technicians.save')$new$);
 d:=platform_private.booking_roster_replace_once(d,
  $old$'admin.booking.resources.settings.save','admin.booking.risk.save','admin.booking.legacy-closures.archive');$old$,
  $new$'admin.booking.resources.settings.save','admin.booking.risk.save','admin.booking.legacy-closures.archive',
     'admin.booking.member-technicians.save');$new$);
 d:=platform_private.booking_roster_replace_once(d,
  $old$ IF p_action='admin.booking.technician-leave.calendar' THEN$old$,
  $new$ IF p_action IN ('admin.booking.member-technicians.get','admin.booking.member-technicians.save') THEN
  IF p_action='admin.booking.member-technicians.save' AND NOT(p_input ? 'allowedTechnicianIds')
  THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
  EXECUTE format('SELECT %I.admin_member_booking_technician_policy($1,$2,$3,$4,$5)',p)
   INTO result USING actor,p_input->>'lineUserId',p_action='admin.booking.member-technicians.save',
    (p_input->>'expectedUpdatedAt')::timestamptz,p_input->'allowedTechnicianIds';
  RETURN result;
 END IF;
 IF p_action='admin.booking.technician-leave.calendar' THEN$new$);
 EXECUTE d;
END;
$root$;
NOTIFY pgrst,'reload schema';

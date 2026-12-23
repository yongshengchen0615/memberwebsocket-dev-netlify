-- Member-only transaction dispatch. Existing administrative entrypoints,
-- shared settings, global validators and ordinary mandatory writers stay intact.
CREATE FUNCTION platform_private.assert_optional_member_booking_selection(p_tenant uuid,p_member uuid,p_participants jsonb)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path='' AS $fn$
DECLARE s text; allowed uuid[]; configured uuid; cfg jsonb; bad boolean;
BEGIN
 SELECT p.runtime_schema,p.allowed_ids INTO STRICT s,allowed FROM platform_private.member_optional_calendar_scope(p_tenant,p_member) p;
 IF jsonb_typeof(p_participants) IS DISTINCT FROM 'array' OR jsonb_array_length(p_participants) NOT BETWEEN 1 AND 10 THEN RAISE EXCEPTION 'INVALID_BOOKING_PARTICIPANTS'; END IF;
 EXECUTE format('select primary_technician_id,to_jsonb(c) from %I.booking_settings c where id=1 for share',s) INTO configured,cfg;
 EXECUTE format($q$SELECT EXISTS(SELECT 1 FROM jsonb_array_elements($1) p
  WHERE nullif(p->>'technicianId','') IS NOT NULL AND NOT EXISTS(SELECT 1 FROM %I.booking_technicians t
   WHERE t.id::text=p->>'technicianId' AND t.is_active AND ($2::uuid[] IS NULL OR t.id=ANY($2))
   AND NOT platform_private.member_booking_technician_suspended($3,t.id)))$q$,s) INTO bad USING p_participants,allowed,p_tenant;
 IF bad THEN RAISE EXCEPTION 'MEMBER_TECHNICIAN_RESTRICTED'; END IF;
 IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements(p_participants) p WHERE nullif(p->>'technicianId','') IS NULL) THEN RETURN; END IF;
 IF allowed IS NOT NULL AND (configured IS NULL OR p_participants->0->>'technicianId' IS DISTINCT FROM configured::text
   OR (configured=ANY(allowed)) IS NOT TRUE) THEN RAISE EXCEPTION 'MEMBER_TECHNICIAN_RESTRICTED'; END IF;
 EXECUTE format($q$SELECT EXISTS(SELECT 1 FROM (SELECT p->>'gender' gender,EXISTS(
    SELECT 1 FROM jsonb_array_elements(p->'items') i JOIN %I.booking_services svc ON svc.id::text=i->>'serviceId'
    WHERE (to_jsonb(svc)->>'female_requires_female_technician')='true' AND svc.is_active
      AND svc.id<>'00000000-0000-4000-8000-000000000010'::uuid) restricted
    FROM jsonb_array_elements($1) p WHERE nullif(p->>'technicianId','') IS NULL) guests
    WHERE CASE WHEN restricted AND gender='female' THEN ($2->>'allow_member_onsite_female') IS DISTINCT FROM 'true'
      WHEN restricted AND gender IS DISTINCT FROM 'male' THEN true ELSE ($2->>'allow_member_onsite_general') IS DISTINCT FROM 'true' END)$q$,s)
   INTO bad USING p_participants,cfg;
 IF bad THEN RAISE EXCEPTION 'BOOKING_ONSITE_UNAVAILABLE'; END IF;
END $fn$;
REVOKE ALL ON FUNCTION platform_private.assert_optional_member_booking_selection(uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION platform_private.install_member_optional_writers(p_tenant uuid,p_schema text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $installer$
DECLARE d text; s text; action text; args text; v2args text; benefitargs text; nm text; opt text; anchor text; legacy_args text; atomic_args text; dispatch text; has_roster boolean;
BEGIN
 IF p_schema IS DISTINCT FROM ('business_'||replace(p_tenant::text,'-','')) OR NOT EXISTS(SELECT 1 FROM platform_private.tenants t WHERE t.id=p_tenant AND t.runtime_schema=p_schema) THEN
  RAISE EXCEPTION 'PLATFORM_INVALID_BUSINESS_SCHEMA'; END IF;
 s:=format('%I.',p_schema);
 d:=pg_get_functiondef((s||'validate_group_booking_technicians(jsonb)')::regprocedure);
 d:=platform_private.booking_roster_replace_once(d,'FUNCTION '||s||'validate_group_booking_technicians(', 'FUNCTION '||s||'validate_optional_member_booking_technicians(');
 d:=platform_private.booking_roster_replace_once(d,'if not found then raise exception ''BOOKING_SETTINGS_MISSING''; end if;',
   'if not found then raise exception ''BOOKING_SETTINGS_MISSING''; end if; v_settings.require_primary_technician:=false;');
 EXECUTE d;
 EXECUTE format('REVOKE ALL ON FUNCTION %I.validate_optional_member_booking_technicians(jsonb) FROM PUBLIC,anon,authenticated,service_role',p_schema);
 FOREACH action IN ARRAY ARRAY['create','update'] LOOP
  args:=CASE WHEN action='create' THEN 'text,uuid,date,time,uuid,jsonb,text,text,text,text,text'
    ELSE 'uuid,timestamptz,text,text,uuid,date,time,uuid,jsonb,text,text,text,text,text' END;
  v2args:=CASE WHEN action='create' THEN 'text,uuid,date,time,jsonb,text,text,text,text,text'
    ELSE 'uuid,timestamptz,text,text,uuid,date,time,jsonb,text,text,text,text,text' END;
  benefitargs:=v2args||',jsonb';
  nm:=action||'_group_booking_request'; opt:=action||'_optional_member_booking_request';
  d:=pg_get_functiondef((s||nm||'('||args||')')::regprocedure);
  d:=platform_private.booking_roster_replace_once(d,'FUNCTION '||s||nm||'(', 'FUNCTION '||s||opt||'(');
  d:=platform_private.booking_roster_replace_once(d,'if not found then raise exception ''BOOKING_SETTINGS_MISSING''; end if;',
   'if not found then raise exception ''BOOKING_SETTINGS_MISSING''; end if; v_settings.require_primary_technician:=false;');
  -- Legacy updates historically assumed a non-null main even in optional mode.
  IF action='update' AND position('if p_technician_id is not null then' IN d)=0 THEN
   anchor:='select * into v_technician from '||s||'booking_technicians where id=p_technician_id for share;'||E'\n  '||
     'if not found then raise exception ''BOOKING_TECHNICIAN_NOT_FOUND''; end if;'||E'\n  '||
     'if not v_technician.is_active then raise exception ''BOOKING_TECHNICIAN_DISABLED''; end if;';
   d:=platform_private.booking_roster_replace_once(d,anchor,'if p_technician_id is not null then '||anchor||' end if;');
  END IF;
  EXECUTE d;
  EXECUTE format('REVOKE ALL ON FUNCTION %I.%I(%s) FROM PUBLIC,anon,authenticated,service_role',p_schema,opt,args);
  d:=pg_get_functiondef((s||nm||'_v2('||v2args||')')::regprocedure);
  d:=platform_private.booking_roster_replace_once(d,'FUNCTION '||s||nm||'_v2(', 'FUNCTION '||s||opt||'_v2(');
  d:=platform_private.booking_roster_replace_once(d,s||'validate_group_booking_technicians(',s||'validate_optional_member_booking_technicians(');
  d:=platform_private.booking_roster_replace_once(d,s||nm||'(',s||opt||'(');
  EXECUTE d;
  EXECUTE format('REVOKE ALL ON FUNCTION %I.%I(%s) FROM PUBLIC,anon,authenticated,service_role',p_schema,opt||'_v2',v2args);

  has_roster:=to_regprocedure(s||action||'_group_booking_roster_atomic('||args||')') IS NOT NULL;
  IF has_roster THEN
   nm:=action||'_group_booking_roster_base'; opt:=action||'_optional_member_roster_base';
   d:=pg_get_functiondef((s||nm||'('||args||')')::regprocedure);
   d:=platform_private.booking_roster_replace_once(d,'FUNCTION '||s||nm||'(', 'FUNCTION '||s||opt||'(');
   d:=platform_private.booking_roster_replace_once(d,'if not found then raise exception ''BOOKING_SETTINGS_MISSING''; end if;',
     'if not found then raise exception ''BOOKING_SETTINGS_MISSING''; end if; v_settings.require_primary_technician:=false;');
   EXECUTE d;
   EXECUTE format('REVOKE ALL ON FUNCTION %I.%I(%s) FROM PUBLIC,anon,authenticated,service_role',p_schema,opt,args);
   nm:=action||'_group_booking_roster_atomic';
   d:=pg_get_functiondef((s||nm||'('||args||')')::regprocedure);
   d:=platform_private.booking_roster_replace_once(d,'FUNCTION '||s||nm||'(', 'FUNCTION '||s||action||'_optional_member_roster_atomic(');
   d:=platform_private.booking_roster_replace_once(d,'if not v_settings.technician_hours_enabled then','v_settings.require_primary_technician:=false; if not v_settings.technician_hours_enabled then');
   d:=platform_private.booking_roster_replace_once(d,'v_plan:=platform_private.booking_roster_lock_plan(', 'v_plan:=platform_private.booking_roster_optional_member_lock_plan(p_member_id,');
   d:=platform_private.booking_roster_replace_once(d,s||action||'_group_booking_roster_base(',s||opt||'(');
   EXECUTE d;
   EXECUTE format('REVOKE ALL ON FUNCTION %I.%I(%s) FROM PUBLIC,anon,authenticated,service_role',p_schema,action||'_optional_member_roster_atomic',args);
  END IF;

  -- Keep existing benefit transaction/replay and its original ordinary branch.
  -- Lock the member before the shared settings, not after taking the roster lock.
  nm:=action||'_group_booking_with_benefits_request_v2';
  d:=pg_get_functiondef((s||nm||'('||benefitargs||')')::regprocedure);
  IF position('v_member_optional boolean' IN d)>0 THEN CONTINUE; END IF;
  anchor:='v_booking '||s||'bookings%rowtype;';
  d:=platform_private.booking_roster_replace_once(d,anchor,anchor||' v_member_optional boolean; v_member_roster boolean;');
  legacy_args:='p_request_id,p_member_id,p_booking_date,p_start_time,p_participants,p_member_note,p_contact_source,p_contact_surname,p_contact_salutation,p_contact_phone';
  atomic_args:='p_request_id,p_member_id,p_booking_date,p_start_time,null,p_participants,p_member_note,p_contact_source,p_contact_surname,p_contact_salutation,p_contact_phone';
  IF action='update' THEN legacy_args:='p_booking_id,p_expected_updated_at,p_actor,'||legacy_args; atomic_args:='p_booking_id,p_expected_updated_at,p_actor,'||atomic_args; END IF;
  anchor:=CASE WHEN has_roster THEN 'if (select cfg.technician_hours_enabled from '||s||'booking_settings cfg where cfg.id=1 for share) then'
   ELSE 'select * into v_booking'||E'\n  from '||s||action||'_group_booking_request_v2(' END;
  dispatch:=format($code$if p_contact_source='member'%7$s then
    select m.booking_require_primary_technician is false into v_member_optional from %1$I.members m where id=p_member_id for share;
  end if;
  if v_member_optional is true then
    perform platform_private.assert_optional_member_booking_selection(%2$L,p_member_id,p_participants);
    select coalesce((to_jsonb(cfg)->>'technician_hours_enabled')::boolean,false) into v_member_roster from %1$I.booking_settings cfg where id=1 for share;
    if v_member_roster then
      %3$s
    else
      v_booking:=%1$I.%4$I(%5$s);
    end if;
  else
    %6$s$code$,p_schema,p_tenant::text,
   CASE WHEN has_roster THEN format('v_booking:=%I.%I(%s);',p_schema,action||'_optional_member_roster_atomic',atomic_args)
        ELSE 'raise exception ''BOOKING_ROSTER_DISABLED'';' END,
   action||'_optional_member_booking_request_v2',legacy_args,anchor,
   CASE WHEN action='update' THEN format($owned$ OR (p_contact_source='custom' AND EXISTS(
     SELECT 1 FROM %1$I.bookings b JOIN %1$I.members m ON m.id=b.member_id
     WHERE b.id=p_booking_id AND b.member_id=p_member_id AND b.contact_source='custom' AND m.line_user_id=p_actor))$owned$,p_schema)
    ELSE '' END);
  d:=platform_private.booking_roster_replace_once(d,anchor,dispatch);
  anchor:='perform '||s||'replace_booking_benefit_selections_request(';
  d:=platform_private.booking_roster_replace_once(d,anchor,'end if;'||E'\n  '||anchor);
  EXECUTE d;
 END LOOP;
END $installer$;
REVOKE ALL ON FUNCTION platform_private.install_member_optional_writers(uuid,text) FROM PUBLIC,anon,authenticated,service_role;
DO $apply$
DECLARE t record;
BEGIN
 FOR t IN SELECT id,runtime_schema FROM platform_private.tenants WHERE runtime_schema IS NOT NULL LOOP
  PERFORM platform_private.install_member_optional_writers(t.id,t.runtime_schema);
 END LOOP;
END $apply$;
ALTER FUNCTION public.platform_provision_business(uuid) RENAME TO platform_provision_before_member_optional_writers;
REVOKE ALL ON FUNCTION public.platform_provision_before_member_optional_writers(uuid) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.platform_provision_business(p_tenant_id uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE s text;
BEGIN
 PERFORM public.platform_provision_before_member_optional_writers(p_tenant_id);
 SELECT runtime_schema INTO STRICT s FROM platform_private.tenants WHERE id=p_tenant_id;
 PERFORM platform_private.install_member_optional_writers(p_tenant_id,s);
END $fn$;
REVOKE ALL ON FUNCTION public.platform_provision_business(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_provision_business(uuid) TO service_role;
NOTIFY pgrst,'reload schema';

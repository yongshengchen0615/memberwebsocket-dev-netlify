-- Individual member policy (NULL preserves original behavior). The old five-argument
-- signature deliberately preserves this value when legacy management clients save.
ALTER TABLE public.members ADD COLUMN IF NOT EXISTS booking_require_primary_technician boolean;

CREATE FUNCTION public.admin_member_booking_technician_policy(
 p_actor text,p_line_user_id text,p_write boolean,p_expected_updated_at timestamptz,p_technicians jsonb,p_require_primary boolean
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $fn$
DECLARE m public.members%ROWTYPE; permitted uuid[]; roster jsonb; raw jsonb; primary_id uuid; desired boolean; required boolean;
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
  PERFORM 1 FROM public.booking_settings WHERE id=1 FOR SHARE;
 END IF;
 SELECT cfg.primary_technician_id INTO primary_id FROM public.booking_settings cfg
 JOIN public.booking_technicians k ON k.id=cfg.primary_technician_id AND k.is_active
 WHERE cfg.id=1;
 desired:=CASE WHEN p_write THEN coalesce(p_require_primary,m.booking_require_primary_technician) ELSE m.booking_require_primary_technician END;
 required:=primary_id IS NOT NULL AND coalesce(desired,true);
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
  IF permitted IS NOT NULL AND required AND NOT (primary_id=ANY(permitted))
  THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
  IF m.booking_allowed_technician_ids IS DISTINCT FROM permitted OR m.booking_require_primary_technician IS DISTINCT FROM desired THEN
   UPDATE public.members SET booking_allowed_technician_ids=permitted,booking_require_primary_technician=desired,updated_at=clock_timestamp()
    WHERE id=m.id RETURNING * INTO STRICT m;
   INSERT INTO public.booking_audit_events(actor_line_user_id,actor_role,action,target_type,target_id,result,metadata)
    VALUES(p_actor,'admin','MEMBER_BOOKING_TECHNICIAN_POLICY_UPDATED','member',m.id::text,'success',
      jsonb_build_object('restricted',permitted IS NOT NULL,'technicianIds',to_jsonb(permitted),'requirePrimaryTechnician',desired,'version',m.updated_at));
   PERFORM public.emit_realtime_invalidation(ARRAY['member','admin']::text[],'booking.member.technician-policy.changed');
  END IF;
 END IF;
 SELECT coalesce(jsonb_agg(jsonb_build_object('technicianId',k.id,'name',k.name) ORDER BY k.sort_order,k.name,k.id),'[]'::jsonb)
  INTO roster FROM public.booking_technicians k WHERE k.is_active;
 RETURN jsonb_build_object('member',jsonb_build_object('lineUserId',m.line_user_id,'updatedAt',m.updated_at,
  'allowedTechnicianIds',to_jsonb(m.booking_allowed_technician_ids),'requirePrimaryTechnician',required,'requirePrimaryTechnicianOverride',m.booking_require_primary_technician),'technicians',roster,'primaryTechnicianId',primary_id);
END;
$fn$;

CREATE OR REPLACE FUNCTION public.admin_member_booking_technician_policy(
 p_actor text,p_line_user_id text,p_write boolean,p_expected_updated_at timestamptz,p_technicians jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $fn$
BEGIN
 RETURN public.admin_member_booking_technician_policy(p_actor,p_line_user_id,p_write,p_expected_updated_at,p_technicians,NULL::boolean);
END;
$fn$;

CREATE FUNCTION platform_private.install_member_primary_preference(p_schema text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE sig text; d text;
BEGIN
 IF p_schema IS NULL OR (p_schema<>'public' AND (p_schema !~ '^business_[0-9a-f]{32}$'
  OR NOT EXISTS(SELECT 1 FROM platform_private.tenants WHERE runtime_schema=p_schema))) THEN
  RAISE EXCEPTION 'PLATFORM_INVALID_BUSINESS_SCHEMA';
 END IF;
 EXECUTE format('ALTER TABLE %I.members ADD COLUMN IF NOT EXISTS booking_require_primary_technician boolean',p_schema);
 FOREACH sig IN ARRAY ARRAY['admin_member_booking_technician_policy(text,text,boolean,timestamptz,jsonb,boolean)',
  'admin_member_booking_technician_policy(text,text,boolean,timestamptz,jsonb)'] LOOP
  IF p_schema<>'public' THEN
   d:=pg_get_functiondef(('public.'||sig)::regprocedure);
   EXECUTE replace(d,'public.',format('%I.',p_schema));
  END IF;
  EXECUTE format('REVOKE ALL ON FUNCTION %I.%s FROM PUBLIC,anon,authenticated,service_role',p_schema,sig);
  EXECUTE format('GRANT EXECUTE ON FUNCTION %I.%s TO service_role',p_schema,sig);
 END LOOP;
END;
$fn$;
REVOKE ALL ON FUNCTION platform_private.install_member_primary_preference(text) FROM PUBLIC,anon,authenticated,service_role;
DO $install$
DECLARE s text;
BEGIN
 PERFORM platform_private.install_member_primary_preference('public');
 FOR s IN SELECT runtime_schema FROM platform_private.tenants WHERE runtime_schema IS NOT NULL LOOP
  PERFORM platform_private.install_member_primary_preference(s);
 END LOOP;
END;
$install$;
ALTER FUNCTION public.platform_provision_business(uuid) RENAME TO platform_provision_before_member_primary_preference;
REVOKE ALL ON FUNCTION public.platform_provision_before_member_primary_preference(uuid) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.platform_provision_business(p_tenant_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE s text;
BEGIN
 PERFORM public.platform_provision_before_member_primary_preference(p_tenant_id);
 SELECT runtime_schema INTO STRICT s FROM platform_private.tenants WHERE id=p_tenant_id;
 PERFORM platform_private.install_member_primary_preference(s);
END;
$fn$;
REVOKE ALL ON FUNCTION public.platform_provision_business(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_provision_business(uuid) TO service_role;

-- Root workbench: preserve its existing authenticated target/operation guards.
DO $root$
DECLARE d text;
BEGIN
 d:=pg_get_functiondef('public.platform_root_native_booking_settings(text,text,text,jsonb)'::regprocedure);
 d:=platform_private.booking_roster_replace_once(d,
  $old$  EXECUTE format('SELECT %I.admin_member_booking_technician_policy($1,$2,$3,$4,$5)',p)
   INTO result USING actor,p_input->>'lineUserId',p_action='admin.booking.member-technicians.save',
    (p_input->>'expectedUpdatedAt')::timestamptz,p_input->'allowedTechnicianIds';$old$,
  $new$  IF p_input ? 'requirePrimaryTechnician' AND jsonb_typeof(p_input->'requirePrimaryTechnician') IS DISTINCT FROM 'boolean'
  THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
  EXECUTE format('SELECT %I.admin_member_booking_technician_policy($1,$2,$3,$4,$5,$6)',p)
   INTO result USING actor,p_input->>'lineUserId',p_action='admin.booking.member-technicians.save',
    (p_input->>'expectedUpdatedAt')::timestamptz,p_input->'allowedTechnicianIds',(p_input->>'requirePrimaryTechnician')::boolean;$new$);
 EXECUTE d;
END;
$root$;
NOTIFY pgrst,'reload schema';

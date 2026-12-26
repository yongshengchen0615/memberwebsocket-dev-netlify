-- #505 Member360 read/save: scoped ordered roster, no automatic widening.
CREATE OR REPLACE FUNCTION public.admin_member_booking_technician_policy(
 p_actor text,p_line_user_id text,p_write boolean,p_expected_updated_at timestamptz,p_technicians jsonb,p_require_primary boolean
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $fn$
DECLARE m public.members%ROWTYPE; permitted uuid[]; roster jsonb; raw jsonb; primary_ids uuid[]; desired boolean; required boolean;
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
 SELECT coalesce(array_agg(k.id ORDER BY selected.ord),'{}'::uuid[]) INTO primary_ids
 FROM public.booking_settings cfg
 CROSS JOIN LATERAL unnest(cfg.primary_technician_ids) WITH ORDINALITY selected(id,ord)
 JOIN public.booking_technicians k ON k.id=selected.id AND k.is_active AND (to_jsonb(k)->>'removed_at') IS NULL
 WHERE cfg.id=1;
 desired:=CASE WHEN p_write THEN coalesce(p_require_primary,m.booking_require_primary_technician) ELSE m.booking_require_primary_technician END;
 required:=cardinality(primary_ids)>0 AND coalesce(desired,true);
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
       SELECT 1 FROM public.booking_technicians k WHERE k.id=a.id AND k.is_active AND (to_jsonb(k)->>'removed_at') IS NULL))
   THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
  ELSE RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
  IF permitted IS NOT NULL AND required AND NOT (primary_ids <@ permitted)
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
  INTO roster FROM public.booking_technicians k WHERE k.is_active AND (to_jsonb(k)->>'removed_at') IS NULL;
 RETURN jsonb_build_object('member',jsonb_build_object('lineUserId',m.line_user_id,'updatedAt',m.updated_at,
  'allowedTechnicianIds',to_jsonb(m.booking_allowed_technician_ids),'requirePrimaryTechnician',required,'requirePrimaryTechnicianOverride',m.booking_require_primary_technician),'technicians',roster,'primaryTechnicianId',primary_ids[1],'primaryTechnicianIds',to_jsonb(primary_ids));
END;
$fn$;
CREATE FUNCTION platform_private.booking_activity_exclusive_technician_guard()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $fn$
DECLARE designated boolean;
BEGIN
 IF TG_OP='UPDATE' THEN
  IF NOT ((old.is_active AND NOT new.is_active) OR
    ((to_jsonb(new)->>'removed_at') IS NOT NULL AND (to_jsonb(new)->>'removed_at') IS DISTINCT FROM (to_jsonb(old)->>'removed_at')))
  THEN RETURN new; END IF;
 END IF;
 EXECUTE format('SELECT coalesce($1=ANY(primary_technician_ids),false) FROM %I.booking_settings WHERE id=1',TG_TABLE_SCHEMA)
 INTO designated USING old.id;
 IF designated THEN RAISE EXCEPTION 'BOOKING_PRIMARY_TECHNICIAN_DISABLED'; END IF;
 IF TG_OP='DELETE' THEN RETURN old; END IF;
 RETURN new;
END;
$fn$;
CREATE FUNCTION platform_private.install_booking_activity_exclusive_member_management(p_schema text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE sig text:='admin_member_booking_technician_policy(text,text,boolean,timestamptz,jsonb,boolean)'; d text;
BEGIN
 IF p_schema IS NULL OR (p_schema IS DISTINCT FROM 'public' AND NOT EXISTS(
 SELECT 1 FROM platform_private.tenants t WHERE t.runtime_schema=p_schema AND p_schema=('business_'||replace(t.id::text,'-',''))))
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_BUSINESS_SCHEMA'; END IF;
 IF p_schema<>'public' THEN
  d:=pg_get_functiondef(('public.'||sig)::regprocedure);
  EXECUTE replace(d,'public.',format('%I.',p_schema));
 END IF;
 EXECUTE format('REVOKE ALL ON FUNCTION %I.%s FROM PUBLIC,anon,authenticated,service_role',p_schema,sig);
 EXECUTE format('GRANT EXECUTE ON FUNCTION %I.%s TO service_role',p_schema,sig);
 EXECUTE format('DROP TRIGGER IF EXISTS booking_activity_exclusive_technician_guard ON %I.booking_technicians',p_schema);
 EXECUTE format('CREATE TRIGGER booking_activity_exclusive_technician_guard BEFORE UPDATE OR DELETE ON %I.booking_technicians FOR EACH ROW EXECUTE FUNCTION platform_private.booking_activity_exclusive_technician_guard()',p_schema);
END;
$fn$;
CREATE FUNCTION platform_private.provision_booking_activity_exclusive_member_management()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
BEGIN
 IF new.runtime_schema IS NOT NULL AND (TG_OP='INSERT' OR new.runtime_schema IS DISTINCT FROM old.runtime_schema) THEN
   PERFORM platform_private.install_booking_activity_exclusive_member_management(new.runtime_schema);
 END IF;
 RETURN NULL;
END;
$fn$;
REVOKE ALL ON FUNCTION platform_private.booking_activity_exclusive_technician_guard(),platform_private.install_booking_activity_exclusive_member_management(text),platform_private.provision_booking_activity_exclusive_member_management() FROM PUBLIC,anon,authenticated,service_role;
DO $install$
DECLARE merchant record;
BEGIN
 PERFORM platform_private.install_booking_activity_exclusive_member_management('public');
 FOR merchant IN SELECT runtime_schema FROM platform_private.tenants WHERE runtime_schema IS NOT NULL ORDER BY runtime_schema LOOP
  PERFORM platform_private.install_booking_activity_exclusive_member_management(merchant.runtime_schema);
 END LOOP;
END;
$install$;
CREATE TRIGGER zzzz_booking_activity_exclusive_member_management AFTER INSERT OR UPDATE OF runtime_schema
 ON platform_private.tenants FOR EACH ROW EXECUTE FUNCTION platform_private.provision_booking_activity_exclusive_member_management();
NOTIFY pgrst,'reload schema';

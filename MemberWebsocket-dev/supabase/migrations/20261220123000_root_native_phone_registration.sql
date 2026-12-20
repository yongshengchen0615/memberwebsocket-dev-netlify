-- Keep the established transaction rules, locking, idempotency and side effects.
-- Both roster paths share one private kernel. Legacy merchant registrations
-- keep their canonical function/OID: their existing provisioners inspect it.
-- The root legacy kernel is derived from that definition during installation.
DO $roster$
DECLARE src text; header text;
 name constant text:='platform_private.admin_register_roster_booking';
 gate constant text:=$gate$ execute format('select true from %I.admins where line_user_id=$1 and role=''admin'' and status=''active'' for share',s)
  into actor_active using p_actor;
 if actor_active is not true then raise exception 'ADMIN_REQUIRED';end if;$gate$;
BEGIN
 src:=pg_get_functiondef('platform_private.admin_register_roster_booking(uuid,text,text,date,time,text,text,text,jsonb,text)'::regprocedure);
 header:=split_part(src,chr(10)||' LANGUAGE ',1);
 IF length(src)-length(replace(src,gate,''))<>length(gate)
    OR length(src)-length(replace(src,name||'(',''))<>length(name)+1
    OR strpos(header,'p_admin_note text)')=0 OR strpos(src,'booking_roster_lock_plan(')=0
    OR strpos(src,'REQUEST_ID_CONFLICT')=0
 THEN RAISE EXCEPTION 'ROOT_PHONE_ROSTER_COMMAND_DRIFT'; END IF;
 EXECUTE replace(replace(replace(src,name||'(','platform_private.phone_registration_roster_core('),
  'p_admin_note text)','p_admin_note text, p_native_root boolean)'),
  gate,E' if p_native_root is not true then\n'||gate||E'\n end if;');
 REVOKE ALL ON FUNCTION platform_private.phone_registration_roster_core(uuid,text,text,date,time,text,text,text,jsonb,text,boolean)
   FROM PUBLIC,anon,authenticated,service_role;
 EXECUTE header||$wrapper$
 LANGUAGE sql SECURITY DEFINER SET search_path='' AS $fn$
  SELECT platform_private.phone_registration_roster_core(p_tenant_id,p_request_id,p_actor,p_booking_date,p_start_time,
    p_contact_surname,p_contact_salutation,p_contact_phone,p_participants,p_admin_note,false)
 $fn$;
 $wrapper$;
END $roster$;

CREATE FUNCTION platform_private.install_root_phone_registration(tid uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $installer$
DECLARE s text; src text; header text; original text; core text; gate text; result_type regtype; tenant_row regtype;
 sig constant text:='(text,text,date,time,text,text,text,jsonb,text)';
 tail constant text:=$tail$p_admin_note text DEFAULT ''::text)$tail$;
BEGIN
 SELECT runtime_schema INTO STRICT s FROM platform_private.tenants WHERE id=tid;
 IF s IS DISTINCT FROM ('business_'||replace(tid::text,'-',''))
 THEN RAISE EXCEPTION 'ROOT_PHONE_SCHEMA_DRIFT'; END IF;
 original:=format('%I.admin_create_phone_booking_request',s);
 core:=format('%I.phone_registration_legacy_core',s);
 SELECT pg_get_functiondef(oid),prorettype::regtype INTO STRICT src,result_type
 FROM pg_proc WHERE oid=(original||sig)::regprocedure;
 tenant_row:=format('%I.bookings',s)::regtype;
 gate:=format($gate$  if not exists (
    select 1 from %I.admins
    where line_user_id = p_actor and role = 'admin' and status = 'active'
  ) then raise exception 'ADMIN_REQUIRED'; end if;$gate$,s);
 header:=split_part(src,chr(10)||' LANGUAGE ',1);
 IF length(src)-length(replace(src,gate,''))<>length(gate)
    OR length(src)-length(replace(src,original||'(',''))<>length(original)+1
    OR strpos(header,tail)=0 OR strpos(src,'BOOKING_ROSTER_REQUIRED')=0
    OR strpos(src,'REQUEST_ID_CONFLICT')=0
 THEN RAISE EXCEPTION 'ROOT_PHONE_LEGACY_COMMAND_DRIFT'; END IF;
 EXECUTE replace(replace(replace(replace(src,original||'(',core||'('),
   tail,'p_admin_note text, p_native_root boolean)'),
   chr(10)||' RETURNS '||result_type,chr(10)||' RETURNS '||tenant_row),
   gate,E'  if p_native_root is not true then\n'||gate||E'\n  end if;');
 EXECUTE 'revoke all on function '||core||'(text,text,date,time,text,text,text,jsonb,text,boolean) from public,anon,authenticated,service_role';
END $installer$;
REVOKE ALL ON FUNCTION platform_private.install_root_phone_registration(uuid)
 FROM PUBLIC,anon,authenticated,service_role;

DO $tenants$ DECLARE tid uuid; BEGIN
 FOR tid IN SELECT id FROM platform_private.tenants WHERE runtime_schema IS NOT NULL ORDER BY runtime_schema LOOP
  PERFORM platform_private.install_root_phone_registration(tid);
 END LOOP;
END $tenants$;

ALTER FUNCTION public.platform_provision_business(uuid) RENAME TO platform_provision_before_root_phone_register;
REVOKE ALL ON FUNCTION public.platform_provision_before_root_phone_register(uuid) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.platform_provision_business(p_tenant_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $provision$
BEGIN
 PERFORM public.platform_provision_before_root_phone_register(p_tenant_id);
 PERFORM platform_private.install_root_phone_registration(p_tenant_id);
END $provision$;
REVOKE ALL ON FUNCTION public.platform_provision_business(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_provision_business(uuid) TO service_role;

CREATE FUNCTION public.platform_root_native_phone_booking_create(
 p_slug text,p_session_hash text,p_request_id text,p_booking_date date,p_start_time time,
 p_contact_surname text,p_contact_salutation text,p_contact_phone text,p_items jsonb,p_participants jsonb,p_admin_note text
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $root$
DECLARE access jsonb; t platform_private.tenants; result jsonb;
BEGIN
 access:=public.platform_root_merchant_workbench_session(p_slug,'admin',p_session_hash);
 SELECT * INTO STRICT t FROM platform_private.tenants WHERE id=(access->>'tenantId')::uuid;
 -- Match PostgREST's price-before-write order for this verified tenant only.
 PERFORM pg_advisory_xact_lock(hashtextextended('booking-prices:'||t.runtime_schema,0));
 access:=platform_private.lock_root_native_workbench_session_target(p_slug,'admin',p_session_hash,t.id,t.runtime_schema);
 SELECT * INTO STRICT t FROM platform_private.tenants WHERE id=t.id;
 IF t.features->'booking' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;
 IF p_request_id IS NULL OR p_request_id !~ '^PHONE-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
 THEN RAISE EXCEPTION 'INVALID_REQUEST_ID'; END IF;
 IF p_booking_date IS NULL OR NOT isfinite(p_booking_date) OR p_start_time IS NULL
    OR p_start_time>=time '24:00' OR extract(second FROM p_start_time)<>0
 THEN RAISE EXCEPTION 'INVALID_BOOKING_SLOT'; END IF;
 IF (p_items IS NULL)=(p_participants IS NULL) THEN RAISE EXCEPTION 'INVALID_BOOKING_ITEMS'; END IF;
 IF p_participants IS NOT NULL THEN
  result:=platform_private.phone_registration_roster_core(t.id,p_request_id,access->>'actor',p_booking_date,p_start_time,
    p_contact_surname,p_contact_salutation,p_contact_phone,p_participants,p_admin_note,true);
  result:=jsonb_build_object('bookingId',result->'id','bookingSource','phone','status',result->'status');
 ELSE
  EXECUTE format($register$SELECT jsonb_build_object('bookingId',r.id,'bookingSource','phone','status',r.status)
    FROM %I.phone_registration_legacy_core($1,$2,$3,$4,$5,$6,$7,$8,$9,true) r$register$,t.runtime_schema)
   INTO STRICT result USING p_request_id,access->>'actor',p_booking_date,p_start_time,p_contact_surname,
     p_contact_salutation,p_contact_phone,p_items,p_admin_note;
 END IF;
 -- A write that crossed the workbench deadline while waiting on booking or
 -- technician locks must roll back all persisted rows and side effects.
 IF (access->>'sessionExpiresAt')::timestamptz<=clock_timestamp()
 THEN RAISE EXCEPTION 'WORKBENCH_SESSION_INVALID'; END IF;
 RETURN result;
END $root$;
REVOKE ALL ON FUNCTION public.platform_root_native_phone_booking_create(text,text,text,date,time,text,text,text,jsonb,jsonb,text)
 FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_root_native_phone_booking_create(text,text,text,date,time,text,text,text,jsonb,jsonb,text)
 TO service_role;

-- Read back newly registered phone rows through the same date-scoped list,
-- without enabling a member-only edit operation or adding contact details.
DO $readback$
DECLARE src text; before_text text; after_text text;
BEGIN
 src:=pg_get_functiondef('public.platform_root_native_booking_edit_list(text,text,date)'::regprocedure);
 before_text:=$before$    coalesce(nullif(trim(m.display_name),''),'會員') as display_name
   from %1$I.bookings b join %1$I.members m on m.id=b.member_id
   where b.booking_date=$1 and b.status in ('pending','confirmed')$before$;
 after_text:=$after$    case when m.id is null then '電話預約'
      else coalesce(nullif(trim(m.display_name),''),'會員') end as display_name,
    m.id is not null as is_member
   from %1$I.bookings b left join %1$I.members m on m.id=b.member_id
   where b.booking_date=$1 and b.status in ('pending','confirmed')
     and (m.id is not null or (b.member_id is null and b.status='confirmed'
       and b.contact_source='custom' and starts_with(b.request_id,'PHONE-')))$after$;
 IF length(src)-length(replace(src,before_text,''))<>length(before_text)
 THEN RAISE EXCEPTION 'ROOT_PHONE_READBACK_SELECTION_DRIFT'; END IF;
 src:=replace(src,before_text,after_text);
 before_text:=$before$    'editCapabilities',jsonb_build_object('technician',true,'items',g.can_edit_items))$before$;
 after_text:=$after$    'bookingSource',case when b.is_member then 'member' else 'phone' end,
    'editCapabilities',jsonb_build_object('technician',b.is_member,'items',b.is_member and g.can_edit_items))$after$;
 IF length(src)-length(replace(src,before_text,''))<>length(before_text)
 THEN RAISE EXCEPTION 'ROOT_PHONE_READBACK_PERMISSIONS_DRIFT'; END IF;
 EXECUTE replace(src,before_text,after_text);
END $readback$;
NOTIFY pgrst,'reload schema';

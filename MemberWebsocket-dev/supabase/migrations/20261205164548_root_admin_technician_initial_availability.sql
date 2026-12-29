-- The native root workbench retains its target lock and idempotency rules.
-- Closed-feature roster drafts still use their original draft-only path.
DO $patch$
DECLARE definition text; item record;
BEGIN
 FOR item IN SELECT * FROM (VALUES
  ('public.platform_root_native_roster_profile(text,text,jsonb)'::regprocedure,
   $a$p_input->>'hash',p_input->'profile');$a$,
   $b$p_input->>'hash',(p_input->'profile')||jsonb_build_object('requireSetup',true));$b$),
  ('public.platform_root_merchant_technician_roster(text,text,timestamptz,uuid,timestamptz,uuid,text,jsonb)'::regprocedure,
   $a$p_profile - ARRAY['name','gender','sortOrder','active','serviceIds']$a$,
   $b$p_profile - ARRAY['name','gender','sortOrder','active','serviceIds','availability','requireSetup']$b$),
  ('public.platform_root_merchant_technician_roster(text,text,timestamptz,uuid,timestamptz,uuid,text,jsonb)'::regprocedure,
   $a$ result:=jsonb_build_object('business',t.slug,'id',tech_id);$a$,
   $b$ IF p_profile ? 'availability' THEN
  PERFORM platform_private.apply_admin_technician_setup(t,tech_id,p_profile->'availability');
 ELSIF p_profile->'requireSetup'='true'::jsonb THEN
  PERFORM platform_private.require_admin_technician_setup(t,tech_id);
 END IF;
 result:=jsonb_build_object('business',t.slug,'id',tech_id);$b$),
  ('public.platform_root_native_technician_availability(text,text,text,uuid,jsonb)'::regprocedure,
   $a$ RETURN payload||jsonb_build_object('version',fingerprint);$a$,
   $b$ RETURN payload||jsonb_build_object('version',fingerprint,'profileSetup',platform_private.admin_technician_setup_state(t,p_technician));$b$)
 ) AS edits(signature,anchor,updated)
 LOOP
  definition:=pg_get_functiondef(item.signature);
  IF length(definition)-length(replace(definition,item.anchor,''))<>length(item.anchor)
  THEN RAISE EXCEPTION 'ROOT_ADMIN_TECHNICIAN_SETUP_CONTRACT_CHANGED: %',item.signature; END IF;
  EXECUTE replace(definition,item.anchor,item.updated);
 END LOOP;
END $patch$;
-- Native review pairing transaction.
-- Mirror the ordinary pairing boundary in the already-locked native helper.
-- Review/provisioning and the legacy no-setup pairing retain their behavior.
DO $pairing$
DECLARE src text;
 pairing_anchor constant text:=E'   if existing_applicant is not null then\n    update platform_private.technician_applications set technician_id=null';
 save_anchor constant text:='  insert into platform_private.audit_events(actor,tenant_id,action,detail)
   values(p_actor,t.id,''TECHNICIAN_ROSTER_SAVED'',';
BEGIN
 src:=pg_get_functiondef('platform_private.root_native_technician_review_apply(platform_private.tenants,text,timestamptz,text,jsonb)'::regprocedure);
 IF length(src)-length(replace(src,pairing_anchor,''))<>length(pairing_anchor)
 OR length(src)-length(replace(src,save_anchor,''))<>length(save_anchor)
 THEN RAISE EXCEPTION 'ROOT_NATIVE_TECHNICIAN_PAIRING_SETUP_CONTRACT_CHANGED'; END IF;
 src:=replace(src,pairing_anchor,$pre$   if existing_applicant is not null then
    IF p_body ? 'availability' THEN
     PERFORM platform_private.assert_admin_technician_setup_version(t,tech_id,p_body->'availability');
     p_body:=jsonb_set(p_body,'{availability}',(p_body->'availability')-'expectedVersion');
    END IF;
    update platform_private.technician_applications set technician_id=null$pre$);
 EXECUTE replace(src,save_anchor,$post$  IF p_body ? 'availability' THEN
   PERFORM platform_private.apply_admin_technician_setup(t,created_id,p_body->'availability');
  END IF;
$post$||save_anchor);
END $pairing$;
NOTIFY pgrst,'reload schema';

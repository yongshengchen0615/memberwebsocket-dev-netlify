-- Permit the verified root settings transaction to prepare texts before
-- activation. The native workbench's existing closed-feature broadcast gate
-- stays in place; notification dispatch and appointment operations are unchanged.
DO $patch$
DECLARE target regprocedure; definition text; anchor text; patch text;
BEGIN
 FOR target,anchor,patch IN VALUES
 ('public.platform_root_native_booking_settings(text,text,text,jsonb)'::regprocedure,
  $gate$IF t.features->'booking' IS DISTINCT FROM 'true'::jsonb AND p_action NOT IN
      ('admin.booking.manage.bootstrap','admin.booking.settings.save',
       'admin.booking.resources.bootstrap','admin.booking.resources.settings.save','admin.booking.risk.get')
    THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;$gate$,
  $gate$IF t.features->'booking' IS DISTINCT FROM 'true'::jsonb AND p_action NOT IN
      ('admin.booking.manage.bootstrap','admin.booking.settings.save','admin.booking.messages.save',
       'admin.booking.resources.bootstrap','admin.booking.resources.settings.save','admin.booking.risk.get')
    THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;$gate$),
 ('public.platform_root_merchant_settings_booking_messages(text,text,timestamptz,timestamptz,uuid,text,jsonb)'::regprocedure,
  $gate$IF t.features->'booking' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;$gate$,
  '-- Root-only template settings do not dispatch any notification.')
 LOOP
  definition:=pg_get_functiondef(target);
  IF length(definition)-length(replace(definition,anchor,''))<>length(anchor)
  THEN RAISE EXCEPTION 'ROOT_PRECONFIGURE_BOOKING_MESSAGES_CONTRACT_CHANGED: %',target; END IF;
  EXECUTE replace(definition,anchor,patch);
 END LOOP;
END $patch$;
NOTIFY pgrst,'reload schema';

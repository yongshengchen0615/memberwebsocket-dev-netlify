-- Prepare booking-only configuration under the verified native root session.
-- Keep appointment/leave operations, legacy closures, and user broadcasts
-- unavailable while the booking feature is closed.
DO $patch$
DECLARE target regprocedure; definition text; anchor text; patch text;
 booking_gate constant text:='IF t.features->''booking'' IS DISTINCT FROM ''true''::jsonb THEN RAISE EXCEPTION ''PLATFORM_FEATURE_DISABLED''; END IF;';
 booking_notify constant text:='EXECUTE format(''INSERT INTO %I.realtime_events(scope,event_type) VALUES (''''member'''',$1),(''''admin'''',$1)'',p) USING p_action;';
BEGIN
 FOR target,anchor,patch IN VALUES
 ('public.platform_root_native_booking_settings(text,text,text,jsonb)'::regprocedure,booking_gate,
  'IF t.features->''booking'' IS DISTINCT FROM ''true''::jsonb AND p_action NOT IN
      (''admin.booking.manage.bootstrap'',''admin.booking.settings.save'',
       ''admin.booking.resources.bootstrap'',''admin.booking.resources.settings.save'',''admin.booking.risk.get'')
    THEN RAISE EXCEPTION ''PLATFORM_FEATURE_DISABLED''; END IF;'),
 ('public.platform_root_merchant_booking_resources(text,text,timestamptz,timestamptz,integer,uuid,boolean)'::regprocedure,booking_gate,
  '-- Read/save the private booking resource rules before activation; no booking is modified.')
 LOOP
  definition:=pg_get_functiondef(target);
  IF length(definition)-length(replace(definition,anchor,''))<>length(anchor)
  THEN RAISE EXCEPTION 'ROOT_PRECONFIGURE_BOOKING_CONTRACT_CHANGED: %',target; END IF;
  definition:=replace(definition,anchor,patch);
  IF target='public.platform_root_native_booking_settings(text,text,text,jsonb)'::regprocedure THEN
   IF length(definition)-length(replace(definition,booking_notify,''))<>3*length(booking_notify)
   THEN RAISE EXCEPTION 'ROOT_PRECONFIGURE_BOOKING_INVALIDATION_CONTRACT_CHANGED'; END IF;
   definition:=replace(definition,booking_notify,
    'IF t.features->''booking'' = ''true''::jsonb THEN '||booking_notify||' END IF;');
  END IF;
  EXECUTE definition;
 END LOOP;
END $patch$;
NOTIFY pgrst,'reload schema';

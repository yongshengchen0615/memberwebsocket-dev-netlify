-- Use the booking start for NEW no-show events and grace validation.
-- Existing time records, restriction snapshots, and service-completion
-- time checks are intentionally unchanged.
DO $risk_start$
DECLARE
  d text;
  s text;
  target regprocedure;
BEGIN
  -- Future business provisioning keeps the real existing risk installer.
  target := 'platform_private.install_booking_risk(text)'::regprocedure;
  d := pg_get_functiondef(target);
  IF length(d)-length(replace(d,'new.end_at','')) <> 3*length('new.end_at') THEN
    RAISE EXCEPTION 'BOOKING_NO_SHOW_RISK_INSTALL_CONTRACT_CHANGED';
  END IF;
  EXECUTE replace(d,'new.end_at','new.start_at');

  -- Existing tenant triggers: use the same timestamp for grace and event
  -- counting so an appointment marked before service ends can count now.
  FOR s IN SELECT runtime_schema FROM platform_private.tenants WHERE runtime_schema IS NOT NULL LOOP
    IF s !~ '^business_[a-f0-9]{32}$' THEN RAISE EXCEPTION 'INVALID_BUSINESS_SCHEMA'; END IF;
    target := format('%I.booking_record_no_show()',s)::regprocedure;
    d := pg_get_functiondef(target);
    IF length(d)-length(replace(d,'new.end_at','')) <> 3*length('new.end_at') THEN
      RAISE EXCEPTION 'BOOKING_NO_SHOW_RISK_WRITE_CONTRACT_CHANGED: %',s;
    END IF;
    EXECUTE replace(d,'new.end_at','new.start_at');
  END LOOP;

  -- The root and ordinary admin workbench share this writer and the
  -- tenant trigger above. Keep all other checks and audit writes intact.
  target := 'platform_private.mark_booking_no_show(text,text,text,uuid,timestamptz,text)'::regprocedure;
  d := pg_get_functiondef(target);
  IF length(d)-length(replace(d,'b.end_at','')) <> 2*length('b.end_at')
    OR length(d)-length(replace(d,'updated_at,end_at,member_id','')) <> length('updated_at,end_at,member_id')
  THEN RAISE EXCEPTION 'BOOKING_NO_SHOW_SHARED_WRITE_CONTRACT_CHANGED'; END IF;
  EXECUTE replace(replace(d,'b.end_at','b.start_at'),'updated_at,end_at,member_id','updated_at,start_at,member_id');

  -- The original public compatibility writer has the same boundary and
  -- no merchant policy; do not alter its authorization or audit.
  target := to_regprocedure('public.admin_mark_booking_no_show(text,uuid,timestamptz,text)');
  IF target IS NOT NULL THEN
    d := pg_get_functiondef(target);
    IF length(d)-length(replace(d,'b.end_at','')) <> 2*length('b.end_at') THEN
      RAISE EXCEPTION 'BOOKING_NO_SHOW_PUBLIC_WRITE_CONTRACT_CHANGED';
    END IF;
    EXECUTE replace(d,'b.end_at','b.start_at');
  END IF;
END $risk_start$;
NOTIFY pgrst,'reload schema';

-- A missed appointment can be recorded after its start + configured grace.
-- Settlement and preview still require the service to have ended.
DO $tech_no_show$
DECLARE d text; anchor text; replacement text;
BEGIN
 d:=pg_get_functiondef('public.platform_technician_booking_workspace(uuid,text,text,timestamptz,text,jsonb)'::regprocedure);
 FOR anchor,replacement IN VALUES
  ($old$if b.end_at is null or b.end_at>timezone('Asia/Taipei',clock_timestamp()) then raise exception 'BOOKING_NOT_FINISHED_YET';end if;$old$,
   $new$if p_action<>'booking.no_show' and (b.end_at is null or b.end_at>timezone('Asia/Taipei',clock_timestamp())) then raise exception 'BOOKING_NOT_FINISHED_YET';end if;$new$),
  ('b.end_at+make_interval(mins=>coalesce((select case when c.enabled then c.grace_minutes else 0 end',
   'b.start_at+make_interval(mins=>coalesce((select case when c.enabled then c.grace_minutes else 0 end')
 LOOP
  IF length(d)-length(replace(d,anchor,''))<>length(anchor)
  THEN RAISE EXCEPTION 'TECHNICIAN_NO_SHOW_START_CONTRACT_CHANGED'; END IF;
  d:=replace(d,anchor,replacement);
 END LOOP;
 EXECUTE d;
END $tech_no_show$;
NOTIFY pgrst,'reload schema';

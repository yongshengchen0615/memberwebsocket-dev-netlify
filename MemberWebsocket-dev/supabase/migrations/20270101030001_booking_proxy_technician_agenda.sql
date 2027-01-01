-- The technician's date views are read-only. Retain their existing pairing
-- window, active reservation, date and own-participant filters, including
-- overnight bookings. The confirmed/cancelled action lists stay unchanged.
DO $agenda$
DECLARE
 sig regprocedure;
 src text;
 original text;
 candidate constant text:=$pending$
      or (b.status='pending' and starts_with(b.request_id,'BOOK-PROXY:')
       and exists(select 1 from %1$I.booking_audit_events a
        where a.target_type='booking' and a.target_id=b.id::text
         and a.action='BOOKING_PROXY_REQUESTED' and a.result='success' and a.actor_role='admin'))
 $pending$;
BEGIN
 FOREACH sig IN ARRAY ARRAY[
   'platform_private.technician_booking_day(text,uuid,timestamptz,date)'::regprocedure,
   'platform_private.technician_booking_month(text,uuid,timestamptz,date)'::regprocedure
 ] LOOP
  src:=pg_get_functiondef(sig);
  IF strpos(src,'$day$')>0 THEN
   original:='b.status in (''confirmed'',''cancelled'')';
   IF strpos(src,'''bookingName'',booking_name')=0 THEN RAISE EXCEPTION 'PROXY_TECHNICIAN_DAY_DRIFT'; END IF;
   -- Pending appointments need the reserved work only, not the member's name.
   src:=replace(src,'''bookingName'',booking_name',
     '''bookingName'',case when status=''pending'' then ''會員代約'' else booking_name end');
  ELSE
   original:='b.status=''confirmed''';
   IF strpos(src,'$month$')=0 OR strpos(src,'select b.id'||chr(10))=0
      OR strpos(src,'technician_booking_assignments($1,b.id,''confirmed'')')=0
   THEN RAISE EXCEPTION 'PROXY_TECHNICIAN_MONTH_DRIFT'; END IF;
   src:=replace(src,'select b.id'||chr(10),'select b.id,b.status'||chr(10));
   src:=replace(src,'technician_booking_assignments($1,b.id,''confirmed'')',
     'technician_booking_assignments($1,b.id,b.status)');
  END IF;
  IF length(src)-length(replace(src,original,''))<>length(original) OR strpos(src,'where '||original)=0
     OR strpos(src,'a.technician_id=$2')=0 OR strpos(src,'$3::timestamptz is null')=0
  THEN RAISE EXCEPTION 'PROXY_TECHNICIAN_AGENDA_DRIFT'; END IF;
  EXECUTE replace(src,original,'('||original||candidate||')');
 END LOOP;
END $agenda$;

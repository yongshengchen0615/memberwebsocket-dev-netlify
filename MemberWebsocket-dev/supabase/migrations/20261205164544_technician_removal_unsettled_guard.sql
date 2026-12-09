-- A past confirmed booking can still need settlement. Only permanent roster
-- removal is restricted by past open bookings; unlink keeps its original time
-- boundary. Both service-only routes retain their original scopes and locks.
CREATE FUNCTION pg_temp.guard_technician_roster_removal(target regprocedure)
RETURNS void LANGUAGE plpgsql SET search_path='' AS $fn$
DECLARE body text; needle text;
 one_booking constant text:='and status in (''''pending'''',''''confirmed'''') and party_size=1 and end_at>$2';
 participants constant text:='where r.technician_id=$1 and r.is_active and r.end_at>$2 and b.status';
 arguments constant text:='into blocked using p_technician_id,clock_timestamp() at time zone ''Asia/Taipei'';';
BEGIN
 body:=pg_get_functiondef(target);
 FOREACH needle IN ARRAY ARRAY[one_booking,participants,arguments]
 LOOP
  IF length(body)-length(replace(body,needle,''))<>length(needle)
  THEN RAISE EXCEPTION 'TECHNICIAN_REMOVAL_OPEN_BOOKING_CONTRACT_CHANGED: %',target; END IF;
 END LOOP;
 body:=replace(body,one_booking,replace(one_booking,'end_at>$2','($3 or end_at>$2)'));
 body:=replace(body,participants,replace(participants,'r.end_at>$2','($3 or r.end_at>$2)'));
 body:=replace(body,arguments,replace(arguments,';',',p_action=''roster.remove'';'));
 EXECUTE body;
END $fn$;

SELECT pg_temp.guard_technician_roster_removal(
 'public.platform_technician_roster_lifecycle(text,uuid,timestamptz,text,uuid,timestamptz,uuid,uuid)'::regprocedure);

-- Native root workbench uses the same check under its verified session.
SELECT pg_temp.guard_technician_roster_removal(
 'public.platform_root_native_technician_roster_lifecycle(text,text,text,uuid,timestamptz,uuid,uuid)'::regprocedure);

-- Match 20261130095113 in the native root branch that preserves a disabled
-- points feature's historical reward. Only booking_items has service_type.
DO $patch$
DECLARE target constant regprocedure:='public.platform_root_native_booking_catalog(text,text,text,jsonb)'::regprocedure;
 definition text;
 stale_write constant text:=$old$       EXECUTE format($rename$
        UPDATE %1$I.booking_participant_items i SET service_type=$1 FROM %1$I.booking_participants p
         JOIN %1$I.bookings b ON b.id=p.booking_id
         WHERE p.id=i.participant_id AND b.status IN ('pending','confirmed') AND lower(btrim(i.service_type))=lower(btrim($2))
       $rename$,p) USING next_type,old_type;$old$;
BEGIN
 definition:=pg_get_functiondef(target);
 IF length(definition)-length(replace(definition,stale_write,''))<>length(stale_write)
 THEN RAISE EXCEPTION 'ROOT_NATIVE_BOOKING_TYPE_RENAME_COMPAT_CONTRACT_CHANGED'; END IF;
 EXECUTE replace(definition,stale_write,'       -- Grouped classification is stored on booking_items as well.');
END $patch$;
NOTIFY pgrst,'reload schema';

-- A completed member cancellation releases an assignment even if the
-- reservation had not yet been confirmed. A request awaiting review is not
-- a cancellation. Keep current tenant/recipient/LINE proof and lease checks.
do $change$
declare src text; s text;
 old_status constant text:='b.cancellation_source_status=''confirmed''';
 old_row constant text:='(r.is_active or $3=''cancelled'')';
 new_row constant text:='(($3<>''cancelled'' and r.is_active) or ($3=''cancelled'' and r.start_at=b.start_at and r.end_at<=b.end_at))';
 old_gate constant text:='OLD.status is distinct from ''confirmed''';
 old_trigger constant text:='old.status = ''''confirmed'''' and new.status = ''''cancelled''''';
begin
 select pg_get_functiondef('platform_private.technician_booking_card_projection(uuid,uuid,text,text)'::regprocedure) into strict src;
 if position(old_status in src)=0 or length(src)-length(replace(src,old_row,''))<>2*length(old_row)
 then raise exception 'TECHNICIAN_MEMBER_CANCELLATION_PROJECTION_DRIFT';end if;
 -- Assignment rows are deactivated on cancellation. Only include rows on
 -- the cancelled appointment's actual time, not stale/inactive prior slots.
 execute replace(replace(src,old_status,'b.cancellation_source_status in (''pending'',''confirmed'')'),old_row,new_row);
 select pg_get_functiondef('platform_private.enqueue_technician_booking_notice()'::regprocedure) into strict src;
 if position(old_gate in src)=0 then raise exception 'TECHNICIAN_MEMBER_CANCELLATION_TRIGGER_DRIFT';end if;
 execute replace(src,old_gate,'(OLD.status is null or OLD.status not in (''pending'',''confirmed''))');
 select pg_get_functiondef('platform_private.install_technician_card_events(text)'::regprocedure) into strict src;
 if position(old_trigger in src)=0 then raise exception 'TECHNICIAN_MEMBER_CANCELLATION_INSTALLER_DRIFT';end if;
 execute replace(src,old_trigger,'old.status in (''''pending'''',''''confirmed'''') and new.status = ''''cancelled''''');
 -- Reinstall triggers only. Do not replay or requeue historical cancellations.
 for s in select runtime_schema from platform_private.tenants where runtime_schema is not null loop
  perform platform_private.install_technician_card_events(s);
 end loop;
end $change$;
notify pgrst,'reload schema';

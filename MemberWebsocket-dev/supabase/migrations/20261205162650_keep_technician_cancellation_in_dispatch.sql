-- The legacy lifecycle claim filter only recognizes booking-id-prefixed
-- cancellation events. Technician cards intentionally use a separate key.
-- Keep only well-formed technician cancellation jobs for cancelled bookings;
-- their existing delivery resolver still verifies exact live recipient proof.
do $change$
declare
  tpl jsonb; entry jsonb; items jsonb:='[]'; definition text; t record; found_count int:=0;
  old_guard constant text:=$old$(b.status = 'cancelled' and q.event_key not like (b.id::text || ':cancelled:%'))$old$;
  new_guard constant text:=$new$(b.status = 'cancelled' and q.event_key not like (b.id::text || ':cancelled:%')
        and not (q.channel = 'technician' and q.event_key ~ '^technician-v2:cancelled:[0-9]{1,18}:[a-f0-9]{32}$'))$new$;
begin
  select snapshot into strict tpl from platform_private.business_templates
    where version='business-v1-20261019' for update;
  for entry in select value from jsonb_array_elements(tpl->'functions') loop
    if entry->>'name'='claim_booking_notifications' then
      definition:=entry->>'definition';
      if (length(definition)-length(replace(definition,old_guard,'')))<>length(old_guard) then
        raise exception 'TECHNICIAN_CANCELLATION_CLAIM_TEMPLATE_DRIFT';
      end if;
      entry:=jsonb_set(entry,'{definition}',to_jsonb(replace(definition,old_guard,new_guard)));
      found_count:=found_count+1;
    end if;
    items:=items||jsonb_build_array(entry);
  end loop;
  if found_count<>1 then raise exception 'TECHNICIAN_CANCELLATION_CLAIM_TEMPLATE_MISSING';end if;
  update platform_private.business_templates set snapshot=jsonb_set(tpl,'{functions}',items)
    where version='business-v1-20261019';

  for t in select runtime_schema from platform_private.tenants where runtime_schema is not null loop
    if t.runtime_schema !~ '^business_[a-f0-9]{32}$' then raise exception 'INVALID_NOTIFICATION_RUNTIME_SCHEMA';end if;
    select pg_get_functiondef(format('%I.claim_booking_notifications(integer)',t.runtime_schema)::regprocedure) into strict definition;
    if (length(definition)-length(replace(definition,old_guard,'')))<>length(old_guard) then
      raise exception 'TECHNICIAN_CANCELLATION_CLAIM_RUNTIME_DRIFT';
    end if;
    execute replace(definition,old_guard,new_guard);
  end loop;
end $change$;
-- Historical rows are not requeued automatically: recovery is separately scoped.
notify pgrst,'reload schema';

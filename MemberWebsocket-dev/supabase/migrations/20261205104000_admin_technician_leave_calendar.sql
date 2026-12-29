-- Match the technician portal's discrete dates without changing its identity
-- flow or the administrative availability version and permission contract.
create or replace function public.platform_admin_technician_availability(
 p_actor text,p_tenant_id uuid,p_issued_at timestamptz,p_technician_id uuid,p_action text,p_body jsonb
) returns jsonb language plpgsql security invoker set search_path='' as $fn$
declare t platform_private.tenants; present boolean; payload jsonb; fingerprint text;
 item jsonb; d date; first_day date; last_day date; days date[]:='{}';
 today date:=(clock_timestamp() at time zone 'Asia/Taipei')::date;
begin
 if p_action is null or p_action not in ('get','schedule.save','vacation.add','vacation.save','vacation.remove')
    or p_technician_id is null or jsonb_typeof(p_body) is distinct from 'object'
 then raise exception 'PLATFORM_INVALID_INPUT';end if;
 select * into t from platform_private.tenants where id=p_tenant_id;
 if not found then raise exception 'BUSINESS_FORBIDDEN';end if;
 if t.owner_line_user_id=p_actor then
  t:=platform_private.require_merchant_access(p_actor,p_tenant_id,p_issued_at);
 else
  select * into t from platform_private.tenants where id=p_tenant_id for update;
  if public.platform_operator_authorization(p_actor,p_tenant_id,p_issued_at)->'booking' is distinct from 'true'::jsonb
   then raise exception 'BUSINESS_FORBIDDEN';end if;
 end if;
 if t.features->'booking' is distinct from 'true'::jsonb or t.features->'technician'='false'::jsonb
    or t.runtime_schema is distinct from ('business_'||replace(t.id::text,'-',''))
 then raise exception 'TECHNICIAN_UNAVAILABLE';end if;

 execute format('select true from %I.booking_technicians k where k.id=$1
   and to_jsonb(k)->>''removed_at'' is null for share',t.runtime_schema) into present using p_technician_id;
 if present is distinct from true then raise exception 'TECHNICIAN_NOT_FOUND';end if;
 perform pg_advisory_xact_lock(hashtextextended('technician:availability:'||t.id::text||':'||p_technician_id::text,0));
 payload:=platform_private.technician_availability_state(t,p_technician_id,false);
 fingerprint:=encode(sha256(convert_to(payload::text,'UTF8')),'hex');
 if p_action<>'get' then
  if p_body->>'expectedVersion' is distinct from fingerprint then raise exception 'PLATFORM_CONFLICT';end if;
  if p_action='vacation.save' then
   if jsonb_typeof(p_body->'dates') is distinct from 'array' then raise exception 'PLATFORM_INVALID_INPUT';end if;
   if jsonb_array_length(p_body->'dates') not between 1 and 62 then raise exception 'PLATFORM_INVALID_INPUT';end if;
   for item in select value from jsonb_array_elements(p_body->'dates') loop
    if jsonb_typeof(item) is distinct from 'string' or (item#>>'{}') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    then raise exception 'PLATFORM_INVALID_INPUT';end if;
    begin d:=(item#>>'{}')::date;
    exception when datetime_field_overflow or invalid_datetime_format then raise exception 'PLATFORM_INVALID_INPUT';end;
    if d<today or d>today+730 or d=any(days) then raise exception 'PLATFORM_INVALID_INPUT';end if;
    days:=array_append(days,d);
   end loop;
   -- The existing availability transaction holds the same lock for every
   -- range. If any has a booking or overlap, none of the ranges persist.
   for d in select day_value from unnest(days) day_value order by day_value loop
    if first_day is null then first_day:=d;last_day:=d;
    elsif d=last_day+1 then last_day:=d;
    else
     perform platform_private.technician_availability_write(t,p_technician_id,'vacation.add',
       jsonb_build_object('startDate',to_char(first_day,'YYYY-MM-DD'),'endDate',to_char(last_day,'YYYY-MM-DD')));
     first_day:=d;last_day:=d;
    end if;
   end loop;
   perform platform_private.technician_availability_write(t,p_technician_id,'vacation.add',
     jsonb_build_object('startDate',to_char(first_day,'YYYY-MM-DD'),'endDate',to_char(last_day,'YYYY-MM-DD')));
  else
   perform platform_private.technician_availability_write(t,p_technician_id,p_action,p_body-'reason');
  end if;
  insert into platform_private.audit_events(actor,tenant_id,action,detail)
  values(p_actor,t.id,'TECHNICIAN_AVAILABILITY_UPDATED',jsonb_build_object('technicianId',p_technician_id,'operation',p_action));
  payload:=platform_private.technician_availability_state(t,p_technician_id,false);
  fingerprint:=encode(sha256(convert_to(payload::text,'UTF8')),'hex');
 end if;
 -- Private notes written in the technician's own portal are not needed by
 -- the booking admin. IDs and civil dates suffice for the existing controls.
 return payload||jsonb_build_object('version',fingerprint);
end $fn$;

notify pgrst,'reload schema';

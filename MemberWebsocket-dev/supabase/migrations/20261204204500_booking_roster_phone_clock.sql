-- Serialize requests against phone occupancy by actual local dates. Service
-- rechecks take these locks before reading availability. A window can cross
-- midnight; reader and writer have to intersect at least one fenced date.
create function platform_private.booking_roster_lock_local_dates(
 p_tenant_id uuid,p_start timestamp,p_end timestamp,p_buffer integer
) returns void
language plpgsql volatile security invoker set search_path='' as $fn$
declare d date; first_day date; last_day date;
begin
 if p_tenant_id is null or p_start is null or p_end is null
   or not isfinite(p_start) or not isfinite(p_end) or p_end<=p_start
   or p_end-p_start>interval '1 day' or p_buffer is null or p_buffer not between 0 and 1439
 then raise exception 'INVALID_BOOKING_SLOT';end if;
 first_day:=(p_start-make_interval(mins=>p_buffer))::date;
 last_day:=(p_end+make_interval(mins=>p_buffer)-interval '1 microsecond')::date;
 for offset_days in 0..(last_day-first_day)
 loop
   d:=first_day+offset_days;
   perform pg_advisory_xact_lock(hashtextextended('booking:phone-clock:'||p_tenant_id::text||':'||d::text,0));
 end loop;
end
$fn$;
revoke all on function platform_private.booking_roster_lock_local_dates(uuid,timestamp,timestamp,integer)
 from public,anon,authenticated,service_role;

create function platform_private.install_booking_roster_phone_clock(p_tenant uuid,p_schema text)
returns void language plpgsql security definer set search_path='' as $installer$
declare sig text; def text; anchor text;
begin
 if p_schema is distinct from ('business_'||replace(p_tenant::text,'-','')) or not exists(
  select 1 from platform_private.tenants t where t.id=p_tenant and t.runtime_schema=p_schema
 ) then raise exception 'PLATFORM_INVALID_BUSINESS_SCHEMA';end if;
 sig:=format('%I.booking_guard_phone_time_conflict()',p_schema);
 def:=pg_get_functiondef(sig::regprocedure);
 if position('platform_private.booking_roster_lock_local_dates' in def)>0 then return;end if;

 anchor:='v_phone boolean;';
 if length(def)-length(replace(def,anchor,''))<>length(anchor) then raise exception 'BOOKING_ROSTER_PHONE_GUARD_CONTRACT_CHANGED';end if;
 def:=replace(def,anchor,anchor||' v_roster_enabled boolean;');

 anchor:=format('from %I.booking_settings where id=1;',p_schema);
 if length(def)-length(replace(def,anchor,''))<>length(anchor) then raise exception 'BOOKING_ROSTER_PHONE_GUARD_CONTRACT_CHANGED';end if;
 def:=replace(def,'select work_start_time,work_end_time into v_open,v_close',
   'select work_start_time,work_end_time,technician_hours_enabled into v_open,v_close,v_roster_enabled');

 anchor:=format('v_start := %I.booking_slot_start_at(new.booking_date,new.start_time,v_open,v_close);',p_schema);
 if length(def)-length(replace(def,anchor,''))<>length(anchor) then raise exception 'BOOKING_ROSTER_PHONE_GUARD_CONTRACT_CHANGED';end if;
 def:=replace(def,anchor,'if new.roster_civil_date then v_start:=new.booking_date+new.start_time; else '||anchor||' end if;');

 anchor:='perform pg_advisory_xact_lock(hashtextextended(new.booking_date::text,0));';
 if length(def)-length(replace(def,anchor,''))<>length(anchor) then raise exception 'BOOKING_ROSTER_PHONE_GUARD_CONTRACT_CHANGED';end if;
 def:=replace(def,anchor,format('if v_roster_enabled then perform platform_private.booking_roster_lock_local_dates(%L::uuid,v_start,v_end,0); else %s end if;',p_tenant,anchor));
 -- The existing guard is only triggered by writes to this schema-local
 -- relation. Execute the shared private lock under its fixed empty search
 -- path, as no PostgREST role should get an arbitrary lock RPC.
 def:=replace(def,'LANGUAGE plpgsql' || E'\n SET search_path','LANGUAGE plpgsql' || E'\n SECURITY DEFINER\n SET search_path');
 if position('SECURITY DEFINER' in def)=0 then raise exception 'BOOKING_ROSTER_PHONE_GUARD_SECURITY_CONTRACT_CHANGED';end if;
 execute def;
end
$installer$;
revoke all on function platform_private.install_booking_roster_phone_clock(uuid,text) from public,anon,authenticated,service_role;

-- Do not activate roster mode here. Provisioning and the transaction callers
-- become connected in the migration that installs the complete write path.

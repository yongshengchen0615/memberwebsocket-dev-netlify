-- Preserve existing audit, duration, snapshot, tier, owner, replay and
-- participant persistence contracts. Only the trusted roster writer may call
-- these civil-clock variants after acquiring an authoritative roster plan.
create function platform_private.booking_roster_replace_once(
 p_sql text,p_anchor text,p_replacement text
) returns text language plpgsql immutable set search_path='' as $fn$
begin
 if p_anchor is null or p_anchor='' or length(p_sql)-length(replace(p_sql,p_anchor,''))<>length(p_anchor)
 then raise exception 'BOOKING_ROSTER_WRITE_CONTRACT_CHANGED: %',left(p_anchor,140);end if;
 return replace(p_sql,p_anchor,p_replacement);
end
$fn$;

create function platform_private.install_booking_roster_internal_base_writers(p_tenant uuid,p_schema text)
returns void language plpgsql security definer set search_path='' as $installer$
declare action text; name text; internal_name text; args text; definition text; anchor text; s text;
begin
 if p_schema is distinct from ('business_'||replace(p_tenant::text,'-','')) or not exists(
  select 1 from platform_private.tenants t where t.id=p_tenant and t.runtime_schema=p_schema
 ) then raise exception 'PLATFORM_INVALID_BUSINESS_SCHEMA';end if;
 s:=format('%I.',p_schema);
 foreach action in array array['create','update'] loop
  name:=action||'_group_booking_request';
  internal_name:=action||'_group_booking_roster_base';
  args:=case when action='create'
    then 'text,uuid,date,time,uuid,jsonb,text,text,text,text,text'
    else 'uuid,timestamptz,text,text,uuid,date,time,uuid,jsonb,text,text,text,text,text' end;

  definition:=pg_get_functiondef(format('%I.%I(%s)',p_schema,name,args)::regprocedure);
  definition:=platform_private.booking_roster_replace_once(definition,'FUNCTION '||s||name||'(','FUNCTION '||s||internal_name||'(');
  anchor:=s||'booking_business_date(clock_timestamp() at time zone ''Asia/Taipei'',v_settings.work_start_time,v_settings.work_end_time)';
  definition:=platform_private.booking_roster_replace_once(definition,anchor,'(clock_timestamp() at time zone ''Asia/Taipei'')::date');
  anchor:=s||'booking_slot_start_at(p_booking_date,p_start_time,v_settings.work_start_time,v_settings.work_end_time)';
  definition:=platform_private.booking_roster_replace_once(definition,anchor,'(p_booking_date+p_start_time)');
  anchor:='not '||s||'booking_slot_fits(p_booking_date,p_start_time,v_total_duration,v_settings.work_start_time,v_settings.work_end_time,v_settings.slot_interval_minutes)';
  definition:=platform_private.booking_roster_replace_once(definition,anchor,
   '(v_total_duration not between 1 and 1439 or extract(minute from p_start_time)::int % 5<>0 or p_start_time>=time ''24:00'')');

  if action='create' then
   anchor:='request_id, service_id, member_id, booking_date, start_time, end_time, total_duration_minutes,';
   definition:=platform_private.booking_roster_replace_once(definition,anchor,'roster_civil_date, '||anchor);
   anchor:='btrim(p_request_id), v_primary_service_id, p_member_id, p_booking_date, p_start_time, v_end_time, v_total_duration,';
   definition:=platform_private.booking_roster_replace_once(definition,anchor,'true, '||anchor);
  else
   -- October tenants had an unconditional header technician lookup on
   -- update. The plan, not a fictitious header choice, owns onsite capacity.
   anchor:='select * into v_technician from '||s||'booking_technicians where id=p_technician_id for share;'||E'\n  '||
      'if not found then raise exception ''BOOKING_TECHNICIAN_NOT_FOUND''; end if;'||E'\n  '||
      'if not v_technician.is_active then raise exception ''BOOKING_TECHNICIAN_DISABLED''; end if;';
   if position('if p_technician_id is not null then' in definition)=0 then
    definition:=platform_private.booking_roster_replace_once(definition,anchor,
     'if p_technician_id is not null then '||anchor||' end if;');
   end if;
   anchor:='request_id=p_request_id, service_id=v_primary_service_id, booking_date=p_booking_date, start_time=p_start_time,';
   definition:=platform_private.booking_roster_replace_once(definition,anchor,'roster_civil_date=true, '||anchor);
   -- Preserve the stored actual historical timestamp, including the original
   -- rollover of a booking that predates technician-based service dates.
   anchor:='v_existing.booking_date + v_existing.start_time';
   if position(anchor in definition)>0 then
    definition:=platform_private.booking_roster_replace_once(definition,anchor,'v_existing.start_at');
   elsif position('v_existing.start_at' in definition)=0 then
    raise exception 'BOOKING_ROSTER_ORIGINAL_CLOCK_CONTRACT_CHANGED';
   end if;
  end if;
  execute definition;
  execute format('revoke all on function %I.%I(%s) from public,anon,authenticated,service_role',p_schema,internal_name,args);
 end loop;
end
$installer$;
revoke all on function platform_private.booking_roster_replace_once(text,text,text),
 platform_private.install_booking_roster_internal_base_writers(uuid,text) from public,anon,authenticated,service_role;

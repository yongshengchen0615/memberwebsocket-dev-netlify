-- Guard only bookings already written with the civil roster clock. Preserve
-- the existing role/CAS checks, benefits, audits and legacy edit statements.
-- This staged installer is not run automatically by this migration.
create function platform_private.install_booking_roster_admin_edit_bridge(p_tenant uuid,p_schema text)
returns void language plpgsql security definer set search_path='' as $installer$
declare action text; fn text; signature text; definition text; anchor text; s text;
begin
 if p_schema is distinct from ('business_'||replace(p_tenant::text,'-','')) or not exists(
   select 1 from platform_private.tenants t where t.id=p_tenant and t.runtime_schema=p_schema
 ) then raise exception 'PLATFORM_INVALID_BUSINESS_SCHEMA';end if;
 s:=format('%I.',p_schema);
 foreach action in array array['items','technicians'] loop
   fn:='admin_update_booking_participant_'||action||'_request';
   signature:=format('%I.%I(uuid,timestamptz,text,jsonb)',p_schema,fn);
   definition:=pg_get_functiondef(signature::regprocedure);
   if position('booking_roster_admin_replan(' in definition)>0 then continue;end if;
   if position('SET search_path TO '||quote_literal('') in definition)=0 then
     raise exception 'BOOKING_ROSTER_ADMIN_SEARCH_PATH_CHANGED';
   end if;
   definition:=platform_private.booking_roster_replace_once(definition,
     'declare'||E'\n'||'  b '||s||'bookings%rowtype;',
     'declare'||E'\n'||'  v_roster record;'||E'\n'||'  b '||s||'bookings%rowtype;');
   if action='items' then
     anchor:='select count(*) into participant_count';
     definition:=platform_private.booking_roster_replace_once(definition,anchor,
       format($patch$if b.roster_civil_date then
    select * into v_roster from platform_private.booking_roster_admin_replan(%L,b.id,'items',p_participants);
  end if;
  %s$patch$,p_tenant::text,anchor));
     definition:=platform_private.booking_roster_replace_once(definition,
      'if participant.technician_id is not null then','if not b.roster_civil_date and participant.technician_id is not null then');
     definition:=platform_private.booking_roster_replace_once(definition,
      'if not '||s||'booking_slot_fits(','if not b.roster_civil_date and not '||s||'booking_slot_fits(');
   else
     anchor:='v_primary_technician_id := '||s||'validate_group_booking_technicians(p_participants);';
     definition:=platform_private.booking_roster_replace_once(definition,anchor,
       format($patch$if b.roster_civil_date then
    select * into v_roster from platform_private.booking_roster_admin_replan(%2$L,b.id,'technicians',p_participants);
    select case when cfg.require_primary_technician then cfg.primary_technician_id
                when b.party_size=1 then nullif(v_roster.selections->0->>'technicianId','')::uuid
                else null end
      into v_primary_technician_id from %1$I.booking_settings cfg where cfg.id=1;
  else
    %3$s
  end if;$patch$,p_schema,p_tenant::text,anchor));
     definition:=platform_private.booking_roster_replace_once(definition,
      'if v_technician_id is not null then','if not b.roster_civil_date and v_technician_id is not null then');
   end if;
   -- Retain any earlier idempotent return, and only finalize the mutating path.
   anchor:=substring(definition from 'return b;[[:space:]]+exception[[:space:]]+when exclusion_violation');
   definition:=platform_private.booking_roster_replace_once(definition,anchor,
     format($patch$if b.roster_civil_date then
    perform platform_private.booking_roster_persist_assignments(%L,b.id,v_roster.selections,v_roster.technician_plan);
  end if;
  return b;
exception when exclusion_violation$patch$,p_tenant::text));
   execute definition;
   -- Existing service-role contracts already authorize the actor inside each
   -- routine. The empty search path uses only tenant-qualified relations.
   execute 'alter function '||signature||' security definer';
   execute 'revoke all on function '||signature||' from public,anon,authenticated';
   execute 'grant execute on function '||signature||' to service_role';
 end loop;
end
$installer$;
revoke all on function platform_private.install_booking_roster_admin_edit_bridge(uuid,text)
 from public,anon,authenticated,service_role;

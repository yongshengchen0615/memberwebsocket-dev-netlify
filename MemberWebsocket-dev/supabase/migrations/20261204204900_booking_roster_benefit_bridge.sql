-- Bridge the existing security-definer benefit transaction without changing
-- privileges or exposing a new RPC. Both member and authorized friend flows
-- already delegate here; their consent, ownership and benefits logic stays intact.
-- This installer is not activated or wired into provisioning in this migration.
create function platform_private.install_booking_roster_benefit_bridge(p_tenant uuid,p_schema text)
returns void language plpgsql security definer set search_path='' as $installer$
declare action text; fn text; signature text; definition text; s text; args text; anchor text;
begin
 if p_schema is distinct from ('business_'||replace(p_tenant::text,'-','')) or not exists(
   select 1 from platform_private.tenants t where t.id=p_tenant and t.runtime_schema=p_schema
 ) then raise exception 'PLATFORM_INVALID_BUSINESS_SCHEMA';end if;
 s:=format('%I.',p_schema);
 perform platform_private.install_booking_roster_atomic_writers(p_tenant,p_schema);
 foreach action in array array['create','update'] loop
   fn:=action||'_group_booking_with_benefits_request_v2';
   signature:=case when action='create'
     then 'text,uuid,date,time,jsonb,text,text,text,text,text,jsonb'
     else 'uuid,timestamptz,text,text,uuid,date,time,jsonb,text,text,text,text,text,jsonb' end;
   definition:=pg_get_functiondef(format('%I.%I(%s)',p_schema,fn,signature)::regprocedure);
   if position('SECURITY DEFINER' in definition)=0
   then raise exception 'BOOKING_ROSTER_BENEFIT_CONTRACT_CHANGED';end if;
   if position('_group_booking_roster_atomic(' in definition)>0 then continue;end if;
   args:='p_request_id,p_member_id,p_booking_date,p_start_time,null,p_participants,p_member_note,p_contact_source,p_contact_surname,p_contact_salutation,p_contact_phone';
   if action='update' then args:='p_booking_id,p_expected_updated_at,p_actor,'||args;end if;
   anchor:='select * into v_booking'||E'\n  from '||s||action||'_group_booking_request_v2(';
   definition:=platform_private.booking_roster_replace_once(definition,anchor,
      format($code$if (select cfg.technician_hours_enabled from %1$I.booking_settings cfg where cfg.id=1 for share) then
    v_booking:=%1$I.%2$I(%3$s);
  else
    %4$s$code$,p_schema,action||'_group_booking_roster_atomic',args,anchor));
   anchor:='perform '||s||'replace_booking_benefit_selections_request(';
   definition:=platform_private.booking_roster_replace_once(definition,anchor,'end if;'||E'\n  '||anchor);
   execute definition;
 end loop;
end
$installer$;
revoke all on function platform_private.install_booking_roster_benefit_bridge(uuid,text)
 from public,anon,authenticated,service_role;

-- A separate opt-in for general services. Preserve the existing female flag,
-- current reservations and all named, phone and frontdesk booking paths.
create function platform_private.assert_member_onsite_policy(
 p_schema text,p_participants jsonb,p_female_allowed boolean,p_general_allowed boolean
) returns void language plpgsql stable security invoker set search_path='' as $f$
declare bad boolean;
begin
 if p_schema is null or p_schema !~ '^business_[0-9a-f]{32}$' then
  raise exception 'PLATFORM_INVALID_BUSINESS_SCHEMA';
 end if;
 if not exists (select 1 from jsonb_array_elements(p_participants) p
          where nullif(p->>'technicianId','') is null) then return;end if;
 if p_female_allowed is not true and p_general_allowed is not true then
  raise exception 'BOOKING_ONSITE_UNAVAILABLE';
 end if;
 execute format($q$
  select exists(select 1 from (
   select p->>'gender' as gender,exists(
     select 1 from jsonb_array_elements(p->'items') i join %I.booking_services svc
       on svc.id::text=i->>'serviceId'
     where svc.female_requires_female_technician is true and svc.is_active
       and svc.id<>'00000000-0000-4000-8000-000000000010'::uuid) as restricted
   from jsonb_array_elements($1) p where nullif(p->>'technicianId','') is null
  ) choices where case
   when restricted and gender='female' then $2 is not true
   when restricted and gender is distinct from 'male' then true
   else $3 is not true
  end)
 $q$,p_schema) into bad using p_participants,p_female_allowed,p_general_allowed;
 if bad then raise exception 'BOOKING_ONSITE_UNAVAILABLE';end if;
end $f$;
revoke all on function platform_private.assert_member_onsite_policy(text,jsonb,boolean,boolean)
 from public,anon,authenticated,service_role;

do $install$
declare
 t record; definition text; action text; args text;
 old_call constant text := 'perform platform_private.assert_member_onsite_female_policy(';
 old_arg constant text := 'p_participants,v_settings.allow_member_onsite_female);';
 new_call constant text := 'perform platform_private.assert_member_onsite_policy(';
 new_arg constant text := 'p_participants,v_settings.allow_member_onsite_female,v_settings.allow_member_onsite_general);';
 installer_anchor constant text := 'perform platform_private.install_booking_roster_internal_base_writers(p_tenant,p_schema);';
begin
 definition:=pg_get_functiondef('platform_private.install_booking_roster_atomic_writers(uuid,text)'::regprocedure);
 definition:=platform_private.booking_roster_replace_once(definition,installer_anchor,
  'execute format(''alter table %I.booking_settings add column if not exists allow_member_onsite_general boolean not null default false'',p_schema);'
  ||E'\n '||installer_anchor);
 definition:=platform_private.booking_roster_replace_once(definition,old_call,new_call);
 definition:=platform_private.booking_roster_replace_once(definition,old_arg,new_arg);
 execute definition;

 for t in select id,runtime_schema from platform_private.tenants where runtime_schema is not null order by runtime_schema loop
  if t.runtime_schema is distinct from ('business_'||replace(t.id::text,'-','')) then
   raise exception 'PLATFORM_INVALID_BUSINESS_SCHEMA';end if;
  execute format('alter table %I.booking_settings add column if not exists allow_member_onsite_general boolean not null default false',t.runtime_schema);
  foreach action in array array['create','update'] loop
   args:=case when action='create'
      then 'text,uuid,date,time,uuid,jsonb,text,text,text,text,text'
      else 'uuid,timestamptz,text,text,uuid,date,time,uuid,jsonb,text,text,text,text,text' end;
   definition:=pg_get_functiondef(format('%I.%I(%s)',t.runtime_schema,action||'_group_booking_roster_atomic',args)::regprocedure);
   definition:=platform_private.booking_roster_replace_once(definition,old_call,new_call);
   execute platform_private.booking_roster_replace_once(definition,old_arg,new_arg);
  end loop;
 end loop;
end $install$;
notify pgrst,'reload schema';

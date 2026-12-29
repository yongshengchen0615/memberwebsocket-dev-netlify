-- Staged transaction adapters. No existing RPC is rewired and the feature
-- remains off until member, friend, admin and frontdesk entrypoints agree.
create function platform_private.install_booking_roster_atomic_writers(p_tenant uuid,p_schema text)
returns void language plpgsql security definer set search_path='' as $installer$
declare action text; name text; args text; definition text; s text; booking_args text;
begin
 if p_schema is distinct from ('business_'||replace(p_tenant::text,'-','')) or not exists(
   select 1 from platform_private.tenants t where t.id=p_tenant and t.runtime_schema=p_schema
 ) then raise exception 'PLATFORM_INVALID_BUSINESS_SCHEMA';end if;
 s:=format('%I.',p_schema);
 perform platform_private.install_booking_roster_internal_base_writers(p_tenant,p_schema);
 foreach action in array array['create','update'] loop
   name:=action||'_group_booking_roster_base';
   args:=case when action='create'
     then 'text,uuid,date,time,uuid,jsonb,text,text,text,text,text'
     else 'uuid,timestamptz,text,text,uuid,date,time,uuid,jsonb,text,text,text,text,text' end;
   definition:=pg_get_functiondef(format('%I.%I(%s)',p_schema,name,args)::regprocedure);
   definition:=split_part(definition,'AS $function$',1);
   if position(' LANGUAGE plpgsql' in definition)=0 then raise exception 'BOOKING_ROSTER_WRITE_CONTRACT_CHANGED';end if;
   definition:=replace(definition,s||name||'(',s||replace(name,'_base','_atomic')||'(');
   booking_args:='p_request_id,p_member_id,p_booking_date,p_start_time,v_primary,p_participants,p_member_note,p_contact_source,p_contact_surname,p_contact_salutation,p_contact_phone';
   if action='update' then booking_args:='p_booking_id,p_expected_updated_at,p_actor,'||booking_args; end if;
   execute definition||format($body$
   as $fn$
   declare
     v_booking %1$I.bookings%%rowtype;
     v_settings %1$I.booking_settings%%rowtype;
     v_primary uuid;
     v_plan uuid[];
     v_excluded uuid;
   begin
     if p_request_id is null or char_length(btrim(p_request_id))<12 or char_length(p_request_id)>100
        or p_request_id<>btrim(p_request_id) then raise exception 'INVALID_REQUEST_ID';end if;
     perform pg_advisory_xact_lock(hashtextextended('booking:roster:request:'||%2$L||':'||p_request_id,0));

     %3$s

     select * into strict v_settings from %1$I.booking_settings where id=1 for share;
     if not v_settings.technician_hours_enabled then raise exception 'BOOKING_ROSTER_DISABLED';end if;
     if p_booking_date is null or p_start_time is null or p_start_time>=time '24:00'
     then raise exception 'INVALID_BOOKING_SLOT';end if;
     if jsonb_typeof(p_participants) is distinct from 'array' then raise exception 'INVALID_BOOKING_PARTICIPANTS';end if;
     if jsonb_array_length(p_participants) not between 1 and least(v_settings.max_party_size,10)
     then raise exception 'INVALID_PARTY_SIZE';end if;

     -- Freeze the catalog values that determine the duration and eligibility
     -- before taking a capacity snapshot. No external request is made here.
     perform s.id from %1$I.booking_services s where s.id::text in (
       select i->>'serviceId' from jsonb_array_elements(p_participants) p
         cross join lateral jsonb_array_elements(p->'items') i
       union select '00000000-0000-4000-8000-000000000010'
     ) order by s.id for share;
     v_plan:=platform_private.booking_roster_lock_plan(%2$L,p_booking_date+p_start_time,p_participants,v_excluded);
     v_primary:=case when v_settings.require_primary_technician then v_settings.primary_technician_id
                     when cardinality(v_plan)=1 then nullif(p_participants->0->>'technicianId','')::uuid
                     else null end;
     v_booking:=%1$I.%4$I(%5$s);
     perform platform_private.booking_roster_persist_assignments(%2$L,v_booking.id,p_participants,v_plan);
     update %1$I.booking_participants p set
       gender=nullif(p_participants->(p.position-1)->>'gender',''),
       member_note=left(case
         when p_participants->(p.position-1) ? 'memberNote'
           then btrim(coalesce(p_participants->(p.position-1)->>'memberNote',''))
         when p.position=1 then btrim(coalesce(p_member_note,''))
         else '' end,500)
     where p.booking_id=v_booking.id;
     return v_booking;
   end
   $fn$;
   $body$,p_schema,p_tenant::text,
   case when action='create' then format($create$
     select * into v_booking from %1$I.bookings where request_id=p_request_id;
     if found then
       if v_booking.member_id is distinct from p_member_id then raise exception 'REQUEST_ID_CONFLICT';end if;
       return v_booking;
     end if;
   $create$,p_schema) else format($update$
     select * into v_booking from %1$I.bookings where id=p_booking_id and member_id=p_member_id for update;
     if not found then raise exception 'BOOKING_NOT_EDITABLE';end if;
     if v_booking.request_id=p_request_id then return v_booking;end if;
     if p_expected_updated_at is distinct from v_booking.updated_at then raise exception 'BOOKING_CONFLICT';end if;
     if v_booking.status not in ('pending','confirmed') or v_booking.start_at<=clock_timestamp() at time zone 'Asia/Taipei'
     then raise exception 'BOOKING_NOT_EDITABLE';end if;
     v_excluded:=v_booking.id;
   $update$,p_schema) end,name,booking_args);
   execute format('revoke all on function %I.%I(%s) from public,anon,authenticated,service_role',
     p_schema,replace(name,'_base','_atomic'),args);
 end loop;
end
$installer$;
revoke all on function platform_private.install_booking_roster_atomic_writers(uuid,text)
 from public,anon,authenticated,service_role;

-- Keep technician names in past bookings (the booking roster foreign keys
-- restrict deletion), while permanently removing the row from the roster.
create function platform_private.reject_removed_technician_update()
returns trigger language plpgsql set search_path='' as $fn$
begin
 if old.removed_at is not null then raise exception 'TECHNICIAN_NOT_FOUND';end if;
 if new.removed_at is not null and new.is_active then raise exception 'TECHNICIAN_MUST_BE_DISABLED';end if;
 return new;
end $fn$;

create function platform_private.install_technician_roster_removal(p_schema text)
returns void language plpgsql set search_path='' as $fn$
begin
 if p_schema<>'public' and p_schema !~ '^business_[0-9a-f]{32}$' then
   raise exception 'TECHNICIAN_UNAVAILABLE';
 end if;
 execute format('alter table %I.booking_technicians add column if not exists removed_at timestamptz',p_schema);
 execute format('drop index if exists %I.booking_technicians_name_unique_ci',p_schema);
 execute format('create unique index booking_technicians_name_unique_ci
   on %I.booking_technicians (lower(btrim(name))) where removed_at is null',p_schema);
 execute format('drop trigger if exists booking_technicians_retain_removed_history on %I.booking_technicians',p_schema);
 execute format('create trigger booking_technicians_retain_removed_history before update on %I.booking_technicians
   for each row execute function platform_private.reject_removed_technician_update()',p_schema);
end $fn$;

create function platform_private.provision_technician_roster_removal()
returns trigger language plpgsql security definer set search_path='' as $fn$
begin
 if new.runtime_schema is not null and
    (TG_OP='INSERT' or new.runtime_schema is distinct from old.runtime_schema) then
  perform platform_private.install_technician_roster_removal(new.runtime_schema);
 end if;
 return null;
end $fn$;

do $deploy$
declare s text; f text;
begin
 perform platform_private.install_technician_roster_removal('public');
 for s in select runtime_schema from platform_private.tenants where runtime_schema is not null loop
  perform platform_private.install_technician_roster_removal(s);
 end loop;
 -- Do not expose tombstones in either management roster projection.
 select pg_get_functiondef('public.platform_technician_admin(text,uuid,timestamptz,text,jsonb)'::regprocedure) into f;
 if strpos(f,'from %I.booking_technicians'',t.runtime_schema) into sources')=0
  then raise exception 'TECHNICIAN_PROJECTION_NOT_FOUND';end if;
 execute replace(f,'from %I.booking_technicians'',t.runtime_schema) into sources',
                    'from %I.booking_technicians where removed_at is null'',t.runtime_schema) into sources');
end $deploy$;

create trigger zz_technician_roster_removal after insert or update of runtime_schema
 on platform_private.tenants for each row execute function platform_private.provision_technician_roster_removal();

create function public.platform_technician_roster_lifecycle(
 p_actor text,p_tenant_id uuid,p_issued_at timestamptz,p_action text,
 p_technician_id uuid,p_expected_updated_at timestamptz,p_expected_application_id uuid,p_request_id uuid
) returns jsonb language plpgsql security invoker set search_path='' as $fn$
declare t platform_private.tenants; link uuid; previous timestamptz; removed timestamptz;
 active boolean; current_updated timestamptz; blocked boolean; primary_selected boolean; request_hash text; audit_action text;
 replay platform_private.requests; result jsonb;
begin
 if p_action is null or p_action not in ('roster.unlink','roster.remove') or p_technician_id is null
    or p_expected_updated_at is null or not isfinite(p_expected_updated_at) or p_request_id is null
    or (p_action='roster.unlink' and p_expected_application_id is null)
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
 if t.features->'booking' is distinct from 'true'::jsonb or t.runtime_schema is null
    or t.runtime_schema !~ '^business_[0-9a-f]{32}$' then raise exception 'TECHNICIAN_UNAVAILABLE';end if;

 request_hash:=encode(sha256(convert_to(jsonb_build_array(
   p_technician_id,p_expected_updated_at,p_expected_application_id)::text,'UTF8')),'hex');
 perform pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));
 select * into replay from platform_private.requests where request_id=p_request_id;
 if found then
   if replay.actor<>p_actor or replay.operation<>'technician:'||p_action||':'||t.id::text
      or replay.payload_hash<>request_hash then raise exception 'PLATFORM_CONFLICT';end if;
   return replay.result-'tenantId';
 end if;
 -- Match technician portal lock ordering: application before roster.
 select id into link from platform_private.technician_applications
  where tenant_id=t.id and technician_id=p_technician_id for update;
 if p_action='roster.unlink' and link is distinct from p_expected_application_id then
   raise exception 'PLATFORM_CONFLICT';
 end if;

 execute format('select updated_at,is_active,removed_at from %I.booking_technicians where id=$1 for update',t.runtime_schema)
  into previous,active,removed using p_technician_id;
 if previous is null or removed is not null then raise exception 'TECHNICIAN_NOT_FOUND';end if;
 if previous is distinct from p_expected_updated_at then raise exception 'PLATFORM_CONFLICT';end if;
 if p_action='roster.remove' then
  if active then raise exception 'TECHNICIAN_MUST_BE_DISABLED';end if;
  execute format('select exists(select 1 from %I.booking_settings where primary_technician_id=$1)',t.runtime_schema)
   into primary_selected using p_technician_id;
  if primary_selected then raise exception 'BOOKING_PRIMARY_TECHNICIAN_DISABLED';end if;
 end if;
 perform pg_advisory_xact_lock(hashtextextended('technician:availability:'||t.id::text||':'||p_technician_id::text,0));
 execute format('select exists(select 1 from %1$I.bookings where technician_id=$1
   and status in (''pending'',''confirmed'') and party_size=1 and end_at>$2
   union all select 1 from %1$I.booking_participant_reservations r join %1$I.bookings b on b.id=r.booking_id
   where r.technician_id=$1 and r.is_active and r.end_at>$2 and b.status in (''pending'',''confirmed''))',t.runtime_schema)
  into blocked using p_technician_id,clock_timestamp() at time zone 'Asia/Taipei';
 if blocked then raise exception 'TECHNICIAN_PAIRING_BOOKING_CONFLICT';end if;

 if link is not null then
  update platform_private.technician_applications set technician_id=null,version=version+1 where id=link;
 end if;
 -- Remove current settings, never inherit them when the same person is
 -- assigned again. Keep unrelated historical archives and booking rows.
 delete from platform_private.technician_schedules where tenant_id=t.id and technician_id=p_technician_id and archived_at is null;
 delete from platform_private.technician_vacations where tenant_id=t.id and technician_id=p_technician_id and archived_at is null;
 if p_action='roster.remove' then
  execute format('update %I.booking_technicians set removed_at=clock_timestamp(),updated_at=clock_timestamp() where id=$1',t.runtime_schema)
   using p_technician_id;
  audit_action:='TECHNICIAN_ROSTER_REMOVED';
 else
  execute format('update %I.booking_technicians set updated_at=clock_timestamp() where id=$1 returning updated_at',t.runtime_schema)
   into current_updated using p_technician_id;
  audit_action:='TECHNICIAN_ROSTER_UNLINKED';
 end if;
 result:=jsonb_build_object('technicianId',p_technician_id,'removed',p_action='roster.remove','unlinked',link is not null,'updatedAt',current_updated);
 insert into platform_private.audit_events(actor,tenant_id,action,detail)
  values(p_actor,t.id,audit_action,jsonb_build_object('technicianId',p_technician_id,'previousApplicationId',link));
 insert into platform_private.requests(request_id,actor,operation,payload_hash,result)
  values(p_request_id,p_actor,'technician:'||p_action||':'||t.id::text,request_hash,result||jsonb_build_object('tenantId',t.id));
 return result;
end $fn$;
revoke all on function platform_private.reject_removed_technician_update(),
 platform_private.install_technician_roster_removal(text),platform_private.provision_technician_roster_removal()
 from public,anon,authenticated;
revoke all on function public.platform_technician_roster_lifecycle(text,uuid,timestamptz,text,uuid,timestamptz,uuid,uuid)
 from public,anon,authenticated;
grant execute on function public.platform_technician_roster_lifecycle(text,uuid,timestamptz,text,uuid,timestamptz,uuid,uuid) to service_role;
notify pgrst,'reload schema';

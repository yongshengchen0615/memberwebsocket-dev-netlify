-- Admin registration does not create a member, claim any benefits, or queue
-- member LINE. Use the same locked roster and exact positional reservations.
create function platform_private.admin_register_roster_booking(
 p_tenant_id uuid,p_request_id text,p_actor text,p_booking_date date,p_start_time time,
 p_contact_surname text,p_contact_salutation text,p_contact_phone text,p_participants jsonb,p_admin_note text
) returns jsonb language plpgsql security definer set search_path='' as $register$
declare
 s text; actor_active boolean; cfg record; booking record; prior platform_private.requests;
 store_id constant uuid:='00000000-0000-4000-8000-000000000010';
 uuid_pattern constant text:='^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
 surname text:=btrim(coalesce(p_contact_surname,''));
 salutation text:=lower(btrim(coalesce(p_contact_salutation,'')));
 phone text:=nullif(regexp_replace(btrim(coalesce(p_contact_phone,'')),'[()[:space:]-]','','g'),'');
 note text:=coalesce(p_admin_note,''); start_at timestamp; rid uuid; fingerprint text;
 party integer; person jsonb; selections jsonb:='[]'; items jsonb; selection uuid; person_gender text;
 service_ids uuid[]:='{}'; participant_id uuid; plan uuid[]; header_staff uuid; named_staff uuid;
 store_minutes integer; total_minutes integer:=0; person_minutes integer; item_count integer;
 has_regular boolean; holiday boolean; pos integer:=0; result jsonb;
begin
 select t.runtime_schema into s from platform_private.tenants t
 where t.id=p_tenant_id and t.status='active' and t.features->>'booking'='true'
  and (t.expires_at is null or t.expires_at>statement_timestamp()) for share;
 if s is null or s is distinct from ('business_'||replace(p_tenant_id::text,'-',''))
 then raise exception 'ADMIN_REQUIRED';end if;
 execute format('select true from %I.admins where line_user_id=$1 and role=''admin'' and status=''active'' for share',s)
  into actor_active using p_actor;
 if actor_active is not true then raise exception 'ADMIN_REQUIRED';end if;

 if left(coalesce(p_request_id,''),6)<>'PHONE-' or substr(p_request_id,7) !~ uuid_pattern
 then raise exception 'INVALID_REQUEST_ID';end if;
 if length(surname)>40 or salutation not in ('mr','ms') or (phone is not null and phone !~ '^\+?[0-9]{8,15}$')
 then raise exception 'INVALID_BOOKING_CONTACT';end if;
 if length(note)>500 then raise exception 'INVALID_BOOKING_NOTE';end if;
 if p_booking_date is null or not isfinite(p_booking_date) or p_start_time is null or p_start_time>=time '24:00'
  or extract(second from p_start_time)<>0
 then raise exception 'INVALID_BOOKING_SLOT';end if;
 if jsonb_typeof(p_participants) is distinct from 'array' then raise exception 'INVALID_BOOKING_PARTICIPANTS';end if;
 party:=jsonb_array_length(p_participants);
 if party not between 1 and 10 then raise exception 'INVALID_PARTY_SIZE';end if;

 -- Canonicalize only the fields used for the write: no client-supplied
 -- duration, catalog snapshot, hidden member or actual technician assignment.
 for person in select value from jsonb_array_elements(p_participants) loop
  pos:=pos+1;
  if jsonb_typeof(person) is distinct from 'object' or jsonb_typeof(person->'items') is distinct from 'array'
   or jsonb_array_length(person->'items') not between 1 and 20
  then raise exception 'INVALID_BOOKING_ITEMS';end if;
  if coalesce(person->>'gender','') not in ('male','female') then raise exception 'BOOKING_PARTICIPANT_GENDER_REQUIRED';end if;
  person_gender:=person->>'gender';
  if pos=1 and person_gender<>(case salutation when 'mr' then 'male' else 'female' end)
  then raise exception 'BOOKING_PROFILE_GENDER_MISMATCH';end if;
  if not (person ? 'technicianId') or coalesce(lower(person->>'technicianId'),'')='' and person->'technicianId'<>'null'::jsonb
  then raise exception 'BOOKING_TECHNICIAN_REQUIRED';end if;
  if person->>'technicianId' is not null and lower(person->>'technicianId') !~ uuid_pattern
  then raise exception 'BOOKING_TECHNICIAN_REQUIRED';end if;
  selection:=nullif(person->>'technicianId','')::uuid;
  if exists(select 1 from jsonb_array_elements(person->'items') i
     where coalesce(lower(i->>'serviceId'),'') !~ uuid_pattern or coalesce(i->>'quantity','1')<>'1')
  then raise exception 'INVALID_BOOKING_ITEMS';end if;
  select jsonb_agg(jsonb_build_object('serviceId',k.id,'quantity',1) order by k.id),
         service_ids||array_agg(k.id)
   into items,service_ids
   from (select (i->>'serviceId')::uuid id from jsonb_array_elements(person->'items') i) k;
  if exists(select 1 from jsonb_array_elements(items) i where (i->>'serviceId')::uuid=store_id)
   or (select count(distinct i->>'serviceId') from jsonb_array_elements(items) i)<>jsonb_array_length(items)
  then raise exception 'INVALID_BOOKING_ITEMS';end if;
  selections:=selections||jsonb_build_array(jsonb_build_object('technicianId',selection,'gender',person_gender,'items',items));
 end loop;

 rid:=substr(p_request_id,7)::uuid;
 fingerprint:=encode(sha256(convert_to(jsonb_build_array(p_tenant_id,p_actor,p_booking_date,p_start_time,
   surname,salutation,phone,selections,note)::text,'UTF8')),'hex');
 -- Platform request log and the older phone writer each have an existing
 -- lock key. Keep both so a retry or old client can never create twice.
 perform pg_advisory_xact_lock(hashtextextended(rid::text,0));
 perform pg_advisory_xact_lock(hashtextextended(p_request_id,0));
 select * into prior from platform_private.requests where request_id=rid;
 execute format('select id,status,member_id,roster_civil_date from %I.bookings where request_id=$1',s)
  into booking using p_request_id;
 if prior.request_id is not null or booking.id is not null then
  if prior.operation is distinct from 'admin.booking.phone.roster'
   or prior.actor is distinct from p_actor or prior.payload_hash is distinct from fingerprint or
   booking.member_id is not null or booking.roster_civil_date is not true or prior.result->>'id' is distinct from booking.id::text
  then raise exception 'REQUEST_ID_CONFLICT';end if;
  return jsonb_build_object('id',booking.id,'status',booking.status);
 end if;

 execute format('select * from %I.booking_settings where id=1 for share',s) into cfg;
 if cfg.technician_hours_enabled is not true then raise exception 'BOOKING_ROSTER_DISABLED';end if;
 if party>least(cfg.max_party_size,10) then raise exception 'INVALID_PARTY_SIZE';end if;
 if cfg.require_primary_technician and not exists(
  select 1 from jsonb_array_elements(selections) k where k->>'technicianId'=cfg.primary_technician_id::text
 ) then raise exception 'BOOKING_PRIMARY_TECHNICIAN_REQUIRED';end if;
 start_at:=p_booking_date+p_start_time;
 if start_at<=clock_timestamp() at time zone 'Asia/Taipei' then raise exception 'BOOKING_TIME_PASSED';end if;
 execute format('select exists(select 1 from %I.calendar_items where item_type=''holiday'' and status=''active''
   and starts_on<=$1 and coalesce(ends_on,starts_on)>=$1)',s) into holiday using p_booking_date;
 if holiday then raise exception 'BOOKING_HOLIDAY';end if;

 -- Stable lock order: settings, ordered catalog, actual civil dates, and
 -- technician rows/advisory locks as used by concurrent member booking.
 execute format('select id from %I.booking_services where id=any($1) order by id for share',s)
  using array_append(service_ids,store_id);
 execute format('select duration_minutes from %I.booking_services where id=$1 and is_active and deleted_at is null',s)
  into store_minutes using store_id;
 if store_minutes is null then raise exception 'BOOKING_SERVICE_NOT_FOUND';end if;
 for person in select value from jsonb_array_elements(selections) loop
  execute format($q$
   select count(*)::int,sum(k.duration_minutes)::int,bool_or(not k.requires_companion_service)
   from jsonb_array_elements($1) i join %I.booking_services k on k.id=(i->>'serviceId')::uuid
   where k.is_active and k.deleted_at is null
  $q$,s) into item_count,person_minutes,has_regular using person->'items';
  if item_count is distinct from jsonb_array_length(person->'items') then raise exception 'BOOKING_SERVICE_NOT_FOUND';end if;
  if has_regular is not true then raise exception 'BOOKING_ADD_ON_REQUIRES_COMPANION';end if;
  total_minutes:=greatest(total_minutes,person_minutes);
 end loop;
 total_minutes:=total_minutes+store_minutes;
 if total_minutes not between 1 and 1439 then raise exception 'INVALID_BOOKING_DURATION';end if;
 perform platform_private.assert_member_onsite_policy(s,selections,cfg.allow_member_onsite_female,cfg.allow_member_onsite_general);
 plan:=platform_private.booking_roster_lock_plan(p_tenant_id,start_at,selections,null,false,store_minutes);
 -- Member-facing suspension is also authoritative for an admin choosing
 -- named staff, without treating an unlinked active technician as suspended.
 if exists(select 1 from unnest(plan) k where k is not null)
    and current_setting('transaction_isolation')<>'read committed'
 then raise exception 'BOOKING_TECHNICIAN_UNAVAILABLE' using errcode='40001';end if;
 for named_staff in select distinct k from unnest(plan) k where k is not null order by k loop
  perform platform_private.member_booking_suspension_lock(p_tenant_id,named_staff);
 end loop;
 if exists(select 1 from unnest(plan) k where k is not null
  and platform_private.member_booking_technician_suspended(p_tenant_id,k))
 then raise exception 'BOOKING_TECHNICIAN_UNAVAILABLE';end if;
 header_staff:=case when cfg.require_primary_technician then cfg.primary_technician_id when party=1 then plan[1] end;

 execute format($q$
  insert into %I.bookings (request_id,service_id,booking_date,start_time,end_time,total_duration_minutes,
   status,member_note,admin_note,contact_source,contact_surname,contact_salutation,contact_phone,
   technician_id,confirmed_by,confirmed_at,party_size,roster_civil_date)
  values($1,$2,$3,$4,($4::time+make_interval(mins=>$5))::time,$5,
   'confirmed','',$6,'custom',$7,$8,$9,$10,$11,clock_timestamp(),$12,true)
  returning id,status
 $q$,s) into booking using p_request_id,(selections#>>'{0,items,0,serviceId}')::uuid,p_booking_date,p_start_time,total_minutes,
   note,surname,salutation,phone,header_staff,p_actor,party;
 pos:=0;
 for person in select value from jsonb_array_elements(selections) loop
  pos:=pos+1;
  execute format('insert into %I.booking_participants(booking_id,position,gender,technician_id)
    values($1,$2,$3,$4) returning id',s)
   into participant_id using booking.id,pos,person->>'gender',plan[pos];
  execute format($q$
   insert into %I.booking_participant_items(participant_id,service_id,service_title,unit_duration_minutes,unit_price_amount,quantity)
   select $1,k.id,k.title,k.duration_minutes,k.price_amount,1 from jsonb_array_elements($2) i
   join %I.booking_services k on k.id=(i->>'serviceId')::uuid order by k.id
  $q$,s,s) using participant_id,person->'items';
 end loop;
 execute format($q$
  insert into %I.booking_items(booking_id,service_id,service_title,unit_duration_minutes,unit_price_amount,quantity,
   service_type,counts_toward_membership)
  select $1,k.id,k.title,k.duration_minutes,k.price_amount,x.quantity,k.service_type,k.counts_toward_membership
  from (select id,count(*)::int quantity from unnest($2::uuid[]) id group by id) x
  join %I.booking_services k on k.id=x.id order by k.id
 $q$,s,s) using booking.id,array_append(service_ids,store_id);
 perform platform_private.booking_roster_persist_assignments(p_tenant_id,booking.id,selections,plan);
 execute format($q$
  insert into %I.booking_audit_events(actor_line_user_id,actor_role,action,target_type,target_id,result,metadata)
  values($1,'admin','BOOKING_PHONE_CREATED','booking',$2,'success',jsonb_build_object('source','phone','partySize',$3::integer))
 $q$,s) using p_actor,booking.id::text,party;
 result:=jsonb_build_object('id',booking.id,'status',booking.status);
 insert into platform_private.requests(request_id,actor,operation,payload_hash,result)
  values(rid,p_actor,'admin.booking.phone.roster',fingerprint,result);
 return result;
exception when exclusion_violation then raise exception 'BOOKING_SLOT_TAKEN';
end
$register$;
revoke all on function platform_private.admin_register_roster_booking(uuid,text,text,date,time,text,text,text,jsonb,text)
 from public,anon,authenticated,service_role;

-- Go through the tenant PostgREST profile, not the public control client.
-- Its existing pre-request guard locks and verifies the actual owner or
-- operator grant revision and revocation cutoff before this writer runs.
create function platform_private.install_admin_roster_registration(p_tenant_id uuid,p_schema text)
returns void language plpgsql security definer set search_path='' as $installer$
declare old_writer text;
 legacy_insert constant text:='  -- The booking trigger rejects all active overlaps before this insert.';
begin
 if p_schema is distinct from ('business_'||replace(p_tenant_id::text,'-','')) or not exists(
  select 1 from platform_private.tenants where id=p_tenant_id and runtime_schema=p_schema
 ) then raise exception 'PLATFORM_INVALID_BUSINESS_SCHEMA';end if;
 execute format($ddl$
  create or replace function %I.admin_create_roster_phone_booking(
   p_request_id text,p_actor text,p_booking_date date,p_start_time time,p_contact_surname text,
   p_contact_salutation text,p_contact_phone text,p_participants jsonb,p_admin_note text
  ) returns jsonb language sql security definer set search_path='' as $fn$
   select platform_private.admin_register_roster_booking(%L::uuid,p_request_id,p_actor,p_booking_date,p_start_time,
    p_contact_surname,p_contact_salutation,p_contact_phone,p_participants,p_admin_note)
  $fn$
 $ddl$,p_schema,p_tenant_id);
 execute format('revoke all on function %I.admin_create_roster_phone_booking(text,text,date,time,text,text,text,jsonb,text) from public,anon,authenticated',p_schema);
 execute format('grant execute on function %I.admin_create_roster_phone_booking(text,text,date,time,text,text,text,jsonb,text) to service_role',p_schema);
 -- Close the previous client's no-roster create path under its own locked
 -- settings. Existing replays return before this check.
 select pg_get_functiondef(format('%I.admin_create_phone_booking_request(text,text,date,time,text,text,text,jsonb,text)',p_schema)::regprocedure)
  into strict old_writer;
 if position('BOOKING_ROSTER_REQUIRED' in old_writer)=0 then
  if length(old_writer)-length(replace(old_writer,legacy_insert,''))<>length(legacy_insert)
  then raise exception 'ADMIN_PHONE_ROSTER_WRITE_CONTRACT: %',p_schema;end if;
  execute replace(old_writer,legacy_insert,
   '  if v_settings.technician_hours_enabled then raise exception ''BOOKING_ROSTER_REQUIRED''; end if;'
    ||chr(10)||legacy_insert);
 end if;
end
$installer$;
revoke all on function platform_private.install_admin_roster_registration(uuid,text)
 from public,anon,authenticated,service_role;

do $existing$
declare t record;
begin
 for t in select id,runtime_schema from platform_private.tenants where runtime_schema is not null order by runtime_schema loop
  perform platform_private.install_admin_roster_registration(t.id,t.runtime_schema);
 end loop;
end $existing$;
alter function public.platform_provision_business(uuid) rename to platform_provision_before_admin_roster_registration;
revoke all on function public.platform_provision_before_admin_roster_registration(uuid)
 from public,anon,authenticated,service_role;
create function public.platform_provision_business(p_tenant_id uuid)
returns void language plpgsql security definer set search_path='' as $provision$
declare s text;
begin
 perform public.platform_provision_before_admin_roster_registration(p_tenant_id);
 select runtime_schema into strict s from platform_private.tenants where id=p_tenant_id;
 perform platform_private.install_admin_roster_registration(p_tenant_id,s);
end $provision$;
revoke all on function public.platform_provision_business(uuid) from public,anon,authenticated;
grant execute on function public.platform_provision_business(uuid) to service_role;
notify pgrst,'reload schema';

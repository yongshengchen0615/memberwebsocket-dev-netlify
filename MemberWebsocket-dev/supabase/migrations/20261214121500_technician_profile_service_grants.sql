-- Keep the existing full roster editor and its authorization unchanged.
create function public.platform_admin_patch_technician(
 p_actor text,p_tenant_id uuid,p_issued_at timestamptz,p_kind text,p_body jsonb
) returns jsonb language plpgsql security definer set search_path='' as $fn$
declare
 t platform_private.tenants; tech uuid; request_id_value uuid; expected timestamptz; previous timestamptz;
 allowed boolean; active boolean; saved_gender text; services uuid[]; valid_count integer; result jsonb;
 fingerprint text; operation text; replay platform_private.requests;
 uuid_pattern constant text := '^[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}$';
 store_service constant uuid := '00000000-0000-4000-8000-000000000010';
begin
 if p_kind is null or p_kind not in ('profile','services') or jsonb_typeof(p_body) is distinct from 'object'
  or coalesce(p_body->>'technicianId','') !~ uuid_pattern
  or coalesce(p_body->>'requestId','') !~ uuid_pattern
  or nullif(p_body->>'expectedUpdatedAt','') is null
  or (p_kind='profile' and p_body-array['technicianId','requestId','expectedUpdatedAt','name','gender','sortOrder']<>'{}'::jsonb)
  or (p_kind='services' and p_body-array['technicianId','requestId','expectedUpdatedAt','serviceIds']<>'{}'::jsonb)
 then raise exception 'PLATFORM_INVALID_INPUT';end if;
 select * into t from platform_private.tenants where id=p_tenant_id for update;
 if not found or t.status is distinct from 'active' or (t.expires_at is not null and t.expires_at<=clock_timestamp())
  or t.features->'booking' is distinct from 'true'::jsonb or t.features->'technician'='false'::jsonb or t.runtime_schema is distinct from ('business_'||replace(t.id::text,'-',''))
 then raise exception 'TECHNICIAN_UNAVAILABLE';end if;
 if t.owner_line_user_id=p_actor then
  t:=platform_private.require_merchant_access(p_actor,p_tenant_id,p_issued_at);
 elsif public.platform_operator_authorization(p_actor,p_tenant_id,p_issued_at)->'booking' is distinct from 'true'::jsonb
 then raise exception 'BUSINESS_FORBIDDEN';end if;
 perform platform_private.require_operator_action(p_actor,p_tenant_id,p_issued_at,'booking.technician-'||p_kind);
 execute format('select true from %I.admins where line_user_id=$1 and status=''active'' and role=''admin'' for share',t.runtime_schema)
  into allowed using p_actor;
 if allowed is distinct from true then raise exception 'BUSINESS_FORBIDDEN';end if;
 tech:=(p_body->>'technicianId')::uuid;
 request_id_value:=(p_body->>'requestId')::uuid;
 begin expected:=(p_body->>'expectedUpdatedAt')::timestamptz;
 exception when datetime_field_overflow or invalid_datetime_format then raise exception 'PLATFORM_INVALID_INPUT';end;
 operation:='technician:patch.'||p_kind||':'||t.id::text;
 fingerprint:=encode(sha256(convert_to((p_body-'requestId')::text,'UTF8')),'hex');
 perform pg_advisory_xact_lock(hashtextextended(request_id_value::text,0));
 select * into replay from platform_private.requests where request_id=request_id_value;
 if found then
  if replay.actor is distinct from p_actor or replay.operation is distinct from operation
   or replay.payload_hash is distinct from fingerprint then raise exception 'PLATFORM_CONFLICT';end if;
  return replay.result;
 end if;
 execute format('select updated_at,is_active,gender from %I.booking_technicians where id=$1 and removed_at is null for update',t.runtime_schema)
  into previous,active,saved_gender using tech;
 if previous is null then raise exception 'TECHNICIAN_NOT_FOUND';end if;
 if expected is distinct from previous then raise exception 'PLATFORM_CONFLICT';end if;
 if p_kind='profile' then
  if jsonb_typeof(p_body->'name') is distinct from 'string'
   or char_length(btrim(p_body->>'name')) not between 1 and 80 or (p_body->>'name') ~ '[[:cntrl:]]'
   or jsonb_typeof(p_body->'sortOrder') is distinct from 'number' or coalesce(p_body->>'sortOrder','') !~ '^[0-9]{1,4}$'
  then raise exception 'PLATFORM_INVALID_INPUT';end if;
  if coalesce(p_body->>'gender','') not in ('male','female') then raise exception 'INVALID_TECHNICIAN_GENDER';end if;
  begin
   execute format('update %I.booking_technicians set name=$1,gender=$2,sort_order=$3,updated_at=clock_timestamp() where id=$4',t.runtime_schema)
    using btrim(p_body->>'name'),p_body->>'gender',(p_body->>'sortOrder')::integer,tech;
  exception when unique_violation then raise exception 'DUPLICATE_TECHNICIAN';end;
 else
  -- Legacy records may remain unspecified. Only the authorized profile editor can complete them.
  if coalesce(saved_gender,'') not in ('male','female') then raise exception 'TECHNICIAN_GENDER_REQUIRED_FOR_SERVICES';end if;
  if jsonb_typeof(p_body->'serviceIds') is distinct from 'array' then raise exception 'PLATFORM_INVALID_INPUT';end if;
  if jsonb_array_length(p_body->'serviceIds')>200 or exists(
   select 1 from jsonb_array_elements_text(p_body->'serviceIds') v(x) where x is null or x !~ uuid_pattern)
  then raise exception 'PLATFORM_INVALID_INPUT';end if;
  select coalesce(array_agg(distinct x::uuid order by x::uuid),'{}'::uuid[]) into services
    from jsonb_array_elements_text(p_body->'serviceIds') v(x);
  if cardinality(services)<>jsonb_array_length(p_body->'serviceIds') or store_service=any(services)
  then raise exception 'PLATFORM_INVALID_INPUT';end if;
  if active and cardinality(services)=0 then raise exception 'TECHNICIAN_SERVICE_REQUIRED';end if;
  execute format('select count(*)::int from (select id from %I.booking_services
   where id=any($1) and is_active and deleted_at is null for share) s',t.runtime_schema) into valid_count using services;
  if valid_count<>cardinality(services) then raise exception 'INVALID_TECHNICIAN_SERVICES';end if;
  execute format('update %I.booking_technicians set allowed_service_ids=$1,updated_at=clock_timestamp() where id=$2',t.runtime_schema)
   using services,tech;
 end if;
 execute format('select jsonb_build_object(''technicianId'',id,''name'',name,''sortOrder'',sort_order,
  ''gender'',gender,''allowedServiceIds'',allowed_service_ids,''isActive'',is_active,''updatedAt'',updated_at)
  from %I.booking_technicians where id=$1',t.runtime_schema) into result using tech;
 result:=jsonb_build_object('technician',result);
 insert into platform_private.audit_events(actor,tenant_id,action,detail)
  values(p_actor,t.id,'TECHNICIAN_DETAILS_PATCHED',jsonb_build_object('technicianId',tech,'scope',p_kind));
 insert into platform_private.requests(request_id,actor,operation,payload_hash,result)
  values(request_id_value,p_actor,operation,fingerprint,result);
 return result;
end $fn$;

revoke all on function public.platform_admin_patch_technician(text,uuid,timestamptz,text,jsonb) from public,anon,authenticated;
grant execute on function public.platform_admin_patch_technician(text,uuid,timestamptz,text,jsonb) to service_role;

do $grants$
declare sig regprocedure; d text; grant_field text; gate text;
 anchor constant text := '''booking.messages'',''booking.risk'',''booking.customer'',''booking.technician-review''';
begin
 foreach sig in array array[
  'public.platform_root_review_merchant_operator(text,uuid,text,integer,text,jsonb)'::regprocedure,
  'public.platform_root_save_merchant_owner_permissions(text,uuid,text,integer,jsonb,jsonb)'::regprocedure
 ] loop
  d:=pg_get_functiondef(sig);
  if length(d)-length(replace(d,anchor,'')) is distinct from length(anchor)
   then raise exception 'TECHNICIAN_DETAIL_GRANT_CATALOG_DRIFT';end if;
  d:=replace(d,anchor,anchor||',''booking.technician-profile'',''booking.technician-services''');
  grant_field:=case when sig='public.platform_root_review_merchant_operator(text,uuid,text,integer,text,jsonb)'::regprocedure
    then 'new_actions' else 'actions' end;
  gate:=format('%s ? %L and t.features->%L=%L::jsonb',grant_field,'booking.technician-review','technician','false');
  if length(d)-length(replace(d,gate,'')) is distinct from length(gate)
   then raise exception 'TECHNICIAN_DETAIL_GRANT_VALIDATION_DRIFT';end if;
  d:=replace(d,gate,format('%s ?| array[%L,%L,%L] and t.features->%L=%L::jsonb',
   grant_field,'booking.technician-review','booking.technician-profile','booking.technician-services','technician','false'));
  execute d;
 end loop;
end $grants$;

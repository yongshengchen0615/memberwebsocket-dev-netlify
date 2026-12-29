-- Reuse the deployed locked roster transaction for schedule and LINE changes.
-- Profile/service-only mutations keep their independent authorized endpoints.
-- Since 20261210142116 the public RPC delegates to this private implementation.
DO $patch$
DECLARE
 src text;
 declarations constant text:='roster_old_updated timestamptz; expected_updated timestamptz;';
 validate_start constant text:='  roster_name:=btrim(coalesce(p_body->>''name'',''''));';
 validate_end constant text:='  if valid_count<>cardinality(services) then raise exception ''INVALID_TECHNICIAN_SERVICES'';end if;';
 old_select constant text:=$s$   execute format('select updated_at from %I.booking_technicians where id=$1 for update',t.runtime_schema)
    into roster_old_updated using tech_id;$s$;
 version_check constant text:='   if expected_updated is distinct from roster_old_updated then raise exception ''PLATFORM_CONFLICT'';end if;';
 save_start constant text:=$s$   if p_action='roster.update' then
    execute format('update %I.booking_technicians set name=$1,is_active=$2,sort_order=$3,gender=$4,$s$;
 anchor text;
BEGIN
 src:=pg_get_functiondef('platform_private.operator_technician_admin_impl(text,uuid,timestamptz,text,jsonb,uuid)'::regprocedure);
 FOREACH anchor IN ARRAY ARRAY[declarations,validate_start,validate_end,old_select,version_check,save_start] LOOP
  IF length(src)-length(replace(src,anchor,''))<>length(anchor)
   THEN RAISE EXCEPTION 'TECHNICIAN_ROSTER_PROFILE_BOUNDARY_DRIFT'; END IF;
 END LOOP;
 src:=replace(src,declarations,declarations||$s$
 roster_only boolean; prior_name text; prior_sort integer; prior_gender text; prior_active boolean; prior_services uuid[];$s$);
 src:=replace(src,validate_start,$s$  roster_only:=coalesce(p_body->'rosterOnly'='true'::jsonb,false);
  IF p_body ? 'rosterOnly' AND (NOT roster_only OR p_action<>'roster.update' OR
     p_body-ARRAY['requestId','technicianId','expectedUpdatedAt','applicantId','availability','requireSetup','rosterOnly']<>'{}'::jsonb OR
     NOT (p_body ?| ARRAY['applicantId','availability']))
   THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
  IF NOT roster_only THEN
$s$||validate_start);
 src:=replace(src,validate_end,validate_end||E'\n  END IF;');
 src:=replace(src,old_select,$s$   execute format('select updated_at,name,sort_order,gender,is_active,allowed_service_ids
      from %I.booking_technicians where id=$1 and removed_at is null for update',t.runtime_schema)
    into roster_old_updated,prior_name,prior_sort,prior_gender,prior_active,prior_services using tech_id;$s$);
 src:=replace(src,version_check,version_check||$s$
   IF roster_only THEN
    roster_name:=prior_name;
    roster_sort:=prior_sort;
    roster_gender:=prior_gender;
    roster_active:=prior_active;
    services:=prior_services;
   ELSE
    IF ROW(roster_name,roster_sort,roster_gender) IS DISTINCT FROM ROW(prior_name,prior_sort,prior_gender) THEN
     PERFORM platform_private.require_operator_action(p_actor,p_tenant_id,p_issued_at,'booking.technician-profile');
    END IF;
    IF prior_services IS NULL OR NOT (prior_services @> services AND prior_services <@ services) THEN
     PERFORM platform_private.require_operator_action(p_actor,p_tenant_id,p_issued_at,'booking.technician-services');
    ELSE
     services:=prior_services;
    END IF;
   END IF;$s$);
 EXECUTE replace(src,save_start,$s$   if roster_only then
    execute format('update %I.booking_technicians set updated_at=clock_timestamp() where id=$1
     returning id,jsonb_build_object(''technicianId'',id,''name'',name,''sortOrder'',sort_order,
      ''gender'',gender,''allowedServiceIds'',allowed_service_ids,''isActive'',is_active,''updatedAt'',updated_at)',t.runtime_schema)
     into created_id,roster_result using tech_id;
   elsif p_action='roster.update' then
    execute format('update %I.booking_technicians set name=$1,is_active=$2,sort_order=$3,gender=$4,$s$);
END $patch$;

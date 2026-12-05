-- One transaction for merchant approval and enrollment in its booking roster.
-- Keep old RPCs for older clients and historical links; reuse their exact
-- authorization, route proof, catalog validation, locks and audit rules.
create function public.platform_technician_review_provisioning(
 p_actor text,p_tenant_id uuid,p_issued_at timestamptz,p_action text,p_body jsonb
) returns jsonb language plpgsql security invoker set search_path='' as $fn$
declare
 current_admin jsonb; current_application jsonb; reviewed jsonb; created jsonb; projection jsonb;
 schema_name text; services jsonb; app_id uuid; v_request_id uuid; fingerprint text;
 replay platform_private.requests;
begin
 if p_action is null or p_action not in ('get','approve')
   or jsonb_typeof(p_body) is distinct from 'object' then raise exception 'PLATFORM_INVALID_INPUT';end if;
 -- Establish scope and take the existing tenant/route locks before replay
 -- or any new operation. Disabled or revoked access is not replayable.
 current_admin:=public.platform_technician_admin(p_actor,p_tenant_id,p_issued_at,'get','{}'::jsonb);
 if p_action='get' then
   if p_tenant_id is null then raise exception 'PLATFORM_INVALID_INPUT';end if;
   schema_name:='business_'||replace(p_tenant_id::text,'-','');
   if not exists(select 1 from platform_private.tenants where id=p_tenant_id and runtime_schema=schema_name)
     then raise exception 'BUSINESS_FORBIDDEN';end if;
   execute format($sql$select coalesce(jsonb_agg(jsonb_build_object('id',id,'name',title)
     order by service_type,title,id),'[]'::jsonb) from %I.booking_services
     where is_active and deleted_at is null and id<>'00000000-0000-4000-8000-000000000010'::uuid$sql$,schema_name) into services;
   return current_admin||jsonb_build_object('reviewServices',services);
 end if;

 if current_admin#>'{technician,enabled}' is distinct from 'true'::jsonb then raise exception 'TECHNICIAN_UNAVAILABLE';end if;
 if p_body->>'status' is distinct from 'approved' or coalesce(p_body->>'applicationId','') !~ '^[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}$'
   or coalesce(p_body->>'requestId','') !~ '^[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}$'
   or jsonb_typeof(p_body->'roster') is distinct from 'object'
   or coalesce(p_body#>>'{roster,gender}','') not in ('male','female','unspecified')
   or coalesce(p_body->>'expectedVersion','') !~ '^[1-9][0-9]{0,9}$'
   then raise exception 'PLATFORM_INVALID_INPUT';end if;
 app_id:=(p_body->>'applicationId')::uuid;
 v_request_id:=(p_body->>'requestId')::uuid;
 fingerprint:=encode(sha256(convert_to((p_body-'requestId')::text,'UTF8')),'hex');
 perform pg_advisory_xact_lock(hashtextextended(v_request_id::text,0));
 select * into replay from platform_private.requests p where p.request_id=v_request_id;
 if found then
   if replay.actor<>p_actor or replay.operation<>'technician:review.provision:'||p_tenant_id::text
     or replay.payload_hash<>fingerprint then raise exception 'PLATFORM_CONFLICT';end if;
   return replay.result-'tenantId';
 end if;
 select item into current_application from jsonb_array_elements(current_admin->'applications') item where item->>'id'=app_id::text;
 if current_application is null then raise exception 'TECHNICIAN_NOT_FOUND';end if;
 if current_application->'version' is distinct from p_body->'expectedVersion'
   then raise exception 'PLATFORM_CONFLICT';end if;
 if current_application->>'technicianId' is not null then raise exception 'TECHNICIAN_ALREADY_LINKED';end if;

 reviewed:=public.platform_technician_admin(p_actor,p_tenant_id,p_issued_at,'review',
   jsonb_build_object('applicationId',app_id,'expectedVersion',p_body->'expectedVersion','status','approved'));
 -- Never reuse the outer request ID for the nested roster operation.
 -- A failure here rolls back the status, audit, request and link together.
 created:=public.platform_technician_admin(p_actor,p_tenant_id,p_issued_at,'roster.create',
   jsonb_build_object('requestId',gen_random_uuid(),'applicantId',app_id,
   'name',p_body#>>'{roster,name}','gender',p_body#>>'{roster,gender}','sortOrder',p_body#>'{roster,sortOrder}',
   'serviceIds',p_body#>'{roster,serviceIds}','isActive',true));
 if created->>'createdTechnicianId' is null then raise exception 'TECHNICIAN_NOT_FOUND';end if;
 projection:=jsonb_build_object('createdTechnicianId',created->'createdTechnicianId');
 insert into platform_private.requests(request_id,actor,operation,payload_hash,result)
 values(v_request_id,p_actor,'technician:review.provision:'||p_tenant_id::text,fingerprint,
   projection||jsonb_build_object('tenantId',p_tenant_id));
 return projection||case when reviewed ? 'notification' then jsonb_build_object('notification',reviewed->'notification')
                         else '{}'::jsonb end;
end $fn$;
revoke all on function public.platform_technician_review_provisioning(text,uuid,timestamptz,text,jsonb) from public,anon,authenticated;
grant execute on function public.platform_technician_review_provisioning(text,uuid,timestamptz,text,jsonb) to service_role;
notify pgrst,'reload schema';

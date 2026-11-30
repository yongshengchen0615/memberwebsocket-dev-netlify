-- AC-ARS-001..006: reuse the merchant's immutable rejection policy in admin
-- review flows. Preserve transaction boundaries, request replay, audit and tenant
-- authorization of the existing stored procedures (forward-only migration).
-- Fail closed if a prior migration changed either procedure's contract.
do $admin_reason_sync$
declare d text;w text;
begin
  select pg_get_functiondef('public.platform_admin_reject_walkin(uuid,text,timestamptz,jsonb)'::regprocedure)
    into strict d;
  
  w := $old$v_policy jsonb; v_admin boolean;$old$;
  if (length(d)-length(replace(d,w,'')))<>length(w)
    then raise exception 'ADMIN_REJECTION_SYNC_CONTRACT_CHANGED';end if;
  d := replace(d,w,$new$v_policy jsonb; v_admin boolean;v_reason jsonb;v_reason_id text;v_names text[];v_description text;$new$);
  
  w := $old$or p_body->>'rejectionReason' is distinct from 'unrecorded_phone_booking'$old$;
  if (length(d)-length(replace(d,w,'')))<>length(w)
    then raise exception 'ADMIN_REJECTION_SYNC_CONTRACT_CHANGED';end if;
  d := replace(d,w,$new$or coalesce(p_body->>'rejectionReason','') !~ '^(technician_leave|unrecorded_phone_booking|custom_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$'$new$);
  
  w := $old$  return r.result||'{"alreadyApplied":true}'::jsonb;
 end if;

 execute format('select to_jsonb(b) from %I.bookings b where b.id=$1 for update',t.runtime_schema)$old$;
  if (length(d)-length(replace(d,w,'')))<>length(w)
    then raise exception 'ADMIN_REJECTION_SYNC_CONTRACT_CHANGED';end if;
  d := replace(d,w,$new$  return r.result||'{"alreadyApplied":true}'::jsonb;
 end if;
 -- Resolve tenant policy only after the exact idempotency replay gate.
 v_reason_id:=p_body->>'rejectionReason';
 select x.value into v_reason
 from jsonb_array_elements(coalesce(t.module_line#>'{booking,frontdesk,rejectionSettings}',
   platform_private.frontdesk_rejection_defaults())->'reasons') x(value)
 where x.value->>'id'=v_reason_id and x.value->>'enabled'='true';
 if v_reason is null then raise exception 'REJECTION_REASON_DISABLED';end if;
 if (v_reason->>'requiresConflictTime')::boolean is distinct from true
   then raise exception 'REJECTION_ROUTE_MISMATCH';end if;

 execute format('select to_jsonb(b) from %I.bookings b where b.id=$1 for update',t.runtime_schema)$new$);
  
  w := $old$ v_at:=clock_timestamp();
 execute format('update %I.bookings b set status=''rejected'',rejected_by=$2,rejected_at=$3,rejection_reason=''unrecorded_phone_booking'',admin_note=$4 where b.id=$1 and b.status=''pending'' returning to_jsonb(b)',t.runtime_schema)
  into original using v_booking,p_actor,v_at,coalesce(p_body->>'adminNote','');$old$;
  if (length(d)-length(replace(d,w,'')))<>length(w)
    then raise exception 'ADMIN_REJECTION_SYNC_CONTRACT_CHANGED';end if;
  d := replace(d,w,$new$ if (v_reason->>'hasVacationTechnicians')::boolean is true then
  if jsonb_typeof(p_body->'vacationTechnicianIds') is distinct from 'array'
    or jsonb_array_length(p_body->'vacationTechnicianIds') not between 1 and 10
    then raise exception 'VACATION_TECHNICIANS_REQUIRED';end if;
  v_names:=platform_private.frontdesk_booked_vacation_names(
    t.runtime_schema,v_booking,p_body->'vacationTechnicianIds');
  if cardinality(v_names)<>jsonb_array_length(p_body->'vacationTechnicianIds')
    then raise exception 'VACATION_TECHNICIANS_INVALID';end if;
  v_description:=platform_private.frontdesk_vacation_member_description(
    t.runtime_schema,v_booking,v_names);
 else
  if p_body ? 'vacationTechnicianIds' then raise exception 'REJECTION_ROUTE_MISMATCH';end if;
  v_description:=v_reason->>'memberDescription';
 end if;
 v_at:=clock_timestamp();
 execute format('update %I.bookings b set status=''rejected'',rejected_by=$2,rejected_at=$3,rejection_reason=''unrecorded_phone_booking'',rejection_reason_id=$5,rejection_reason_label=$6,rejection_member_description=$7,admin_note=$4 where b.id=$1 and b.status=''pending'' returning to_jsonb(b)',t.runtime_schema)
  into original using v_booking,p_actor,v_at,coalesce(p_body->>'adminNote',''),v_reason_id,v_reason->>'label',v_description;$new$);
  execute d;
  select pg_get_functiondef('public.platform_admin_reject_vacation(uuid,text,timestamptz,jsonb)'::regprocedure)
    into strict d;
  
  w := $old$v_names text[];v_item text;v_description text;v_at timestamptz;$old$;
  if (length(d)-length(replace(d,w,'')))<>length(w)
    then raise exception 'ADMIN_REJECTION_SYNC_CONTRACT_CHANGED';end if;
  d := replace(d,w,$new$v_names text[];v_item text;v_description text;v_at timestamptz;v_reason jsonb;v_reason_id text;$new$);
  
  w := $old$or p_body->>'rejectionReason' is distinct from 'technician_leave'$old$;
  if (length(d)-length(replace(d,w,'')))<>length(w)
    then raise exception 'ADMIN_REJECTION_SYNC_CONTRACT_CHANGED';end if;
  d := replace(d,w,$new$or coalesce(p_body->>'rejectionReason','') !~ '^(technician_leave|unrecorded_phone_booking|custom_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$'$new$);
  
  w := $old$  return r.result||'{"alreadyApplied":true}'::jsonb;
 end if;

 execute format('select to_jsonb(b) from %I.bookings b where b.id=$1 for update',t.runtime_schema)$old$;
  if (length(d)-length(replace(d,w,'')))<>length(w)
    then raise exception 'ADMIN_REJECTION_SYNC_CONTRACT_CHANGED';end if;
  d := replace(d,w,$new$  return r.result||'{"alreadyApplied":true}'::jsonb;
 end if;
 v_reason_id:=p_body->>'rejectionReason';
 select x.value into v_reason
 from jsonb_array_elements(coalesce(t.module_line#>'{booking,frontdesk,rejectionSettings}',
   platform_private.frontdesk_rejection_defaults())->'reasons') x(value)
 where x.value->>'id'=v_reason_id and x.value->>'enabled'='true';
 if v_reason is null then raise exception 'REJECTION_REASON_DISABLED';end if;
 if (v_reason->>'hasVacationTechnicians')::boolean is distinct from true
    or (v_reason->>'requiresConflictTime')::boolean is distinct from false
    then raise exception 'REJECTION_ROUTE_MISMATCH';end if;

 execute format('select to_jsonb(b) from %I.bookings b where b.id=$1 for update',t.runtime_schema)$new$);
  
  w := $old$       rejection_reason='technician_leave',rejection_reason_id='technician_leave',
       rejection_reason_label='預約中有休假技師',rejection_member_description=$5$old$;
  if (length(d)-length(replace(d,w,'')))<>length(w)
    then raise exception 'ADMIN_REJECTION_SYNC_CONTRACT_CHANGED';end if;
  d := replace(d,w,$new$       rejection_reason='technician_leave',rejection_reason_id=$6,
       rejection_reason_label=$7,rejection_member_description=$5$new$);
  
  w := $old$into v_original using v_booking,p_actor,v_at,coalesce(p_body->>'adminNote',''),v_description;$old$;
  if (length(d)-length(replace(d,w,'')))<>length(w)
    then raise exception 'ADMIN_REJECTION_SYNC_CONTRACT_CHANGED';end if;
  d := replace(d,w,$new$into v_original using v_booking,p_actor,v_at,coalesce(p_body->>'adminNote',''),v_description,v_reason_id,v_reason->>'label';$new$);
  execute d;
end $admin_reason_sync$;

-- Keep the existing service-role-only RPC grants untouched.
notify pgrst,'reload schema';

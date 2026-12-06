-- Independent clock and duration cadence for paired conflict registrations.
-- Existing duration/window rules remain unchanged until a merchant saves it.
create function platform_private.frontdesk_conflict_cadence_valid(c jsonb)
returns boolean language sql immutable set search_path='' as $fn$
 select case when pg_catalog.jsonb_typeof(c)='object'
  and pg_catalog.jsonb_typeof(c->'startStep')='number' and c->>'startStep' ~ '^[1-9][0-9]{0,3}$'
  and pg_catalog.jsonb_typeof(c->'durationMin')='number' and c->>'durationMin' ~ '^[1-9][0-9]{0,3}$'
  and pg_catalog.jsonb_typeof(c->'durationMax')='number' and c->>'durationMax' ~ '^[1-9][0-9]{0,3}$'
  and pg_catalog.jsonb_typeof(c->'durationStep')='number' and c->>'durationStep' ~ '^[1-9][0-9]{0,3}$'
 then (c->>'startStep')::integer between 1 and 120
  and (c->>'durationMin')::integer between 1 and 1439
  and (c->>'durationMax')::integer between (c->>'durationMin')::integer and 1439
  and (c->>'durationStep')::integer between 1 and 1439
 else false end
$fn$;

create function platform_private.frontdesk_conflict_cadence_allows(c jsonb,p_clock integer,p_duration integer)
returns boolean language sql immutable set search_path='' as $fn$
 select coalesce(p_clock between 0 and 1439 and
  case when platform_private.frontdesk_conflict_cadence_valid(c)
   then p_clock % (c->>'startStep')::integer=0
    and p_duration between (c->>'durationMin')::integer and (c->>'durationMax')::integer
    and (p_duration-(c->>'durationMin')::integer) % (c->>'durationStep')::integer=0
   else p_clock % 10=0 and p_duration between 10 and 1430 and p_duration % 10=0 end,false)
$fn$;

-- The normal slot predicate also enforces the ordinary 5-minute work-opening
-- lattice, which cannot accept minute-precision clock choices. Paired records
-- with an explicit cadence instead use the same canonical timestamp and work
-- bounds without the *ordinary* cadence. Preserve ordinary and legacy writers.
create function platform_private.frontdesk_conflict_within_hours(
 p_date date,p_start timestamp,p_duration integer,p_settings jsonb
) returns boolean language sql stable set search_path='' as $fn$
 with hours as (
  select (p_settings->>'work_start_time')::time opening,(p_settings->>'work_end_time')::time closing,
   coalesce((p_settings->>'max_end_overrun_minutes')::integer,0) grace
 ), span as (
  select p_date+opening opens,p_date+closing+
   case when closing<opening then interval '1 day' else interval '0 days' end closes,grace
  from hours where opening<>closing
 )
 select coalesce((select p_start>=opens and p_start<closes and
  p_start+pg_catalog.make_interval(mins=>p_duration)<p_date+interval '2 days' and
  p_start+pg_catalog.make_interval(mins=>p_duration)<=closes+pg_catalog.make_interval(mins=>grace)
  from span),false)
$fn$;

revoke all on function platform_private.frontdesk_conflict_cadence_valid(jsonb),
 platform_private.frontdesk_conflict_cadence_allows(jsonb,integer,integer),
 platform_private.frontdesk_conflict_within_hours(date,timestamp,integer,jsonb)
 from public,anon,authenticated,service_role;
-- The existing versioned admin preferences RPC is security invoker.
grant execute on function platform_private.frontdesk_conflict_cadence_valid(jsonb) to service_role;

-- The existing table check also guards ordinary and receipt flows. Widen
-- only the internally generated paired snapshot shape; the deferred booking
-- bundle guard still requires the real same-transaction rejection audit pair.
do $storage$
declare
 entry record; spec text; next_spec text; tpl record; constraints jsonb;
 rule_name constant text:='bookings_start_boundary_check';
 pair_exception constant text:=$pair$
 coalesce((extract(second from start_time)=0 and receipt_submission_id is null
  and member_id is null and contact_source='custom' and contact_phone is null
  and service_id='00000000-0000-4000-8000-000000000010'::uuid
  and request_id ~ '^PHONE-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),false)
$pair$;
begin
 for entry in select 'public'::text as schema_name union
  select runtime_schema from platform_private.tenants where runtime_schema is not null
 loop
  if entry.schema_name is null or (entry.schema_name<>'public' and entry.schema_name !~ '^business_[0-9a-f]{32}$')
    then raise exception 'FRONTDESK_CADENCE_SCHEMA_CONTRACT';end if;
  select pg_catalog.pg_get_constraintdef(c.oid) into strict spec from pg_catalog.pg_constraint c
   where c.conrelid=pg_catalog.to_regclass(format('%I.bookings',entry.schema_name)) and c.conname=rule_name;
  if left(spec,7)<>'CHECK (' or right(spec,1)<>')' or position('receipt-register:' in spec)=0
   or position('% 5' in spec)=0
   then raise exception 'FRONTDESK_CADENCE_START_BOUNDARY_CONTRACT: %',entry.schema_name;end if;
  next_spec:='CHECK ('||substring(spec from 8 for length(spec)-8)||' OR '||pair_exception||')';
  execute format('alter table %I.bookings drop constraint %I, add constraint %I %s',
   entry.schema_name,rule_name,rule_name,next_spec);
 end loop;

 for tpl in select version,snapshot from platform_private.business_templates for update loop
  select c->>'definition' into strict spec from jsonb_array_elements(tpl.snapshot->'constraints') c
   where c->>'table'='bookings' and c->>'name'=rule_name;
  if left(spec,7)<>'CHECK (' or right(spec,1)<>')' or position('receipt-register:' in spec)=0
   or position('% 5' in spec)=0
   then raise exception 'FRONTDESK_CADENCE_TEMPLATE_BOUNDARY_CONTRACT: %',tpl.version;end if;
  next_spec:='CHECK ('||substring(spec from 8 for length(spec)-8)||' OR '||pair_exception||')';
  select jsonb_agg(case when c->>'table'='bookings' and c->>'name'=rule_name
    then jsonb_set(c,'{definition}',to_jsonb(next_spec)) else c end order by ordinal)
   into constraints from jsonb_array_elements(tpl.snapshot->'constraints') with ordinality entries(c,ordinal);
  update platform_private.business_templates set snapshot=jsonb_set(tpl.snapshot,'{constraints}',constraints)
   where version=tpl.version;
 end loop;
end $storage$;

do $patch$
declare
 d text; sig regprocedure;
 cadence_old constant text:=$old$if extract(second from p_start_time)<>0 or v_clock%10<>0
  or p_duration%10<>0
  or p_duration<10 or p_duration>1430$old$;
 cadence_new constant text:=$new$if extract(second from p_start_time)<>0
  or not platform_private.frontdesk_conflict_cadence_allows(v_policy->'conflictCadence',v_clock,p_duration)$new$;
 hours_open constant text:=$old$ execute format('select %I.booking_slot_fits($1,$2,$3,$4,$5,$6)',p_schema)$old$;
 hours_close constant text:=$old$ if v_fits is distinct from true then raise exception 'INVALID_BOOKING_SLOT';end if;$old$;
 original_slot constant text:=$old$ execute format('select %I.booking_slot_start_at($1,$2,$3,$4)',p_schema)
  into v_start using p_booking_date,p_start_time,
    (v_settings->>'work_start_time')::time,(v_settings->>'work_end_time')::time;$old$;
 title_anchor constant text:=$old$  pref:=jsonb_build_object('pageTitle',btrim(pref->>'pageTitle'));$old$;
 admin_policy constant text:=$old$ if v_duration<10 or v_duration>1430 or v_duration%10<>0 or v_clock%10<>0
 then raise exception 'ADMIN_WALKIN_POLICY';end if;$old$;
 workspace_anchor constant text:=$old$then jsonb_build_object('rejectionSettings',p_rejection_settings) else '{}'::jsonb end;$old$;
begin
 foreach sig in array array[
  'platform_private.frontdesk_create_duration_booking(text,text,text,date,time,integer,text)'::regprocedure,
  'platform_private.admin_create_duration_booking(text,text,text,date,time,integer,text,timestamptz)'::regprocedure,
  'platform_private.execute_shared_frontdesk_duration(uuid,text,timestamptz,text,text,text,date,time,integer,text)'::regprocedure,
  'platform_private.execute_source_frontdesk_duration(uuid,uuid,text,timestamptz,text,text,text,date,time,integer,text)'::regprocedure
 ] loop
  select pg_catalog.pg_get_functiondef(sig) into strict d;
  if length(d)-length(replace(d,cadence_old,''))<>length(cadence_old)
   or length(d)-length(replace(d,hours_open,''))<>length(hours_open)
   or length(d)-length(replace(d,hours_close,''))<>length(hours_close)
   or length(d)-length(replace(d,original_slot,''))<>length(original_slot)
   or length(d)-length(replace(d,'from platform_private.tenants where runtime_schema=p_schema;',''))
       <>length('from platform_private.tenants where runtime_schema=p_schema;')
  then raise exception 'FRONTDESK_CADENCE_WRITER_CONTRACT: %',sig;end if;
  d:=replace(d,cadence_old,cadence_new);
  d:=replace(d,'from platform_private.tenants where runtime_schema=p_schema;',
   'from platform_private.tenants where runtime_schema=p_schema for share;');
  d:=replace(d,original_slot,'');
  d:=replace(d,hours_open,original_slot||E'\n'||$new$
 if platform_private.frontdesk_conflict_cadence_valid(v_policy->'conflictCadence') then
  v_fits:=platform_private.frontdesk_conflict_within_hours(p_booking_date,v_start,p_duration,v_settings);
 else
$new$||hours_open);
  execute replace(d,hours_close,' end if;'||E'\n'||hours_close);
 end loop;

 -- The same existing authenticated, versioned write and request hash still
 -- handle this preference. A title-only request must retain stored cadence.
 select pg_catalog.pg_get_functiondef('public.platform_frontdesk_admin(text,uuid,timestamptz,text,jsonb)'::regprocedure) into strict d;
 if length(d)-length(replace(d,title_anchor,''))<>length(title_anchor)
 then raise exception 'FRONTDESK_CADENCE_PREFERENCES_CONTRACT';end if;
 execute replace(d,title_anchor,$new$
  if pref ? 'conflictCadence' and not platform_private.frontdesk_conflict_cadence_valid(pref->'conflictCadence')
   then raise exception 'PLATFORM_INVALID_INPUT';end if;
  pref:=jsonb_build_object('pageTitle',btrim(pref->>'pageTitle'))||
   case when pref ? 'conflictCadence' then
    jsonb_build_object('conflictCadence',jsonb_build_object(
     'startStep',(pref#>>'{conflictCadence,startStep}')::integer,
     'durationMin',(pref#>>'{conflictCadence,durationMin}')::integer,
     'durationMax',(pref#>>'{conflictCadence,durationMax}')::integer,
     'durationStep',(pref#>>'{conflictCadence,durationStep}')::integer))
   else '{}'::jsonb end;
$new$);

 -- Paired writes all validate inside their duration writer and rollback on
 -- invalid input. Removing the manager's redundant pre-replay check means a
 -- previously accepted request can still be replayed after a cadence change.
 select pg_catalog.pg_get_functiondef('public.platform_admin_reject_walkin(uuid,text,timestamptz,jsonb)'::regprocedure) into strict d;
 if length(d)-length(replace(d,admin_policy,''))<>length(admin_policy)
  or position($old$coalesce(p_body->>'totalDurationMinutes','') !~ '^[1-9][0-9]{1,3}$'$old$ in d)=0
 then raise exception 'FRONTDESK_CADENCE_ADMIN_CONTRACT';end if;
 d:=replace(d,admin_policy,'');
 d:=replace(d,$old$coalesce(p_body->>'totalDurationMinutes','') !~ '^[1-9][0-9]{1,3}$'$old$,
  $new$coalesce(p_body->>'totalDurationMinutes','') !~ '^[1-9][0-9]{0,3}$'$new$);
 execute d;

 -- All technician-first workspaces carry only the selected merchant's policy
 -- on the already authorized pending-bookings payload, no additional request.
 select pg_catalog.pg_get_functiondef('platform_private.frontdesk_technician_workspace(platform_private.tenants,text,jsonb,jsonb)'::regprocedure) into strict d;
 if length(d)-length(replace(d,workspace_anchor,''))<>length(workspace_anchor)
 then raise exception 'FRONTDESK_CADENCE_WORKSPACE_CONTRACT';end if;
 execute replace(d,workspace_anchor,$new$
   then jsonb_build_object('rejectionSettings',p_rejection_settings,
    'conflictCadence',t.module_line#>'{booking,frontdesk,conflictCadence}') else '{}'::jsonb end;
$new$);
end $patch$;

notify pgrst,'reload schema';

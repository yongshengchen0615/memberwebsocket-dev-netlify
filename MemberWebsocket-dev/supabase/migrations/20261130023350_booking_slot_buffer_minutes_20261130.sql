-- AC-001..006: Optional gap for member-facing slot availability only.
-- Zero preserves previous behavior. Existing bookings, durations, and stored times are unchanged.
do $add_booking_buffer$
declare
  v_schema text;
  v_template jsonb;
  v_tables jsonb;
  v_constraints jsonb;
  v_definition text;
begin
  for v_schema in
    select 'public'::text
    union all
    select runtime_schema from platform_private.tenants where runtime_schema is not null
  loop
    if v_schema <> 'public' and v_schema !~ '^business_[0-9a-f]{32}$' then
      raise exception 'BOOKING_SLOT_BUFFER_INVALID_SCHEMA: %', v_schema;
    end if;
    if to_regclass(format('%I.booking_settings',v_schema)) is null then
      raise exception 'BOOKING_SLOT_BUFFER_SETTINGS_MISSING: %',v_schema;
    end if;
    execute format('alter table %I.booking_settings add column if not exists slot_buffer_minutes integer not null default 0',v_schema);
    if not exists (
      select 1 from pg_constraint
      where conrelid=to_regclass(format('%I.booking_settings',v_schema))
        and conname='booking_slot_buffer_minutes_range'
    ) then
      execute format('alter table %I.booking_settings add constraint booking_slot_buffer_minutes_range check (slot_buffer_minutes between 0 and 120)',v_schema);
    end if;
  end loop;

  -- New merchants use a versioned blueprint: add the column and CHECK there too.
  select snapshot into strict v_template
    from platform_private.business_templates
    where version='business-v1-20261019' for update;
  if not exists (
    select 1 from jsonb_array_elements(v_template->'tables') t,
      lateral jsonb_array_elements(t->'columns') c
    where t->>'name'='booking_settings' and c->>'name'='slot_buffer_minutes'
  ) then
    select jsonb_agg(
      case when t->>'name'='booking_settings' then
        jsonb_set(t,'{columns}',t->'columns'||jsonb_build_array(jsonb_build_object(
          'name','slot_buffer_minutes','type','integer','default','0',
          'notNull',true,'identity','','generated',''
        )))
      else t end order by ord
    ) into v_tables
    from jsonb_array_elements(v_template->'tables') with ordinality a(t,ord);
    v_template:=jsonb_set(v_template,'{tables}',v_tables);
  end if;
  if not exists (
    select 1 from jsonb_array_elements(coalesce(v_template->'constraints','[]'::jsonb)) c
    where c->>'name'='booking_slot_buffer_minutes_range'
  ) then
    select pg_get_constraintdef(c.oid) into strict v_definition
    from pg_constraint c join pg_class r on r.oid=c.conrelid
      join pg_namespace n on n.oid=r.relnamespace
    where n.nspname='public' and r.relname='booking_settings'
      and c.conname='booking_slot_buffer_minutes_range';
    v_constraints:=coalesce(v_template->'constraints','[]'::jsonb)||jsonb_build_array(
      jsonb_build_object('table','booking_settings',
        'name','booking_slot_buffer_minutes_range',
        'type','c','definition',v_definition)
    );
    v_template:=jsonb_set(v_template,'{constraints}',v_constraints);
  end if;
  update platform_private.business_templates
    set snapshot=v_template where version='business-v1-20261019';
end $add_booking_buffer$;

-- This wrapper keeps the existing optimistic lock and audit semantics of v10.
-- Both settings update statements run inside one Postgres RPC transaction.
create or replace function public.save_booking_shared_settings_v11(
  p_work_start_time time without time zone,
  p_work_end_time time without time zone,
  p_slot_interval_minutes integer,
  p_min_advance_days integer,
  p_max_advance_days integer,
  p_booking_notice text,
  p_store_service_minutes integer,
  p_reminder_enabled boolean,
  p_reminder_time time without time zone,
  p_expected_updated_at timestamp with time zone,
  p_actor text,
  p_snapshot_location_required boolean,
  p_ticket_booking_required boolean,
  p_snapshot_locations jsonb,
  p_phone_booking_number text,
  p_max_end_overrun_minutes integer,
  p_slot_buffer_minutes integer
)
returns public.booking_settings
language plpgsql security invoker set search_path = ''
as $function$
declare
  v_before integer;
  v_saved public.booking_settings%rowtype;
begin
  if p_slot_buffer_minutes is not null
    and (p_slot_buffer_minutes < 0 or p_slot_buffer_minutes > 120)
  then raise exception 'INVALID_BOOKING_SLOT_BUFFER' using errcode='22023';
  end if;
  select slot_buffer_minutes into v_before
    from public.booking_settings where id=1 for update;
  select * into v_saved from public.save_booking_shared_settings_v10(
    p_work_start_time,p_work_end_time,p_slot_interval_minutes,
    p_min_advance_days,p_max_advance_days,p_booking_notice,
    p_store_service_minutes,p_reminder_enabled,p_reminder_time,
    p_expected_updated_at,p_actor,p_snapshot_location_required,
    p_ticket_booking_required,p_snapshot_locations,p_phone_booking_number,
    p_max_end_overrun_minutes
  );
  update public.booking_settings
    set slot_buffer_minutes=coalesce(p_slot_buffer_minutes,v_before,0)
    where id=1 returning * into v_saved;
  if v_before is distinct from v_saved.slot_buffer_minutes then
    insert into public.booking_audit_events
      (actor_line_user_id,actor_role,action,target_type,target_id,result,metadata)
    values (p_actor,'admin','BOOKING_SLOT_BUFFER_UPDATED',
      'booking_settings','1','success',
      jsonb_build_object('before',v_before,'after',v_saved.slot_buffer_minutes));
  end if;
  return v_saved;
end;
$function$;
revoke all on function public.save_booking_shared_settings_v11(
  time without time zone,time without time zone,integer,integer,integer,text,
  integer,boolean,time without time zone,timestamp with time zone,text,
  boolean,boolean,jsonb,text,integer,integer
) from public,anon,authenticated;
grant execute on function public.save_booking_shared_settings_v11(
  time without time zone,time without time zone,integer,integer,integer,text,
  integer,boolean,time without time zone,timestamp with time zone,text,
  boolean,boolean,jsonb,text,integer,integer
) to service_role;

-- Existing tenants and newly provisioned tenants must share the same RPC contract.
create or replace function platform_private.install_booking_slot_buffer(p_schema text)
returns void language plpgsql security definer set search_path = ''
as $installer$
declare
  v_definition text;
  v_function oid;
begin
  if p_schema !~ '^business_[0-9a-f]{32}$'
    or not exists (select 1 from platform_private.tenants t where t.runtime_schema=p_schema)
    or to_regclass(format('%I.booking_settings',p_schema)) is null
    or not exists (
      select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
      where n.nspname=p_schema and p.proname='save_booking_shared_settings_v10'
    )
  then raise exception 'BOOKING_SLOT_BUFFER_TENANT_SCHEMA_INVALID';
  end if;
  execute format('alter table %I.booking_settings add column if not exists slot_buffer_minutes integer not null default 0',p_schema);
  if not exists (
    select 1 from pg_constraint
    where conrelid=to_regclass(format('%I.booking_settings',p_schema))
      and conname='booking_slot_buffer_minutes_range'
  ) then
    execute format('alter table %I.booking_settings add constraint booking_slot_buffer_minutes_range check (slot_buffer_minutes between 0 and 120)',p_schema);
  end if;
  select p.oid into strict v_function
    from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='public' and p.proname='save_booking_shared_settings_v11';
  v_definition:=pg_get_functiondef(v_function);
  v_definition:=replace(v_definition,'public.',format('%I.',p_schema));
  v_definition:=replace(v_definition,'RETURNS booking_settings',format('RETURNS %I.booking_settings',p_schema));
  execute v_definition;
  execute format(
    'revoke all on function %I.save_booking_shared_settings_v11(time without time zone,time without time zone,integer,integer,integer,text,integer,boolean,time without time zone,timestamp with time zone,text,boolean,boolean,jsonb,text,integer,integer) from public,anon,authenticated',p_schema
  );
  execute format(
    'grant execute on function %I.save_booking_shared_settings_v11(time without time zone,time without time zone,integer,integer,integer,text,integer,boolean,time without time zone,timestamp with time zone,text,boolean,boolean,jsonb,text,integer,integer) to service_role',p_schema
  );
end;
$installer$;
revoke all on function platform_private.install_booking_slot_buffer(text) from public,anon,authenticated;
grant execute on function platform_private.install_booking_slot_buffer(text) to service_role;

do $existing_booking_buffer_tenants$
declare v record;
begin
  for v in select runtime_schema from platform_private.tenants where runtime_schema is not null
  loop perform platform_private.install_booking_slot_buffer(v.runtime_schema);
  end loop;
end $existing_booking_buffer_tenants$;

alter function public.platform_provision_business(uuid)
  rename to platform_provision_business_before_booking_slot_buffer;
revoke all on function public.platform_provision_business_before_booking_slot_buffer(uuid)
  from public,anon,authenticated;
grant execute on function public.platform_provision_business_before_booking_slot_buffer(uuid)
  to service_role;
create function public.platform_provision_business(p_tenant_id uuid)
returns void language plpgsql security definer set search_path = ''
as $provision$
declare v_schema text;
begin
  perform public.platform_provision_business_before_booking_slot_buffer(p_tenant_id);
  select runtime_schema into strict v_schema from platform_private.tenants where id=p_tenant_id;
  perform platform_private.install_booking_slot_buffer(v_schema);
end;
$provision$;
revoke all on function public.platform_provision_business(uuid) from public,anon,authenticated;
grant execute on function public.platform_provision_business(uuid) to service_role;
notify pgrst,'reload schema';

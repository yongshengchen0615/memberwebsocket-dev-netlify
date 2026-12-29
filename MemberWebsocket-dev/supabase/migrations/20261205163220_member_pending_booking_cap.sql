-- Zero preserves existing behavior. One pending booking counts once regardless of party size.
alter table public.booking_settings add column pending_booking_limit integer not null default 0
  check (pending_booking_limit between 0 and 100);

create function public.save_booking_shared_settings_v12(
  p_work_start_time time,p_work_end_time time,p_slot_interval_minutes integer,
  p_min_advance_days integer,p_max_advance_days integer,p_booking_notice text,
  p_store_service_minutes integer,p_reminder_enabled boolean,p_reminder_time time,
  p_expected_updated_at timestamptz,p_actor text,p_snapshot_location_required boolean,
  p_ticket_booking_required boolean,p_snapshot_locations jsonb,p_phone_booking_number text,
  p_max_end_overrun_minutes integer,p_slot_buffer_minutes integer,p_pending_booking_limit integer
) returns public.booking_settings
language plpgsql security invoker set search_path='' as $fn$
declare v_saved public.booking_settings%rowtype;
begin
  if p_pending_booking_limit is null or p_pending_booking_limit not between 0 and 100 then
    raise exception 'INVALID_PENDING_BOOKING_LIMIT' using errcode='22023';
  end if;
  select * into strict v_saved from public.save_booking_shared_settings_v11(
    p_work_start_time,p_work_end_time,p_slot_interval_minutes,p_min_advance_days,p_max_advance_days,
    p_booking_notice,p_store_service_minutes,p_reminder_enabled,p_reminder_time,p_expected_updated_at,
    p_actor,p_snapshot_location_required,p_ticket_booking_required,p_snapshot_locations,
    p_phone_booking_number,p_max_end_overrun_minutes,p_slot_buffer_minutes
  );
  if v_saved.pending_booking_limit is distinct from p_pending_booking_limit then
    update public.booking_settings set pending_booking_limit=p_pending_booking_limit
      where id=1 returning * into strict v_saved;
    insert into public.booking_audit_events
      (actor_line_user_id,actor_role,action,target_type,target_id,result,metadata)
    values (p_actor,'admin','BOOKING_PENDING_LIMIT_UPDATED','booking_settings','1','success',
      jsonb_build_object('pendingBookingLimit',p_pending_booking_limit));
  end if;
  return v_saved;
end;
$fn$;

-- Both single/group creation flows converge here. The trigger never runs for
-- edits or final-status walk-ins/receipts, and derives scope from the target
-- table and persisted member ID, not request values or a client-side count.
create function platform_private.check_member_pending_booking_cap()
returns trigger language plpgsql security invoker set search_path='' as $guard$
declare v_limit integer; v_at_limit boolean;
begin
  execute format('select pending_booking_limit from %I.booking_settings where id=1',tg_table_schema)
    into strict v_limit;
  if v_limit=0 then return new; end if;
  -- Fresh read after a serialized concurrent create requires READ COMMITTED
  -- (the runtime default). Never relax the cap under a fixed snapshot.
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'BOOKING_PENDING_LIMIT_RETRY' using errcode='40001';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(tg_table_schema||':'||new.member_id::text,71263220));
  execute format('select pending_booking_limit from %I.booking_settings where id=1',tg_table_schema)
    into strict v_limit;
  if v_limit=0 then return new; end if;
  execute format(
    'select exists(select 1 from %I.bookings where member_id=$1 and status=''pending'' offset $2 limit 1)',tg_table_schema
  ) into v_at_limit using new.member_id,v_limit-1;
  if v_at_limit then
    raise exception 'BOOKING_PENDING_LIMIT_REACHED' using detail=v_limit::text;
  end if;
  return new;
end;
$guard$;
revoke all on function platform_private.check_member_pending_booking_cap() from public,anon,authenticated;
grant execute on function platform_private.check_member_pending_booking_cap() to service_role;

create function platform_private.install_member_pending_booking_cap(p_schema text)
returns void language plpgsql security definer set search_path='' as $install$
declare
  v_sig constant text := 'save_booking_shared_settings_v12(time,time,integer,integer,integer,text,integer,boolean,time,timestamptz,text,boolean,boolean,jsonb,text,integer,integer,integer)';
  v_source text;
begin
  if p_schema is null or (p_schema<>'public' and (
    p_schema !~ '^business_[0-9a-f]{32}$' or not exists (
      select 1 from platform_private.tenants where runtime_schema=p_schema
    )
  )) then raise exception 'BOOKING_PENDING_LIMIT_INVALID_SCHEMA'; end if;
  if p_schema<>'public' then
    execute format('alter table %I.booking_settings add column if not exists pending_booking_limit integer not null default 0 check (pending_booking_limit between 0 and 100)',p_schema);
    select pg_get_functiondef(('public.'||v_sig)::regprocedure) into strict v_source;
    v_source:=replace(v_source,'public.',format('%I.',p_schema));
    v_source:=replace(v_source,'RETURNS booking_settings',format('RETURNS %I.booking_settings',p_schema));
    execute v_source;
  end if;
  execute format('revoke all on function %I.%s from public,anon,authenticated',p_schema,v_sig);
  execute format('grant execute on function %I.%s to service_role',p_schema,v_sig);
  execute format('create index if not exists bookings_pending_member_cap_idx on %I.bookings(member_id) where status=''pending''',p_schema);
  execute format('drop trigger if exists booking_pending_member_cap on %I.bookings',p_schema);
  execute format('create trigger booking_pending_member_cap before insert on %I.bookings
    for each row when (new.status=''pending'' and new.member_id is not null)
    execute function platform_private.check_member_pending_booking_cap()',p_schema);
end;
$install$;
revoke all on function platform_private.install_member_pending_booking_cap(text) from public,anon,authenticated,service_role;

do $install_all$
declare v_schema text;
begin
  perform platform_private.install_member_pending_booking_cap('public');
  for v_schema in select runtime_schema from platform_private.tenants where runtime_schema is not null loop
    perform platform_private.install_member_pending_booking_cap(v_schema);
  end loop;
end $install_all$;

alter function public.platform_provision_business(uuid) rename to platform_provision_before_member_pending_cap;
revoke all on function public.platform_provision_before_member_pending_cap(uuid) from public,anon,authenticated,service_role;
create function public.platform_provision_business(p_tenant_id uuid)
returns void language plpgsql security definer set search_path='' as $provision$
declare v_schema text;
begin
  perform public.platform_provision_before_member_pending_cap(p_tenant_id);
  select runtime_schema into strict v_schema from platform_private.tenants where id=p_tenant_id;
  perform platform_private.install_member_pending_booking_cap(v_schema);
end;
$provision$;
revoke all on function public.platform_provision_business(uuid) from public,anon,authenticated;
grant execute on function public.platform_provision_business(uuid) to service_role;
notify pgrst,'reload schema';

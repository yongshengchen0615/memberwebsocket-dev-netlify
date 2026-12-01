-- Update only canonical type order, preserving ids, services and reward rules.
-- Authenticated active administrators call this through the booking-admin API.
create or replace function public.reorder_booking_service_types(
  p_type_ids uuid[],
  p_expected_updated_at timestamptz[]
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_count integer := coalesce(array_length(p_type_ids, 1), 0);
begin
  if v_count < 1 or v_count > 1001
     or coalesce(array_length(p_expected_updated_at, 1), 0) <> v_count
     or exists (select 1 from unnest(p_type_ids) as ids(id) where id is null)
     or exists (select 1 from unnest(p_expected_updated_at) as versions(version) where version is null)
     or (select count(distinct id) from unnest(p_type_ids) as ids(id)) <> v_count
  then
    raise exception 'INVALID_SERVICE_TYPE_ORDER';
  end if;

  lock table public.booking_service_types in share row exclusive mode;

  if (select count(*) from public.booking_service_types) <> v_count then
    raise exception 'BOOKING_SERVICE_TYPE_ORDER_CONFLICT';
  end if;

  if exists (
    select 1
    from unnest(p_type_ids, p_expected_updated_at) as requested(id, version)
    left join public.booking_service_types actual on actual.id = requested.id
    where actual.id is null or actual.updated_at is distinct from requested.version
  ) then
    raise exception 'BOOKING_SERVICE_TYPE_ORDER_CONFLICT';
  end if;

  update public.booking_service_types as t
  set sort_order = requested.ordinality - 1,
      updated_at = clock_timestamp()
  from unnest(p_type_ids) with ordinality as requested(id, ordinality)
  where t.id = requested.id and t.sort_order is distinct from requested.ordinality - 1;
end;
$$;

revoke all on function public.reorder_booking_service_types(uuid[], timestamptz[])
  from public, anon, authenticated;
grant execute on function public.reorder_booking_service_types(uuid[], timestamptz[])
  to service_role;

-- Restrict booking-linked offers to actual service items of the designated
-- primary. Do not touch standalone ticket redemption or settled history.
create function platform_private.install_booking_primary_benefit_scope(s text)
returns void language plpgsql security invoker set search_path='' as $migration$
declare d text; target regprocedure; item_from text; f text;
begin
 if s<>'public' and not exists (
  select 1 from platform_private.tenants t where t.runtime_schema=s and s=('business_'||replace(t.id::text,'-',''))
 ) then raise exception 'PLATFORM_INVALID_BUSINESS_SCHEMA';end if;
 execute format($ddl$
  create or replace function %1$I.booking_benefit_primary(p_booking_id uuid)
  returns uuid language sql stable set search_path='' as $body$
   select cfg.primary_technician_id
   from %1$I.bookings b cross join %1$I.booking_settings cfg
   where b.id=p_booking_id and cfg.id=1 and b.receipt_submission_id is null
    and not exists(select 1 from %1$I.booking_receipts r where r.booking_id=b.id);
  $body$;
  create or replace function %1$I.booking_benefit_items(p_booking_id uuid)
  returns table(service_id uuid,unit_price_amount integer,quantity integer)
  language sql stable set search_path='' as $body$
   with scope as (select %1$I.booking_benefit_primary(p_booking_id) primary_id),
   assigned as materialized (
    select p.id,p.technician_id from %1$I.booking_participants p where p.booking_id=p_booking_id
   )
   select i.service_id,i.unit_price_amount,i.quantity::integer
   from scope cross join %1$I.booking_items i
   join %1$I.bookings b on b.id=i.booking_id
   where i.booking_id=p_booking_id and (
    scope.primary_id is null or (b.technician_id=scope.primary_id and not exists(select 1 from assigned)
      and i.service_id<>'00000000-0000-4000-8000-000000000010'::uuid))
   union all
   select i.service_id,case when scope.primary_id is not null then i.unit_price_amount else 0 end,i.quantity::integer
   from scope cross join assigned p join %1$I.booking_participant_items i on i.participant_id=p.id
   where (scope.primary_id=p.technician_id and i.service_id<>'00000000-0000-4000-8000-000000000010'::uuid)
      or (scope.primary_id is null and not exists(select 1 from %1$I.booking_items bi where bi.booking_id=p_booking_id and bi.service_id=i.service_id));
  $body$;
  create or replace function %1$I.booking_benefit_in_scope(p_booking_id uuid)
  returns boolean language sql stable set search_path='' as $body$
   select %1$I.booking_benefit_primary(p_booking_id) is null
      or exists(select 1 from %1$I.booking_benefit_items(p_booking_id));
  $body$;
  create or replace function %1$I.guard_booking_primary_benefit_selection()
  returns trigger language plpgsql set search_path='' as $body$
  begin
   if new.status in ('pending','redeemed','applied')
    and not %1$I.booking_benefit_in_scope(new.booking_id)
   then raise exception 'BOOKING_BENEFIT_SERVICE_REQUIRED';end if;
   return new;
  end $body$;
 $ddl$,s);

 -- Replace the two existing ID predicates without changing their signatures.
 -- Preserve the existing OR-between-groups / AND-within-group contract.
 execute format($ddl$
  create or replace function %1$I.booking_meets_required_services(
     p_booking_id uuid,p_required_service_ids uuid[],p_match_mode text)
  returns boolean language sql stable set search_path='' as $body$
   with booked as materialized (select i.service_id from %1$I.booking_benefit_items(p_booking_id) i),
   required as (select distinct id from unnest(coalesce(p_required_service_ids,'{}'::uuid[])) req(id))
   select %1$I.booking_benefit_in_scope(p_booking_id) and case
    when not exists(select 1 from required) then true
    when coalesce(p_match_mode,'any')='all' then
     not exists(select 1 from required r where not exists(select 1 from booked b where b.service_id=r.id))
    else exists(select 1 from required r join booked b on b.service_id=r.id)
   end;
  $body$;
  create or replace function %1$I.booking_meets_required_service_groups(p_booking_id uuid,groups jsonb)
  returns boolean language sql stable set search_path='' as $body$
   with booked as materialized (select i.service_id::text id from %1$I.booking_benefit_items(p_booking_id) i)
   select exists(select 1 from jsonb_array_elements(coalesce(groups,'[]'::jsonb)) grp(items)
    where jsonb_typeof(grp.items)='array' and jsonb_array_length(grp.items)>0
      and not exists(select 1 from jsonb_array_elements_text(grp.items) req(id)
        where not exists(select 1 from booked b where b.id=req.id)));
  $body$;
  create or replace function %1$I.booking_meets_required_services(
     p_booking_id uuid,p_required_service_ids uuid[],p_match_mode text,p_groups jsonb)
  returns boolean language sql stable set search_path='' as $body$
   select case when jsonb_array_length(coalesce(p_groups,'[]'::jsonb))>0
    then %1$I.booking_meets_required_service_groups(p_booking_id,p_groups)
    else %1$I.booking_meets_required_services(p_booking_id,p_required_service_ids,p_match_mode)
    end;
  $body$;
 $ddl$,s);

 -- Both amount gates use stored prices, never member or desk input at redemption.
 for f,item_from in select * from (values
  ('booking_meets_activity_usage(uuid,uuid,uuid[],text,jsonb,text,integer,uuid[],integer,integer)',format('from %I.booking_items bi where bi.booking_id=b.id',s)),
  ('booking_ticket_meets_amount(uuid,uuid,text,text)',format('from %I.booking_items bi where bi.booking_id=b.id',s))
 ) pairs loop
  target:=format('%I.%s',s,f)::regprocedure;
  select pg_get_functiondef(target) into strict d;
  if position(format('%I.booking_benefit_items(b.id)',s) in d)=0 then
   d:=platform_private.booking_roster_replace_once(d,item_from,
    format('from %I.booking_benefit_items(b.id) bi where true',s));
   execute d;
  end if;
 end loop;
 -- Release incompatible pending selections at the next settlement, rather
 -- than silently spending them or bulk-editing existing merchant data.
 target:=format('%I.complete_booking_with_benefits_request(uuid,timestamptz,text,text)',s)::regprocedure;
 select pg_get_functiondef(target) into strict d;
 item_from:=format('perform %I.reconcile_booking_ticket_services(p_booking_id);',s);
 if position(item_from in d)=0 then
  f:=substring(d from $pattern$select[[:space:]]+array_agg[(]id order by benefit_ref[)]$pattern$);
  if f is null then raise exception 'BOOKING_PRIMARY_BENEFIT_COMPLETION_CONTRACT';end if;
  d:=platform_private.booking_roster_replace_once(d,f,item_from||E'\n  '||f);
  execute d;
 end if;

 execute format('drop trigger if exists booking_benefits_primary_service_guard on %I.booking_benefit_selections',s);
 execute format('create trigger booking_benefits_primary_service_guard before insert or update of status on %1$I.booking_benefit_selections
   for each row execute function %1$I.guard_booking_primary_benefit_selection()',s);
 foreach f in array array['booking_benefit_primary(uuid)','booking_benefit_items(uuid)','booking_benefit_in_scope(uuid)','guard_booking_primary_benefit_selection()',
  'booking_meets_required_services(uuid,uuid[],text,jsonb)'] loop
  execute format('revoke all on function %I.%s from public,anon,authenticated',s,f);
  execute format('grant execute on function %I.%s to service_role',s,f);
 end loop;
end $migration$;
revoke all on function platform_private.install_booking_primary_benefit_scope(text) from public,anon,authenticated,service_role;

-- Add behavior for both the existing runtime and later provisioned merchants.
do $install$
declare s text;
begin
 perform platform_private.install_booking_primary_benefit_scope('public');
 for s in select t.runtime_schema from platform_private.tenants t
   where t.runtime_schema is not null order by t.runtime_schema loop
   perform platform_private.install_booking_primary_benefit_scope(s);
 end loop;
end $install$;
alter function public.platform_provision_business(uuid) rename to platform_provision_business_before_primary_benefits;
revoke all on function public.platform_provision_business_before_primary_benefits(uuid) from public,anon,authenticated,service_role;
create function public.platform_provision_business(p_tenant_id uuid)
returns void language plpgsql security definer set search_path='' as $f$
declare s text;
begin
 perform public.platform_provision_business_before_primary_benefits(p_tenant_id);
 select runtime_schema into strict s from platform_private.tenants where id=p_tenant_id;
 perform platform_private.install_booking_primary_benefit_scope(s);
end $f$;
revoke all on function public.platform_provision_business(uuid) from public,anon,authenticated;
grant execute on function public.platform_provision_business(uuid) to service_role;
notify pgrst,'reload schema';

-- The lock is only shared by member submission and changes to the effective
-- individual suspension. It does not alter management or front-desk capacity.
create function platform_private.member_booking_suspension_lock(p_tenant uuid,p_technician uuid)
returns void language sql volatile set search_path='' as $fn$
 select pg_advisory_xact_lock(hashtextextended('member-booking-suspension:'||p_tenant::text||':'||p_technician::text,0));
$fn$;

create function platform_private.member_booking_suspension_changed()
returns trigger language plpgsql security definer set search_path='' as $fn$
declare old_tenant uuid; old_tech uuid; new_tenant uuid; new_tech uuid; k record; s text;
begin
 if tg_op<>'INSERT' and old.status='suspended' and old.reapply_allowed is false and old.technician_id is not null then
  old_tenant:=old.tenant_id; old_tech:=old.technician_id;
 end if;
 if tg_op<>'DELETE' and new.status='suspended' and new.reapply_allowed is false and new.technician_id is not null then
  new_tenant:=new.tenant_id; new_tech:=new.technician_id;
 end if;
 if (old_tenant,old_tech) is not distinct from (new_tenant,new_tech) then return null;end if;
 for k in select distinct x.tenant,x.tech from (values (old_tenant,old_tech),(new_tenant,new_tech)) x(tenant,tech)
  where x.tenant is not null order by x.tenant,x.tech
 loop
  perform platform_private.member_booking_suspension_lock(k.tenant,k.tech);
 end loop;
 for k in select distinct x.tenant from (values (old_tenant),(new_tenant)) x(tenant) where x.tenant is not null
 loop
  select runtime_schema into s from platform_private.tenants
  where id=k.tenant and runtime_schema=('business_'||replace(k.tenant::text,'-',''));
  if s is not null then
   execute format('select %I.emit_realtime_invalidation($1,$2)',s)
     using array['member','admin']::text[],'booking.technician.availability.changed'::text;
  end if;
 end loop;
 return null;
end
$fn$;

create trigger member_booking_technician_suspension_revision
after insert or update of status,reapply_allowed,technician_id,tenant_id or delete
on platform_private.technician_applications
for each row execute function platform_private.member_booking_suspension_changed();

-- Use persisted assignments, including the single-booking legacy header
-- when it is not represented by a participant reservation. Ignore onsite.
create function platform_private.member_booking_assignment_snapshot(p_tenant uuid,p_schema text,p_booking uuid,p_member uuid)
returns jsonb language plpgsql volatile set search_path='' as $fn$
declare items jsonb;
begin
 if p_schema is distinct from ('business_'||replace(p_tenant::text,'-','')) then
  raise exception 'PLATFORM_INVALID_BUSINESS_SCHEMA';end if;
 execute format($sql$
  with owned as (
   select id,technician_id,start_at,end_at from %1$I.bookings where id=$1 and member_id=$2
  ), reservations as (
   select r.technician_id,r.start_at,r.end_at from owned b join %1$I.booking_participant_reservations r
     on r.booking_id=b.id where r.is_active and r.technician_id is not null
  ), assignments as (
   select * from reservations
   union all select coalesce(o.technician_id,case when c.require_primary_technician then c.primary_technician_id end),
     o.start_at,o.end_at from owned o left join %1$I.booking_settings c on c.id=1
     where not exists(select 1 from reservations)
      and (o.technician_id is not null or (c.require_primary_technician and c.primary_technician_id is not null))
  )
  select coalesce(jsonb_agg(jsonb_build_object('id',technician_id,'start',start_at,'end',end_at)),'[]'::jsonb)
   from assignments
 $sql$,p_schema) into items using p_booking,p_member;
 return items;
end
$fn$;

create function platform_private.assert_member_booking_technicians_available(
 p_tenant uuid,p_schema text,p_booking uuid,p_member uuid,p_previous jsonb default '[]'::jsonb)
returns void language plpgsql volatile set search_path='' as $fn$
declare affected uuid[]; tid uuid;
begin
 select coalesce(array_agg(distinct id order by id),'{}'::uuid[]) into affected
 from (
  select (r->>'id')::uuid id
  from jsonb_array_elements(platform_private.member_booking_assignment_snapshot(p_tenant,p_schema,p_booking,p_member)) r
  where not exists (
   select 1 from jsonb_array_elements(p_previous) old
   where old->>'id'=r->>'id' and (r->>'start')::timestamp >= (old->>'start')::timestamp
    and (r->>'end')::timestamp <= (old->>'end')::timestamp
  )
 ) changed;
 if cardinality(affected)=0 then return;end if;
 if current_setting('transaction_isolation')<>'read committed' then
  raise exception 'BOOKING_TECHNICIAN_UNAVAILABLE' using errcode='40001';end if;
 foreach tid in array affected loop
  perform platform_private.member_booking_suspension_lock(p_tenant,tid);
 end loop;
 -- Volatile statement sees a concurrent suspension committed while we waited.
 if exists(select 1 from unnest(affected) as a(id)
  where platform_private.member_booking_technician_suspended(p_tenant,a.id))
 then raise exception 'BOOKING_TECHNICIAN_UNAVAILABLE';end if;
end
$fn$;

revoke all on function platform_private.member_booking_suspension_lock(uuid,uuid),
 platform_private.member_booking_suspension_changed(),
 platform_private.member_booking_assignment_snapshot(uuid,text,uuid,uuid),
 platform_private.assert_member_booking_technicians_available(uuid,text,uuid,uuid,jsonb)
 from public,anon,authenticated,service_role;

-- The four member-only reminder contracts are the common entry points for
-- non-roster, single-roster and group booking. Preserve their ownership,
-- conflict, benefits, and reminder handling. A rejected final guard rolls
-- back the booking, benefits, and any transactionally enqueued messages.
create function platform_private.install_member_booking_suspension_guard(p_tenant uuid,p_schema text)
returns void language plpgsql security definer set search_path='' as $fn$
declare sig text; d text; before_write text; guard_stmt text; prior_guard text; args text; declaration text;
begin
 if p_schema is distinct from ('business_'||replace(p_tenant::text,'-','')) or not exists(
  select 1 from platform_private.tenants where id=p_tenant and runtime_schema=p_schema
 ) then raise exception 'PLATFORM_INVALID_BUSINESS_SCHEMA';end if;
 foreach sig in array array[
  'create_booking_bundle_with_benefits_reminder(text,uuid,date,time,jsonb,text,jsonb,boolean,time)',
  'update_booking_bundle_with_benefits_reminder(uuid,timestamptz,text,text,uuid,date,time,jsonb,text,jsonb,boolean,time)',
  'create_group_booking_with_benefits_reminder_v2(text,uuid,date,time,jsonb,text,text,text,text,text,jsonb,boolean,time)',
  'update_group_booking_with_benefits_reminder_v2(uuid,timestamptz,text,text,uuid,date,time,jsonb,text,text,text,text,text,jsonb,boolean,time)'
 ] loop
  d:=pg_get_functiondef((format('%I.%s',p_schema,sig))::regprocedure);
  if position('platform_private.assert_member_booking_technicians_available(' in d)>0 then continue;end if;
  args:=format('%L::uuid,%L,v_booking.id,p_member_id',p_tenant,p_schema);
  guard_stmt:=format('  perform platform_private.assert_member_booking_technicians_available(%s);',args);
  if left(sig,7)='update_' then
   before_write:='  v_booking := '||format('%I.',p_schema)||case when sig like 'update_group%'
    then 'update_group_booking_with_benefits_request_v2(' else 'update_booking_bundle_with_benefits_request(' end;
   -- Older pricing adapters add logic immediately after uppercase BEGIN.
   -- Attach to the typed local row, not to the spelling or body layout.
   declaration:=format('  v_booking %I.bookings;',p_schema);
   d:=platform_private.booking_roster_replace_once(d,declaration,declaration||E'\n  member_previous_assignments jsonb;');
   prior_guard:=format(
     '  perform b.id from %I.bookings b where b.id=p_booking_id and b.member_id=p_member_id for update;',p_schema);
   prior_guard:=prior_guard||E'\n'||format(
     '  member_previous_assignments:=platform_private.member_booking_assignment_snapshot(%L::uuid,%L,p_booking_id,p_member_id);',
     p_tenant,p_schema);
   d:=platform_private.booking_roster_replace_once(d,before_write,prior_guard||E'\n'||before_write);
   guard_stmt:=format('  perform platform_private.assert_member_booking_technicians_available(%s,member_previous_assignments);',args);
  end if;
  d:=platform_private.booking_roster_replace_once(d,'  if p_reminder_enabled and (',guard_stmt||E'\n  if p_reminder_enabled and (');
  execute d;
 end loop;
end
$fn$;
revoke all on function platform_private.install_member_booking_suspension_guard(uuid,text)
 from public,anon,authenticated,service_role;

do $install$
declare t record;
begin
 for t in select id,runtime_schema from platform_private.tenants where runtime_schema is not null loop
  perform platform_private.install_member_booking_suspension_guard(t.id,t.runtime_schema);
 end loop;
end
$install$;

alter function public.platform_provision_business(uuid) rename to platform_provision_before_member_tech_suspension;
revoke all on function public.platform_provision_before_member_tech_suspension(uuid) from public,anon,authenticated,service_role;
create function public.platform_provision_business(p_tenant_id uuid)
returns void language plpgsql security definer set search_path='' as $fn$
declare s text;
begin
 perform public.platform_provision_before_member_tech_suspension(p_tenant_id);
 select runtime_schema into strict s from platform_private.tenants where id=p_tenant_id;
 perform platform_private.install_member_booking_suspension_guard(p_tenant_id,s);
end
$fn$;
revoke all on function public.platform_provision_business(uuid) from public,anon,authenticated;
grant execute on function public.platform_provision_business(uuid) to service_role;
notify pgrst,'reload schema';

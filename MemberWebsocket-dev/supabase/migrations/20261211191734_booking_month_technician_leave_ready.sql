-- A confirmed no-leave month is explicit, not inferred from an empty vacation
-- array or a working-hours save. Scope it to a single active schedule generation.
create table platform_private.technician_no_leave_months (
 schedule_id uuid not null references platform_private.technician_schedules(id) on delete cascade,
 month_start date not null check (isfinite(month_start) and extract(day from month_start)=1),
 primary key (schedule_id,month_start)
);
alter table platform_private.technician_no_leave_months enable row level security;
revoke all on platform_private.technician_no_leave_months from public,anon,authenticated;
grant select,insert,delete on platform_private.technician_no_leave_months to service_role;

-- Once real leave is added, it replaces (rather than coexists with) a
-- no-leave affirmation. Later removal cannot revive a stale affirmation.
create function platform_private.clear_no_leave_month_on_vacation() returns trigger
language plpgsql security invoker set search_path='' as $f$
begin
 if new.archived_at is null then
  delete from platform_private.technician_no_leave_months m
   using platform_private.technician_schedules h
   where m.schedule_id=h.id and h.tenant_id=new.tenant_id and h.technician_id=new.technician_id
     and h.archived_at is null and m.month_start<=new.end_date
     and (m.month_start+interval '1 month')::date>new.start_date;
 end if;
 return new;
end $f$;
revoke all on function platform_private.clear_no_leave_month_on_vacation() from public,anon,authenticated;
create trigger technician_vacation_clears_no_leave_month
 after insert or update of start_date,end_date,archived_at on platform_private.technician_vacations
 for each row execute function platform_private.clear_no_leave_month_on_vacation();

create function platform_private.booking_technician_leave_month_ready(
 tid uuid,s text,requested_date date
) returns boolean language plpgsql stable security invoker set search_path='' as $f$
declare first_day date:=date_trunc('month',requested_date::timestamp)::date; next_month date; ready boolean;
begin
 if first_day<=date_trunc('month',statement_timestamp() at time zone 'Asia/Taipei')::date then return true;end if;
 if s is distinct from ('business_'||replace(tid::text,'-','')) then return false;end if;
 next_month:=(first_day+interval '1 month')::date;
 execute format($q$
  select exists(
   select 1 from %I.booking_technicians k
    join platform_private.technician_schedules h on h.tenant_id=$1 and h.technician_id=k.id and h.archived_at is null
   where k.is_active and to_jsonb(k)->>'removed_at' is null
    and not platform_private.member_booking_technician_suspended($1,k.id)
    and (exists(select 1 from platform_private.technician_vacations v where v.tenant_id=$1 and v.technician_id=k.id
      and v.archived_at is null and v.start_date<$3 and v.end_date>=$2)
     or exists(select 1 from platform_private.technician_no_leave_months m
      where m.schedule_id=h.id and m.month_start=$2))
  )
 $q$,s) into ready using tid,first_day,next_month;
 return ready;
end $f$;
revoke all on function platform_private.booking_technician_leave_month_ready(uuid,text,date) from public,anon,authenticated,service_role;

-- The existing, service-only calendar calls this in the same snapshot as
-- day availability. Legacy merchants retain the existing projection.
do $patch$
declare d text;
begin
 d:=pg_get_functiondef('public.platform_member_booking_technician_closed_dates(uuid,date,date)'::regprocedure);
 d:=platform_private.booking_roster_replace_once(d,
  '''rosterHours'',summary,''hoursByDate'',day_hours);',
  '''rosterHours'',summary,''hoursByDate'',day_hours,''technicianLeaveMonthReady'',platform_private.booking_technician_leave_month_ready(p_tenant_id,s,p_start_date));');
 execute d;
end $patch$;
notify pgrst,'reload schema';

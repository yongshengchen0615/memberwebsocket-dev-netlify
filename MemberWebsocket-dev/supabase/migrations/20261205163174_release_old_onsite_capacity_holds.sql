-- Release only future provisional roster holds, not booking records.
-- Roster persistence used to populate an active reservation even when no
-- technician was selected. In all explicit writers, an actual assignment
-- is recorded on the participant (or the booking header in legacy flows).
do $release$
declare t record;
begin
 for t in
  select id,runtime_schema from platform_private.tenants
   where runtime_schema='business_'||replace(id::text,'-','')
     and to_regclass(format('%I.booking_participant_reservations',runtime_schema)) is not null
     and to_regclass(format('%I.booking_participants',runtime_schema)) is not null
     and exists(select 1 from information_schema.columns
      where table_schema=runtime_schema and table_name='bookings' and column_name='roster_civil_date')
   order by id
 loop
  execute format($sql$
   update %1$I.booking_participant_reservations r set is_active=false
   from %1$I.booking_participants p join %1$I.bookings b on b.id=p.booking_id
   where r.is_active and r.participant_id=p.id and r.booking_id=b.id
     and b.roster_civil_date and b.member_id is not null
     and b.status in ('pending','confirmed')
     and b.start_at>timezone('Asia/Taipei',statement_timestamp())
     and p.technician_id is null and b.technician_id is distinct from r.technician_id
  $sql$,t.runtime_schema);
 end loop;
end $release$;

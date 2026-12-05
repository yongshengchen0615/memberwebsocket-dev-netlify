-- Render the member-entered identity rather than the LINE profile nickname.
-- For a delegated booking, the ordinary member-source contact belongs to
-- the organizer; use the service recipient's profile instead. An explicit
-- custom booking contact still wins. Do not project a phone or change routing.
create or replace function platform_private.technician_booking_card_projection(
 p_tenant_id uuid,p_booking_id uuid,p_kind text,p_anchor text
) returns table(event_key text,recipient text,messaging_channel_id text,revision integer,card jsonb)
language plpgsql stable security definer set search_path='' as $f$
declare s text;
begin
 if p_kind is null or p_kind not in ('confirmed','cancelled') or coalesce(p_anchor,'') !~ '^[0-9]{1,18}$'
  or (p_kind='cancelled' and p_anchor<>'0') then return;end if;
 select t.runtime_schema into s from platform_private.tenants t
 join platform_private.admin_qualifications q on q.applicant_line_user_id=t.owner_line_user_id and q.status='approved'
 where t.id=p_tenant_id and t.status='active' and (t.expires_at is null or t.expires_at>clock_timestamp())
  and t.features->>'booking'='true' and t.features->>'technician' is distinct from 'false';
 if s is null or s !~ '^business_[0-9a-f]{32}$' then return;end if;
 if not exists(select 1 from platform_private.technician_routes r
   where r.tenant_id=p_tenant_id and r.config->>'enabled'='true' and r.envelope is not null) then return;end if;
 return query execute format($query$
 with booking_row as (
   select b.id,b.technician_id,b.party_size,b.start_at,b.end_at,b.member_note,b.cancelled_at,
     case
       when contact.surname is not null and (b.service_recipient_member_id is null or b.contact_source='custom')
       then contact.surname || case coalesce(b.contact_salutation,
          case when contact.surname=contact.member_surname then m.salutation end)
         when 'mr' then '先生' when 'ms' then '小姐' else '' end
       when contact.member_surname is not null
       then contact.member_surname || case m.salutation when 'mr' then '先生' when 'ms' then '小姐' else '' end
       else '會員'
     end booking_name
    from %1$I.bookings b left join %1$I.members m on m.id=coalesce(b.service_recipient_member_id,b.member_id)
    cross join lateral (select nullif(btrim(b.contact_surname),'') surname,
      nullif(btrim(m.surname),'') member_surname) contact
    where b.id=$1 and b.status=$3 and b.start_at is not null and b.end_at is not null
      and not exists(select 1 from %1$I.members x where x.id in(b.member_id,b.service_recipient_member_id)
        and x.is_test_account is true)
      and (
       ($3='confirmed' and exists (
        select 1 from %1$I.booking_audit_events e
         where e.id=$4::bigint and e.target_type='booking' and e.target_id=b.id::text
           and e.actor_role='frontdesk' and e.action='BOOKING_CONFIRMED' and e.result='success'
           and e.actor_line_user_id=b.confirmed_by
           and e.id=(select max(latest.id) from %1$I.booking_audit_events latest
             where latest.target_type='booking' and latest.target_id=b.id::text and latest.action='BOOKING_CONFIRMED')))
       or ($3='cancelled' and b.cancelled_at is not null and b.cancellation_decision='approved'
        and b.cancellation_source_status='confirmed' and b.cancellation_requested_at is not null
        and exists(select 1 from %1$I.members requester where requester.id=b.member_id
          and requester.line_user_id=b.cancellation_requested_by)))
 ), assignments as (
   select r.technician_id,r.participant_id,r.start_at,r.end_at
    from %1$I.booking_participant_reservations r join booking_row b on b.id=r.booking_id
    where (r.is_active or $3='cancelled')
   union all
   select b.technician_id,null::uuid,b.start_at,b.end_at
    from booking_row b where b.party_size=1 and b.technician_id is not null
      and not exists(select 1 from %1$I.booking_participant_reservations r
        where r.booking_id=b.id and (r.is_active or $3='cancelled'))
 ), rendered as (
   select x.*,k.name technician_name,
     to_char(x.start_at,'YYYY-MM-DD HH24:MI') slot_start,to_char(x.end_at,'YYYY-MM-DD HH24:MI') slot_end,
     coalesce(own.items,legacy.items,'[]'::jsonb) items,coalesce(p.member_note,case when b.party_size=1 then b.member_note end,'') note
   from assignments x cross join booking_row b
   join %1$I.booking_technicians k on k.id=x.technician_id
   left join %1$I.booking_participants p on p.booking_id=b.id and
     (p.id=x.participant_id or (x.participant_id is null and b.party_size=1 and p.position=1))
   left join lateral(
     select jsonb_agg(left(i.service_title,100)||case when i.quantity>1 then ' ×'||i.quantity else '' end order by i.created_at,i.id) items
     from %1$I.booking_participant_items i where i.participant_id=p.id
       and i.service_id is distinct from '00000000-0000-4000-8000-000000000010'::uuid
   ) own on true
   left join lateral(
     select jsonb_agg(left(i.service_title,100)||case when i.quantity>1 then ' ×'||i.quantity else '' end order by i.created_at,i.id) items
     from %1$I.booking_items i where b.party_size=1 and own.items is null and i.booking_id=b.id
       and i.service_id is distinct from '00000000-0000-4000-8000-000000000010'::uuid
   ) legacy on true
   where x.start_at is not null and x.end_at>x.start_at
 )
 select 'technician-v2:'||$3||':'||$4||':'||md5(concat_ws(':',$1,x.technician_id,x.participant_id,
      a.id,a.version,r.config->>'revision',x.slot_start,x.slot_end,b.cancelled_at)),
   a.line_user_id,r.messaging_channel_id,(r.config->>'revision')::integer,
   jsonb_build_object('kind',$3,'startAt',x.slot_start,'endAt',x.slot_end,'bookingName',left(b.booking_name,80),
     'items',x.items,'note',left(x.note,500),'coworkers',coalesce((
        select jsonb_agg(jsonb_build_object('name',left(y.technician_name,80),'items',y.items,
          'startAt',y.slot_start,'endAt',y.slot_end) order by y.technician_name,y.technician_id)
        from rendered y where y.technician_id<>x.technician_id),'[]'::jsonb))
 from rendered x cross join booking_row b
 join %1$I.booking_technicians k on k.id=x.technician_id and k.is_active
 join platform_private.technician_applications a on a.tenant_id=$2 and a.technician_id=k.id and a.status='approved'
 join platform_private.technician_routes r on r.tenant_id=a.tenant_id and r.config->>'enabled'='true' and r.envelope is not null
 where a.line_user_id ~ '^U[0-9a-f]{32}$' and a.login_channel_id=r.config->>'loginChannelId'
   and a.proof_channel_id=r.messaging_channel_id and to_jsonb(a.proof_revision)=r.config->'identityRevision'
   and x.start_at>timezone('Asia/Taipei',clock_timestamp())
 $query$,s) using p_booking_id,p_tenant_id,p_kind,p_anchor;
end $f$;

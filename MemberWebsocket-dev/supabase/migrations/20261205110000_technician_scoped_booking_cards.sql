-- Only a genuine frontdesk confirmation and a completed member-origin
-- cancellation can produce the new technician notification. The outbox
-- holds an opaque event/recipient, not contact data or a frozen private note.
create function platform_private.technician_booking_card_projection(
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
     coalesce(case when nullif(btrim(b.contact_surname),'') is not null then btrim(b.contact_surname)||
        case b.contact_salutation when 'mr' then '先生' when 'ms' then '小姐' else '' end end,
       nullif(btrim(m.display_name),''),'會員') booking_name
    from %1$I.bookings b left join %1$I.members m on m.id=coalesce(b.service_recipient_member_id,b.member_id)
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

create or replace function platform_private.enqueue_technician_booking_notice()
returns trigger language plpgsql security definer set search_path='' as $f$
declare tid uuid; bid uuid; kind text; anchor text;
begin
 if TG_TABLE_SCHEMA !~ '^business_[0-9a-f]{32}$' then return null;end if;
 if TG_TABLE_NAME='booking_audit_events' then
   if NEW.target_type is distinct from 'booking' or NEW.actor_role is distinct from 'frontdesk'
    or NEW.action is distinct from 'BOOKING_CONFIRMED' or NEW.result is distinct from 'success'
    or coalesce(NEW.target_id,'') !~ '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$'
   then return null;end if;
   bid:=NEW.target_id::uuid;kind:='confirmed';anchor:=NEW.id::text;
 elsif TG_TABLE_NAME='bookings' and TG_OP='UPDATE' then
   if NEW.status is distinct from 'cancelled' or OLD.status is distinct from 'confirmed'
    or NEW.cancellation_decision is distinct from 'approved' or NEW.cancellation_requested_by is null
   then return null;end if;
   bid:=NEW.id;kind:='cancelled';anchor:='0';
 else return null;end if;
 select t.id into tid from platform_private.tenants t where t.runtime_schema=TG_TABLE_SCHEMA;
 if tid is null then return null;end if;
 execute format('insert into %I.notice_outbox(booking_id,event_key,channel,recipient,message_text)
   select $1,x.event_key,''technician'',x.recipient,''技師預約狀態通知''
    from platform_private.technician_booking_card_projection($2,$1,$3,$4) x
   on conflict(event_key,channel,recipient) do nothing',TG_TABLE_SCHEMA) using bid,tid,kind,anchor;
 return null;
end $f$;

create function platform_private.install_technician_card_events(s text)
returns void language plpgsql security definer set search_path='' as $f$
begin
 if s !~ '^business_[0-9a-f]{32}$' or not exists(select 1 from platform_private.tenants t where t.runtime_schema=s)
 then raise exception 'TECHNICIAN_NOTICE_SCOPE_INVALID';end if;
 execute format('drop trigger if exists zz_enqueue_technician_booking_notice on %I.booking_participant_reservations',s);
 execute format('drop trigger if exists zz_enqueue_technician_booking_notice on %I.bookings',s);
 execute format('create constraint trigger zz_enqueue_technician_booking_notice after update of status on %I.bookings
   deferrable initially deferred for each row when (old.status = ''confirmed'' and new.status = ''cancelled'')
   execute function platform_private.enqueue_technician_booking_notice()',s);
 execute format('drop trigger if exists zz_enqueue_technician_frontdesk_confirmed on %I.booking_audit_events',s);
 execute format('create constraint trigger zz_enqueue_technician_frontdesk_confirmed after insert on %I.booking_audit_events
   deferrable initially deferred for each row when (new.actor_role = ''frontdesk'' and new.action = ''BOOKING_CONFIRMED'')
   execute function platform_private.enqueue_technician_booking_notice()',s);
end $f$;
create function platform_private.provision_technician_card_events()
returns trigger language plpgsql security definer set search_path='' as $f$
begin
 perform platform_private.install_technician_card_events(NEW.runtime_schema);
 return null;
end $f$;
-- Runs after the existing notice table installers; does not alter channels.
create trigger zzz_provision_technician_card_events after update of runtime_schema on platform_private.tenants for each row
 when (new.runtime_schema is not null and old.runtime_schema is distinct from new.runtime_schema)
 execute function platform_private.provision_technician_card_events();

do $install$
declare s text;
begin
 for s in select runtime_schema from platform_private.tenants where runtime_schema is not null loop
   perform platform_private.install_technician_card_events(s);
 end loop;
end $install$;

create or replace function public.platform_technician_booking_delivery(p_tenant_id uuid,p_id uuid,p_attempt integer)
returns jsonb language plpgsql security definer set search_path='' as $f$
declare s text;bid uuid;job_key text;job_recipient text;receiver record;credentials jsonb;
begin
 select t.runtime_schema into s from platform_private.tenants t where t.id=p_tenant_id;
 if s is null or s !~ '^business_[0-9a-f]{32}$' then return null;end if;
 execute format('select o.booking_id,o.event_key,o.recipient from %I.notice_outbox o
  where o.id=$1 and o.channel=''technician'' and o.status=''sending'' and o.attempt_count=$2',s)
 into bid,job_key,job_recipient using p_id,p_attempt;
 -- Old unproven confirmations are never republished with identifying data.
 if bid is null or coalesce(job_key,'') !~ '^technician-v2:(confirmed|cancelled):[0-9]{1,18}:[a-f0-9]{32}$'
 then return null;end if;
 select * into receiver from platform_private.technician_booking_card_projection(p_tenant_id,bid,
  split_part(job_key,':',2),split_part(job_key,':',3)) v where v.event_key=job_key and v.recipient=job_recipient;
 if not found then return null;end if;
 credentials:=public.platform_technician_credentials(p_tenant_id,receiver.messaging_channel_id,receiver.revision);
 if credentials->'envelope' is null then return null;end if;
 return jsonb_build_object('recipientId',receiver.recipient,'card',receiver.card,'envelope',credentials->'envelope');
end $f$;
revoke all on function platform_private.technician_booking_card_projection(uuid,uuid,text,text),
 platform_private.install_technician_card_events(text),platform_private.provision_technician_card_events()
 from public,anon,authenticated,service_role;
notify pgrst,'reload schema';

-- Treat NULL as no expiry in the confirmation notice projection, like the technician portal.
create or replace function platform_private.technician_notice_projection(p_tenant_id uuid,p_booking_id uuid)
returns table(event_key text,recipient text,messaging_channel_id text,revision integer,start_at text,end_at text)
language plpgsql stable security definer set search_path='' as $fn$
declare s text;
begin
 select t.runtime_schema into s from platform_private.tenants t
 join platform_private.admin_qualifications q on q.applicant_line_user_id=t.owner_line_user_id and q.status='approved'
 where t.id=p_tenant_id and t.status='active' and (t.expires_at is null or t.expires_at>clock_timestamp())
   and t.features->>'booking'='true';
 if s is null or s !~ '^business_[0-9a-f]{32}$' then return; end if;
 if not exists(select 1 from platform_private.technician_routes r
      where r.tenant_id=p_tenant_id and r.config->>'enabled'='true' and r.envelope is not null) then return;end if;
 return query execute format($sql$
 with current_booking as (
   select b.id,b.technician_id,b.party_size,b.start_at,b.end_at
   from %1$I.bookings b
   where b.id=$1 and b.status='confirmed' and b.start_at is not null and b.end_at is not null
     and not exists(select 1 from %1$I.members m where m.id in (b.member_id,b.service_recipient_member_id)
       and m.is_test_account is true)
 ), assignments as (
   select p.technician_id,p.start_at,p.end_at
   from %1$I.booking_participant_reservations p join current_booking b on b.id=p.booking_id
   where p.is_active and p.start_at is not null and p.end_at is not null
   union
   select b.technician_id,b.start_at,b.end_at from current_booking b
   where b.party_size=1 and b.technician_id is not null and not exists(
     select 1 from %1$I.booking_participant_reservations p where p.booking_id=b.id and p.is_active)
 )
 select 'technician:'||$1::text||':'||md5(concat_ws(':',x.technician_id,a.id,a.version,
     r.config->>'revision',extract(epoch from x.start_at),extract(epoch from x.end_at))),
   a.line_user_id,r.messaging_channel_id,(r.config->>'revision')::integer,
   to_char(x.start_at,'YYYY-MM-DD HH24:MI'),to_char(x.end_at,'YYYY-MM-DD HH24:MI')
 from assignments x join %1$I.booking_technicians k on k.id=x.technician_id and k.is_active
 join platform_private.technician_applications a on a.tenant_id=$2 and a.technician_id=k.id and a.status='approved'
 join platform_private.technician_routes r on r.tenant_id=a.tenant_id and r.config->>'enabled'='true' and r.envelope is not null
 where a.line_user_id ~ '^U[0-9a-f]{32}$' and a.login_channel_id=r.config->>'loginChannelId'
   and a.proof_channel_id=r.messaging_channel_id and to_jsonb(a.proof_revision)=r.config->'identityRevision'
   and x.start_at>timezone('Asia/Taipei', clock_timestamp()) and x.end_at>x.start_at
 $sql$,s) using p_booking_id,p_tenant_id;
end $fn$;
revoke all on function platform_private.technician_notice_projection(uuid,uuid) from public,anon,authenticated,service_role;

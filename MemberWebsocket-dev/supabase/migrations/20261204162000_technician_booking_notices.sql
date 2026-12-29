-- One tenant-local outbox and the existing lease/retry scheduler. Only the
-- scoped official account of the assigned, currently approved technician may
-- receive a confirmed appointment time; no member profile fields are selected.
create function platform_private.technician_notice_projection(p_tenant_id uuid,p_booking_id uuid)
returns table(event_key text,recipient text,messaging_channel_id text,revision integer,start_at text,end_at text)
language plpgsql stable security definer set search_path='' as $fn$
declare s text;
begin
 select t.runtime_schema into s from platform_private.tenants t
 join platform_private.admin_qualifications q on q.applicant_line_user_id=t.owner_line_user_id and q.status='approved'
 where t.id=p_tenant_id and t.status='active' and t.expires_at>clock_timestamp()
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

create function platform_private.enqueue_technician_booking_notice()
returns trigger language plpgsql security definer set search_path='' as $fn$
declare tid uuid; b uuid;
begin
 if TG_TABLE_NAME='bookings' then
   if NEW.status<>'confirmed' then return null; end if;
   if TG_OP='UPDATE' and
     row(NEW.status,NEW.technician_id,NEW.start_at,NEW.end_at,NEW.party_size)
       is not distinct from row(OLD.status,OLD.technician_id,OLD.start_at,OLD.end_at,OLD.party_size)
   then return null;end if;
   b:=NEW.id;
 else
   if not NEW.is_active then return null;end if;
   if TG_OP='UPDATE' and
     row(NEW.is_active,NEW.technician_id,NEW.start_at,NEW.end_at,NEW.booking_id)
       is not distinct from row(OLD.is_active,OLD.technician_id,OLD.start_at,OLD.end_at,OLD.booking_id)
   then return null;end if;
   b:=NEW.booking_id;
 end if;
 if TG_TABLE_SCHEMA !~ '^business_[0-9a-f]{32}$' then return null;end if;
 select t.id into tid from platform_private.tenants t where t.runtime_schema=TG_TABLE_SCHEMA;
 if tid is null then return null;end if;
 -- Deferred because the parent and child reservation rows can be written in
 -- either order. The unique key makes their repeated attempts harmless.
 execute format('insert into %I.notice_outbox(booking_id,event_key,channel,recipient,message_text)
   select $1,p.event_key,''technician'',p.recipient,''技師預約已確認''
   from platform_private.technician_notice_projection($2,$1) p
   on conflict (event_key,channel,recipient) do nothing',TG_TABLE_SCHEMA) using b,tid;
 return null;
end $fn$;
revoke all on function platform_private.enqueue_technician_booking_notice() from public,anon,authenticated,service_role;

create function platform_private.install_technician_booking_notices(s text)
returns void language plpgsql security definer set search_path='' as $fn$
begin
 if s !~ '^business_[0-9a-f]{32}$' or
   not exists(select 1 from platform_private.tenants where runtime_schema=s)
 then raise exception 'TECHNICIAN_NOTICE_SCOPE_INVALID';end if;
 execute format('alter table %I.notice_outbox drop constraint if exists notice_outbox_channel_check',s);
 -- The old validated check already enforced a subset of this new check.
 execute format('alter table %I.notice_outbox add constraint notice_outbox_channel_check
   check(channel in (''admin'',''member'',''frontdesk'',''technician'')) not valid',s);
 execute format('drop trigger if exists zz_enqueue_technician_booking_notice on %I.bookings',s);
 execute format('create constraint trigger zz_enqueue_technician_booking_notice after insert or update
   on %I.bookings deferrable initially deferred for each row
   execute function platform_private.enqueue_technician_booking_notice()',s);
 execute format('drop trigger if exists zz_enqueue_technician_booking_notice on %I.booking_participant_reservations',s);
 execute format('create constraint trigger zz_enqueue_technician_booking_notice after insert or update
   on %I.booking_participant_reservations deferrable initially deferred for each row
   execute function platform_private.enqueue_technician_booking_notice()',s);
end $fn$;
revoke all on function platform_private.install_technician_booking_notices(text) from public,anon,authenticated,service_role;

create function platform_private.provision_technician_booking_notices()
returns trigger language plpgsql security definer set search_path='' as $fn$
begin
 perform platform_private.install_technician_booking_notices(NEW.runtime_schema);
 return null;
end $fn$;
revoke all on function platform_private.provision_technician_booking_notices() from public,anon,authenticated,service_role;
create trigger provision_technician_booking_notices after update of runtime_schema on platform_private.tenants for each row
 when (new.runtime_schema is not null and old.runtime_schema is distinct from new.runtime_schema)
 execute function platform_private.provision_technician_booking_notices();

do $install$
declare s text;
begin
 for s in select runtime_schema from platform_private.tenants where runtime_schema is not null loop
  perform platform_private.install_technician_booking_notices(s);
 end loop;
end $install$;

create function public.platform_technician_booking_delivery(p_tenant_id uuid,p_id uuid,p_attempt integer)
returns jsonb language plpgsql security definer set search_path='' as $fn$
declare s text; bid uuid; lookup_key text; lookup_recipient text; receiver record; credentials jsonb;
begin
 select t.runtime_schema into s from platform_private.tenants t where t.id=p_tenant_id;
 if s is null or s !~ '^business_[0-9a-f]{32}$' then return null;end if;
 execute format('select o.booking_id,o.event_key,o.recipient from %I.notice_outbox o
  where o.id=$1 and o.channel=''technician'' and o.status=''sending'' and o.attempt_count=$2',s)
 into bid,lookup_key,lookup_recipient using p_id,p_attempt;
 if bid is null then return null;end if;
 select p.* into receiver from platform_private.technician_notice_projection(p_tenant_id,bid) p
  where p.event_key=lookup_key and p.recipient=lookup_recipient;
 if not found then return null;end if;
 -- Do not use a fallback token, and do not retarget an old event to someone
 -- newly paired with the roster (the projection contains the application ID).
 credentials:=public.platform_technician_credentials(p_tenant_id,receiver.messaging_channel_id,receiver.revision);
 if credentials->'envelope' is null then return null;end if;
 return jsonb_build_object('recipientId',receiver.recipient,'startAt',receiver.start_at,
  'endAt',receiver.end_at,'envelope',credentials->'envelope');
end $fn$;
revoke all on function public.platform_technician_booking_delivery(uuid,uuid,integer) from public,anon,authenticated;
grant execute on function public.platform_technician_booking_delivery(uuid,uuid,integer) to service_role;
notify pgrst,'reload schema';

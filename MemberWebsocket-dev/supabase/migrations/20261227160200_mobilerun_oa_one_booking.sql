-- TEST only. The installation itself makes no change to a tenant. During
-- independent approval reserve just this one idempotency key in that shop.
-- A stale client using the normal RPC cannot consume the armed request.
create function platform_private.mobilerun_oa_one_reserve()
returns trigger language plpgsql security definer set search_path='' as $fn$
begin
 if exists(select 1 from platform_private.mobilerun_oa_one_scope s
  where s.singleton and s.request_seal=sha256(convert_to(
    (substring(tg_table_schema from 10)::uuid)::text||new.request_id,'UTF8'))

    and (s.stage<>'consuming' or new.member_id is distinct from s.member_id
      or s.expires_at<=clock_timestamp()))
 then raise exception 'OA_BOOKING_NOT_BOUND';end if;
 return new;
end $fn$;
revoke all on function platform_private.mobilerun_oa_one_reserve() from public,anon,authenticated,service_role;

create function platform_private.mobilerun_oa_one_guard(shop text)
returns void language plpgsql set search_path='' as $fn$
begin
 if not exists(select 1 from platform_private.mobilerun_oa_one_scope s where s.singleton
    and s.stage='approved' and shop='business_'||replace(s.tenant_id::text,'-',''))
 then raise exception 'OA_BOOKING_NOT_BOUND';end if;
 execute format('create trigger mobilerun_oa_one_reserve before insert on %I.bookings
  for each row execute function platform_private.mobilerun_oa_one_reserve()',shop);
end $fn$;
revoke all on function platform_private.mobilerun_oa_one_guard(text) from public,anon,authenticated,service_role;

-- No alternate member, arbitrary SQL, job, channel, or callback arguments.
-- Use the same tenant create and audit path; make its normally optional
-- capture mandatory before this transaction can become visible to workers.
create function public.platform_mobilerun_oa_create(
 p_tenant uuid,p_actor text,p_member uuid,p_options text,p_metadata jsonb
) returns jsonb language plpgsql security definer set search_path='' as $fn$
declare
 s platform_private.mobilerun_oa_one_scope;
 c platform_private.mobilerun_oa_capture;
 shop text; o jsonb; b uuid; technician uuid; ok boolean; n integer;
begin
 if not pg_try_advisory_xact_lock(1936588913,1) then raise exception 'OA_BOOKING_NOT_BOUND';end if;
 select * into s from platform_private.mobilerun_oa_one_scope where singleton and stage='armed'
  and tenant_id=p_tenant and recipient=p_actor and member_id=p_member
  and options_hash=sha256(convert_to(p_options,'UTF8')) for update nowait;
 if not found or platform_private.mobilerun_oa_one_live(s) is not true then raise exception 'OA_BOOKING_NOT_BOUND';end if;
 shop:='business_'||replace(s.tenant_id::text,'-','');
 o:=p_options::jsonb;
 technician:=(o#>>'{participants,0,technicianId}')::uuid;
 if o->>'requestId' is distinct from s.request_id or o->'reminderEnabled' is distinct from 'false'::jsonb
  or jsonb_array_length(o->'participants') is distinct from 1 or technician is null
  or o#>'{participants,0,friendMemberId}' is distinct from 'null'::jsonb
  or o->'benefits' is distinct from '[]'::jsonb
  or p_metadata->'partySize' is distinct from '1'::jsonb
  or p_metadata->'participantTechnicians' is distinct from jsonb_build_array(technician)
 then raise exception 'OA_BOOKING_NOT_BOUND';end if;
 select * into strict c from platform_private.mobilerun_oa_capture
 where singleton and permit=s.handle and tenant_id=s.tenant_id and destination_id=s.destination_id
  and epoch=s.epoch and armed_at=s.armed_at and expires_at>clock_timestamp()
  and request_binding=sha256(convert_to(salt::text||s.request_id,'UTF8'))
  and principal=sha256(convert_to(salt::text||s.actor,'UTF8'))
  and recipient=sha256(convert_to(salt::text||s.recipient,'UTF8')) for update nowait;
 execute format('select not exists(select 1 from %I.bookings where request_id=$1)',shop)
  into ok using s.request_id;
 if not ok or not exists(select 1 from pg_catalog.pg_trigger where
   tgrelid=to_regclass(format('%I.bookings',shop)) and tgname='mobilerun_oa_one_reserve'
   and tgfoid='platform_private.mobilerun_oa_one_reserve()'::regprocedure and tgenabled in ('O','A'))
 then raise exception 'OA_BOOKING_NOT_BOUND';end if;
 update platform_private.mobilerun_oa_one_scope set stage='consuming' where singleton;
 execute format($q$
   select id from %I.create_group_booking_with_benefits_reminder_v2(
     $1,$2,$3::date,$4::time,$5,$6,'member'::text,null::text,null::text,null::text,
     '[]'::jsonb,false,'18:00'::time)
 $q$,shop) into strict b using s.request_id,p_member,o->>'bookingDate',o->>'startTime',
    o->'participants',o->>'memberNote';
 execute format($q$
   select true from %I.bookings where id=$1 and member_id=$2 and request_id=$3
    and status='pending' and technician_id=$4 and reminder_enabled is false
    and contact_source='member' and confirmed_at is null and cancellation_requested_at is null
    for share nowait
 $q$,shop) into ok using b,p_member,s.request_id,technician;
 if ok is not true then raise exception 'OA_BOOKING_NOT_BOUND';end if;
 execute format($q$
   insert into %I.booking_audit_events(actor_line_user_id,actor_role,action,target_type,target_id,result,metadata)
   values($1,'member','BOOKING_GROUP_REQUESTED','booking',$2,'success',$3)
 $q$,shop) using p_actor,b::text,p_metadata;
 get diagnostics n=row_count;
 if n<>1 then raise exception 'OA_BOOKING_NOT_BOUND';end if;
 execute format('set constraints %I.mobilerun_relay_member_creation immediate',shop);
 select * into strict c from platform_private.mobilerun_oa_capture
 where singleton and permit<>s.handle and armed_at=s.armed_at and tenant_id=s.tenant_id
  and destination_id=s.destination_id and epoch=s.epoch and booking_id=b and job_id is not null
  and request_binding is null and principal=sha256(convert_to(salt::text||s.actor,'UTF8'))
  and recipient=sha256(convert_to(salt::text||s.recipient,'UTF8')) for update nowait;
 if platform_private.mobilerun_oa_capture_valid(c,'queued') is not true
  or (select count(*) from platform_private.mobilerun_booking_relay_jobs
   where tenant_id=s.tenant_id and booking_id=b and event_kind='created')<>1
  or platform_private.mobilerun_oa_one_live(s) is not true
 then raise exception 'OA_BOOKING_NOT_BOUND';end if;
 update platform_private.mobilerun_oa_one_scope set stage='bound',booking_id=b,job_id=c.job_id,handle=c.permit
 where singleton and stage='consuming' and expires_at>clock_timestamp() and c.expires_at>clock_timestamp();
 if not found then raise exception 'OA_BOOKING_NOT_BOUND';end if;
 return jsonb_build_object('id',b);
exception when others then
 -- Do not expose arguments or whether the requested member/scope exists.
 raise exception 'OA_BOOKING_NOT_BOUND';
end $fn$;
revoke all on function public.platform_mobilerun_oa_create(uuid,text,uuid,text,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.platform_mobilerun_oa_create(uuid,text,uuid,text,jsonb) to service_role;

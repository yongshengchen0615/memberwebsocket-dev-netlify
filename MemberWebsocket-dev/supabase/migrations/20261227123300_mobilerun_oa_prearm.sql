-- TEST only. One preparation OR one active capture, never a "next job"
-- selector. Reuse the existing retention, expiry, lock and revocation rules.
alter table platform_private.mobilerun_oa_capture
 add column request_binding bytea,
 alter column job_id drop not null,
 alter column booking_id drop not null,
 alter column booking_version drop not null,
 add constraint mobilerun_oa_capture_phase check (
  (request_binding is null and job_id is not null and booking_id is not null and booking_version is not null)
  or (request_binding is not null and octet_length(request_binding)=32
   and job_id is null and booking_id is null and booking_version is null)
 );

-- Owner-only. The authenticated member generates this idempotency key locally
-- before submitting the normal booking. Never accept the key alone as consent.
create function platform_private.mobilerun_oa_prepare_capture(
 p_actor text,p_tenant uuid,p_destination uuid,p_epoch uuid,p_request text,p_recipient text
) returns uuid language plpgsql set search_path='' as $fn$
declare c platform_private.mobilerun_oa_capture; shop text; eligible boolean;
begin
 perform pg_advisory_xact_lock(1936588913,1);
 perform platform_private.mobilerun_require_platform_root(p_actor);
 if coalesce(p_recipient,'')!~'^U[0-9a-f]{32}$' or coalesce(p_request,'')!~
  '^BOOK-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then return null;end if;
 delete from platform_private.mobilerun_oa_capture where expires_at<=clock_timestamp();
 if exists(select 1 from platform_private.mobilerun_oa_capture) then return null;end if;

 select t.runtime_schema into shop from platform_private.tenants t
 join platform_private.mobilerun_booking_relay_lanes l on l.tenant_id=t.id
 where t.id=p_tenant and t.status='active' and l.enabled
  and (t.expires_at is null or t.expires_at>clock_timestamp())
  and (select count(*) from platform_private.mobilerun_destination_targets(p_tenant))=1
  and exists(select 1 from platform_private.mobilerun_destination_targets(p_tenant) d
   where d.destination_id=p_destination and d.route_epoch=p_epoch and d.route_mode='dedicated'
    and not exists(select 1 from platform_private.mobilerun_destination_bindings other
     where other.active and other.id<>p_destination and other.chat_name=d.chat_name))
  and platform_private.mobilerun_current_contact_grant(p_tenant,p_destination,p_epoch,null,clock_timestamp());
 if not found then return null;end if;
 execute format($q$
  select exists(select 1 from %1$I.members where line_user_id=$1 and status='active' and is_test_account is false)
    and not exists(select 1 from %1$I.bookings where request_id=$2)
 $q$,shop) into eligible using p_recipient,p_request;
 if eligible is not true then return null;end if;

 c.singleton:=true; c.tenant_id:=p_tenant; c.destination_id:=p_destination; c.epoch:=p_epoch;
 c.permit:=gen_random_uuid(); c.salt:=gen_random_uuid(); c.armed_at:=clock_timestamp();
 c.expires_at:=c.armed_at+interval '2 minutes';
 c.principal:=sha256(convert_to(c.salt::text||p_actor,'UTF8'));
 c.recipient:=sha256(convert_to(c.salt::text||p_recipient,'UTF8'));
 c.request_binding:=sha256(convert_to(c.salt::text||p_request,'UTF8'));
 insert into platform_private.mobilerun_oa_capture select c.*;
 return c.permit;
end $fn$;
revoke all on function platform_private.mobilerun_oa_prepare_capture(text,uuid,uuid,uuid,text,text)
 from public,anon,authenticated,service_role;

-- In the original enqueue transaction, after the quota trigger. A worker
-- cannot see the insertion before the decision. Never wait for an operator.
create function platform_private.mobilerun_oa_bind_prepared()
returns trigger language plpgsql set search_path='' as $fn$
declare c platform_private.mobilerun_oa_capture; shop text; ok boolean;
begin
 select * into c from platform_private.mobilerun_oa_capture
 where request_binding is not null and expires_at>clock_timestamp();
 if not found then return null;end if;
 select j.id,j.booking_id,j.booking_version,t.runtime_schema
 into strict c.job_id,c.booking_id,c.booking_version,shop
 from oa_inserted_jobs j join platform_private.tenants t on t.id=j.tenant_id
 where j.tenant_id=c.tenant_id and j.destination_id=c.destination_id and j.route_epoch=c.epoch
  and j.status='queued' and j.event_kind='created' and j.route_mode='dedicated' and not j.acceptance_only;
 execute format($q$
  select true from %1$I.bookings b join %1$I.members m on m.id=b.member_id
  where b.id=$1 and b.created_at>=$2 and b.contact_source='member' and b.receipt_submission_id is null
   and b.status='pending' and b.confirmed_at is null and b.start_at>timezone('Asia/Taipei',clock_timestamp())
   and m.is_test_account is false and sha256(convert_to($3::text||b.request_id,'UTF8'))=$4
  for share of m,b nowait
 $q$,shop) into ok using c.booking_id,c.armed_at,c.salt,c.request_binding;
 if ok is not true or platform_private.mobilerun_oa_capture_valid(c,'queued') is not true then return null;end if;

 -- Rotate the revocation handle; do not extend the original lifetime.
 update platform_private.mobilerun_oa_capture p set permit=gen_random_uuid(),request_binding=null,
  job_id=c.job_id,booking_id=c.booking_id,booking_version=c.booking_version
 where p.permit=c.permit and p.request_binding=c.request_binding and p.expires_at>clock_timestamp();
 return null;
exception
 when no_data_found or too_many_rows then return null;
 when others then
  -- Failure of optional capture cannot roll back normal forwarding.
  raise warning 'MOBILERUN_OA_PREPARATION_SKIPPED';
  return null;
end $fn$;
revoke all on function platform_private.mobilerun_oa_bind_prepared() from public,anon,authenticated,service_role;
create trigger mobilerun_z_oa_bind_prepared after insert on platform_private.mobilerun_booking_relay_jobs
 referencing new table as oa_inserted_jobs for each statement
 execute function platform_private.mobilerun_oa_bind_prepared();

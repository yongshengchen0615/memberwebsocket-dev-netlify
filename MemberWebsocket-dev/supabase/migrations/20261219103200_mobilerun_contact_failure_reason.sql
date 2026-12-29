-- A queued item blocked before dispatch is not an uncertain provider delivery.
-- No historical report rows or permissions are changed.
alter table platform_private.mobilerun_booking_relay_jobs
 drop constraint mobilerun_booking_relay_jobs_failure_reason_check,
 add constraint mobilerun_booking_relay_jobs_failure_reason_check
 check(failure_reason in ('chat_not_found','chat_ambiguous','login_required','uncertain','route_revoked','contact_authorization_missing'));

create or replace function platform_private.mobilerun_queue_disposition(
 job platform_private.mobilerun_booking_relay_jobs
) returns text language plpgsql set search_path='' as $$
begin
 if job.tenant_id is not distinct from public.mobilerun_relay_test_tenant() then return null;end if;
 if job.destination_id is null or job.route_mode is distinct from 'dedicated'
  or not exists(select 1 from platform_private.tenants t where t.id=job.tenant_id
   and t.runtime_schema='business_'||replace(job.tenant_id::text,'-','')
   and platform_private.mobilerun_relay_event_tenant(t.runtime_schema::name)=job.tenant_id)
  or not platform_private.mobilerun_destination_is_current(job.tenant_id,job.route_epoch,job.destination_id)
 then return 'route_revoked';end if;
 if not platform_private.mobilerun_current_contact_grant(
  job.tenant_id,job.destination_id,job.route_epoch,job.booking_id,job.created_at
 ) then return 'contact_authorization_missing';end if;
 return null;
end $$;
revoke all on function platform_private.mobilerun_queue_disposition(platform_private.mobilerun_booking_relay_jobs)
 from public,anon,authenticated,service_role;

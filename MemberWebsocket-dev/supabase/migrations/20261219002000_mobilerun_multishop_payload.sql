-- Only an exact leased job with a current route and grant can disclose contact.

create or replace function public.mobilerun_relay_authorize_destination(p_tenant uuid,p_lease uuid,p_job uuid,p_chat text)
returns boolean language plpgsql security definer set search_path='' as $$
declare job platform_private.mobilerun_booking_relay_jobs%rowtype;
begin
 if p_tenant is null then return false;end if;
 select j.* into job from platform_private.mobilerun_booking_relay_jobs j
 join platform_private.mobilerun_booking_relay_lanes l using(tenant_id)
 where j.tenant_id=p_tenant and j.id=p_job and j.status='submitting'
 and l.enabled and l.phase='owned' and l.lease_id=p_lease and l.lease_until>clock_timestamp();
 if not found or p_chat is distinct from coalesce(job.chat_name,'櫃檯通知(測試)') then return false;end if;
 if p_tenant is distinct from public.mobilerun_relay_test_tenant() and (
  job.destination_id is null or job.route_mode is distinct from 'dedicated' or not exists (
   select 1 from platform_private.tenants t where t.id=p_tenant
   and t.runtime_schema='business_'||replace(p_tenant::text,'-','')
   and platform_private.mobilerun_relay_event_tenant(t.runtime_schema::name)=p_tenant
  )
 ) then return false;end if;
 if job.destination_id is null then
  return public.mobilerun_relay_payload(p_tenant,p_lease,p_job) is not null;
 end if;
 return job.event_payload is not null and not job.acceptance_only and
  not exists(select 1 from platform_private.mobilerun_relay_acceptance a where a.tenant_id=p_tenant)
  and platform_private.mobilerun_destination_is_current(p_tenant,job.route_epoch,job.destination_id);
end $$;

create or replace function public.mobilerun_relay_record_outcome(
 p_tenant uuid,p_lease uuid,p_job uuid,p_status text,p_reason text
) returns boolean language plpgsql security definer set search_path='' as $$
begin
 if p_tenant is null then return false;end if;
 if p_status is null or not (
   (p_status='sent' and p_reason is null) or
   (p_status='cancelled' and coalesce(p_reason='route_revoked',false)) or
   (p_status='review' and coalesce(p_reason in ('chat_not_found','chat_ambiguous','login_required','uncertain'),false))
 ) then return false;end if;

 perform 1 from platform_private.mobilerun_booking_relay_lanes
 where tenant_id=p_tenant and lease_id=p_lease and lease_until>clock_timestamp()
 and phase in ('owned','off') for update;
 if not found then return false;end if;
 update platform_private.mobilerun_booking_relay_jobs set status=p_status,failure_reason=p_reason,updated_at=clock_timestamp()
 where tenant_id=p_tenant and id=p_job and
 ((status='running' and p_status in ('sent','review')) or
  (status='submitting' and (p_status='cancelled' or (p_status='review' and p_reason='uncertain'))));
 return found;
end $$;

create or replace function platform_private.mobilerun_current_contact_grant(
 p_tenant uuid,p_destination uuid,p_epoch uuid,p_booking uuid,p_created_at timestamptz)
returns boolean language sql volatile set search_path='' as $$
 select exists (
  select 1 from platform_private.mobilerun_contact_grants g
  where g.tenant_id=p_tenant and g.destination_id=p_destination and g.route_epoch=p_epoch
  and (g.booking_id is null or g.booking_id=p_booking)
  and p_created_at>=g.granted_at and clock_timestamp()<g.expires_at
 )
$$;

create or replace function public.mobilerun_relay_claimed_payload(p_tenant uuid,p_lease uuid,p_job uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare job platform_private.mobilerun_booking_relay_jobs%rowtype;
 facts jsonb;
 contact jsonb;
 shop text;
 booking_schema text;
 legacy boolean;
begin
 if p_tenant is null then return null;end if;
 legacy:=p_tenant is not distinct from public.mobilerun_relay_test_tenant();
 select * into job from platform_private.mobilerun_booking_relay_jobs
 where tenant_id=p_tenant and id=p_job and status='submitting';
 if not found then return null;end if;
 if job.destination_id is null then
  if legacy then return public.mobilerun_relay_payload(p_tenant,p_lease,p_job);end if;
  return null;
 end if;
 if not public.mobilerun_relay_authorize_destination(p_tenant,p_lease,p_job,job.chat_name) then return null;end if;
 facts:=job.event_payload - 'contact' - 'name' - 'phone' - 'adminNote' - 'memberNote' - 'frontdeskContact' - 'frontdeskBusiness';
 if job.route_mode is distinct from 'dedicated' or not platform_private.mobilerun_current_contact_grant(
  p_tenant,job.destination_id,job.route_epoch,job.booking_id,job.created_at) then
  if legacy then return facts;end if;
  return null;
 end if;
 -- Use the contact captured on this reservation, not another member or service recipient.
 select t.runtime_schema,t.name into booking_schema,shop from platform_private.tenants t
 where t.id=p_tenant and (
  (legacy and t.runtime_schema='business_0870f970075f444dba5388374ffc2706')
  or (not legacy and t.runtime_schema='business_'||replace(p_tenant::text,'-',''))
 );
 if not found then return null;end if;
 execute format($query$
 select jsonb_build_object('name',btrim(b.contact_surname) ||
  case b.contact_salutation when 'mr' then '先生' when 'ms' then '小姐' else '' end,
  'phone',btrim(b.contact_phone))
 from %I.bookings b
 where b.id=$1 and b.contact_source='member'
 and char_length(btrim(b.contact_surname)) between 1 and 40 and b.contact_surname !~ '[[:cntrl:]]'
 and btrim(b.contact_phone) ~ '^[+0-9][0-9 ()-]{6,19}$'
 $query$,booking_schema) into contact using job.booking_id;
 if contact is null then
  if legacy then return facts;end if;
  return null;
 end if;
 return facts||jsonb_build_object('contact',contact,'frontdeskContact',true,'frontdeskBusiness',shop);
end $$;

create or replace function public.mobilerun_relay_authorize_dispatch(
 p_tenant uuid,p_lease uuid,p_job uuid,p_chat text,p_has_contact boolean)
returns boolean language plpgsql security definer set search_path='' as $$
declare job platform_private.mobilerun_booking_relay_jobs%rowtype;
begin
 if not public.mobilerun_relay_authorize_destination(p_tenant,p_lease,p_job,p_chat) then return false;end if;
 if p_has_contact is distinct from true then
  return p_has_contact is false and p_tenant is not distinct from public.mobilerun_relay_test_tenant();
 end if;
 select * into job from platform_private.mobilerun_booking_relay_jobs
 where tenant_id=p_tenant and id=p_job and status='submitting';
 if not found then return false;end if;
 if job.destination_id is null then
  return coalesce(public.mobilerun_relay_payload(p_tenant,p_lease,p_job) ? 'contact',false);
 end if;
 return job.route_mode='dedicated' and platform_private.mobilerun_current_contact_grant(
  p_tenant,job.destination_id,job.route_epoch,job.booking_id,job.created_at);
end $$;

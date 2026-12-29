-- TEST only: repair member-booking contact resolution without changing dispatch grants.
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
 -- Match frontdesk: prefer reservation contact; only member contact may fall back to
 -- the same-shop booking owner. Never use the service recipient or global profile.
 select t.runtime_schema,t.name into booking_schema,shop from platform_private.tenants t
 where t.id=p_tenant and (
  (legacy and t.runtime_schema='business_0870f970075f444dba5388374ffc2706')
  or (not legacy and t.runtime_schema='business_'||replace(p_tenant::text,'-',''))
 );
 if not found then return null;end if;
 execute format($query$
 select jsonb_build_object('name',resolved.surname ||
  case resolved.salutation when 'mr' then '先生' when 'ms' then '小姐' else '' end,
  'phone',resolved.phone)
 from %1$I.bookings b
 left join %1$I.members m on m.id=b.member_id
 cross join lateral (
  select coalesce(nullif(btrim(b.contact_surname),''),btrim(m.surname)) as surname,
   coalesce(nullif(btrim(b.contact_salutation),''),m.salutation) as salutation,
   coalesce(nullif(btrim(b.contact_phone),''),btrim(m.phone)) as phone
 ) resolved
 where b.id=$1 and b.contact_source='member'
 and char_length(resolved.surname) between 1 and 40 and resolved.surname !~ '[[:cntrl:]]'
 and resolved.phone ~ '^[+0-9][0-9 ()-]{6,19}$'
 $query$,booking_schema) into contact using job.booking_id;
 if contact is null then
  if legacy then return facts;end if;
  return null;
 end if;
 return facts||jsonb_build_object('contact',contact,'frontdeskContact',true,'frontdeskBusiness',shop);
end $$;

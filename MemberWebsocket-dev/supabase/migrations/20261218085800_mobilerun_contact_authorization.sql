-- A TEST-only grant contains no contact data. It is deliberately not seeded.
-- A scope is pinned to the current route epoch and binding, not just a title.
create table platform_private.mobilerun_contact_grants (
 tenant_id uuid not null references platform_private.tenants(id) on delete cascade,
 destination_id uuid not null references platform_private.mobilerun_destination_bindings(id) on delete cascade,
 route_epoch uuid not null,
 booking_id uuid,
 granted_at timestamptz not null default clock_timestamp(),
 expires_at timestamptz not null,
 primary key (tenant_id,destination_id,route_epoch),
 check (expires_at > granted_at)
);
alter table platform_private.mobilerun_contact_grants enable row level security;
revoke all on platform_private.mobilerun_contact_grants from public,anon,authenticated,service_role;

create function platform_private.mobilerun_current_contact_grant(
 p_tenant uuid,p_destination uuid,p_epoch uuid,p_booking uuid,p_created_at timestamptz)
returns boolean language sql volatile set search_path='' as $$
 select coalesce(p_tenant=public.mobilerun_relay_test_tenant(),false) and exists (
  select 1 from platform_private.mobilerun_contact_grants g
  where g.tenant_id=p_tenant and g.destination_id=p_destination and g.route_epoch=p_epoch
  and (g.booking_id is null or g.booking_id=p_booking)
  and p_created_at>=g.granted_at and clock_timestamp()<g.expires_at
 )
$$;
revoke all on function platform_private.mobilerun_current_contact_grant(uuid,uuid,uuid,uuid,timestamptz)
 from public,anon,authenticated,service_role;

create or replace function public.mobilerun_relay_claimed_payload(p_tenant uuid,p_lease uuid,p_job uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare job platform_private.mobilerun_booking_relay_jobs%rowtype;
 facts jsonb;
 contact jsonb;
 shop text;
begin
 if p_tenant is null or p_tenant is distinct from public.mobilerun_relay_test_tenant() then return null;end if;
 select * into job from platform_private.mobilerun_booking_relay_jobs
 where tenant_id=p_tenant and id=p_job and status='submitting';
 if not found then return null;end if;
 if job.destination_id is null then return public.mobilerun_relay_payload(p_tenant,p_lease,p_job);end if;
 if not public.mobilerun_relay_authorize_destination(p_tenant,p_lease,p_job,job.chat_name) then return null;end if;
 facts:=job.event_payload - 'contact' - 'name' - 'phone' - 'adminNote' - 'memberNote' - 'frontdeskContact' - 'frontdeskBusiness';
 if job.route_mode <> 'dedicated' or not platform_private.mobilerun_current_contact_grant(
  p_tenant,job.destination_id,job.route_epoch,job.booking_id,job.created_at) then return facts;end if;
 -- Use the contact captured on this reservation, not another member or service recipient.
 select jsonb_build_object('name',btrim(b.contact_surname) ||
  case b.contact_salutation when 'mr' then '先生' when 'ms' then '小姐' else '' end,
  'phone',btrim(b.contact_phone)) into contact
 from business_0870f970075f444dba5388374ffc2706.bookings b
 where b.id=job.booking_id and b.contact_source='member'
 and char_length(btrim(b.contact_surname)) between 1 and 40 and b.contact_surname !~ '[[:cntrl:]]'
 and btrim(b.contact_phone) ~ '^[+0-9][0-9 ()-]{6,19}$';
 if contact is null then return facts;end if;
 select t.name into shop from platform_private.tenants t where t.id=p_tenant;
 return facts||jsonb_build_object('contact',contact,'frontdeskContact',true,'frontdeskBusiness',shop);
end $$;

create function public.mobilerun_relay_authorize_dispatch(
 p_tenant uuid,p_lease uuid,p_job uuid,p_chat text,p_has_contact boolean)
returns boolean language plpgsql security definer set search_path='' as $$
declare job platform_private.mobilerun_booking_relay_jobs%rowtype;
begin
 if not public.mobilerun_relay_authorize_destination(p_tenant,p_lease,p_job,p_chat) then return false;end if;
 if p_has_contact is distinct from true then return p_has_contact is false;end if;
 select * into job from platform_private.mobilerun_booking_relay_jobs
 where tenant_id=p_tenant and id=p_job and status='submitting';
 if not found then return false;end if;
 if job.destination_id is null then
  return coalesce(public.mobilerun_relay_payload(p_tenant,p_lease,p_job) ? 'contact',false);
 end if;
 return job.route_mode='dedicated' and platform_private.mobilerun_current_contact_grant(
  p_tenant,job.destination_id,job.route_epoch,job.booking_id,job.created_at);
end $$;
revoke all on function public.mobilerun_relay_authorize_dispatch(uuid,uuid,uuid,text,boolean)
 from public,anon,authenticated,service_role;
grant execute on function public.mobilerun_relay_authorize_dispatch(uuid,uuid,uuid,text,boolean) to service_role;

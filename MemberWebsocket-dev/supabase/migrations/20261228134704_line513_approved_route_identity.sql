-- The existing root-approved configured recipient route is the authority:
-- no independent public LINE/OA account identifier or second root action.
-- Enrollment occurs only during a future exact leased original prepare,
-- after the existing recipient grant, member and reference are checked.
alter table platform_private.mobilerun_llm_backend_route_identity
 add column approved_actor text not null check(approved_actor~'^U[0-9a-f]{32}$'),
 add column approved_at timestamptz not null;

create or replace function platform_private.mobilerun_llm_route_identity_guard()
returns trigger language plpgsql set search_path='' as $$
begin
 if (new.id,new.tenant_id,new.destination_id,new.route_epoch,new.device_id,new.official_account_id,new.approved_actor,new.approved_at)
 is distinct from (old.id,old.tenant_id,old.destination_id,old.route_epoch,old.device_id,old.official_account_id,old.approved_actor,old.approved_at)
 or (old.enabled=false and new.enabled=true) then raise exception 'LINE513_ROUTE_IDENTITY_IMMUTABLE';end if;
 return new;
end $$;

create or replace function platform_private.mobilerun_llm_source_current_route(j platform_private.mobilerun_booking_relay_jobs,p_device uuid,p_account text)
returns uuid language sql volatile set search_path='' as $$
 select r.id from platform_private.mobilerun_llm_backend_route_identity r
 where r.tenant_id=j.tenant_id and r.destination_id=j.destination_id and r.route_epoch=j.route_epoch
 and r.device_id=p_device and r.official_account_id is null and p_account is null and r.enabled
 and j.created_at>=r.approved_at and platform_private.mobilerun_pair_route_current(j)
 and exists(select 1 from platform_private.mobilerun_contact_grants g
 where g.tenant_id=j.tenant_id and g.destination_id=j.destination_id and g.route_epoch=j.route_epoch
 and g.booking_id is null and g.confirmed_by~'^U[0-9a-f]{32}$'
 and j.created_at>=g.granted_at and g.expires_at>clock_timestamp() for share nowait)
 for share of r nowait
$$;

-- Only callable inside the private exact-job preparation transaction. The
-- existing root-approved contact grant is reused, never impersonated.
create function platform_private.mobilerun_llm_configured_source_route(j platform_private.mobilerun_booking_relay_jobs,p_device uuid)
returns uuid language plpgsql set search_path='' as $$
declare actor text; approved timestamptz;
begin
 if p_device is null or j.event_kind<>'created' or j.status<>'submitting' or j.provider_task_id is not null
 or platform_private.mobilerun_pair_route_current(j) is not true then return null;end if;
 select g.confirmed_by,g.granted_at into strict actor,approved
 from platform_private.mobilerun_contact_grants g
 where g.tenant_id=j.tenant_id and g.destination_id=j.destination_id and g.route_epoch=j.route_epoch
 and g.booking_id is null and g.confirmed_by~'^U[0-9a-f]{32}$'
 and j.created_at>=g.granted_at and g.expires_at>clock_timestamp() for share nowait;
 insert into platform_private.mobilerun_llm_backend_route_identity
 (tenant_id,destination_id,route_epoch,device_id,official_account_id,approved_actor,approved_at)
 values(j.tenant_id,j.destination_id,j.route_epoch,p_device,null,actor,approved)
 on conflict(tenant_id,destination_id,route_epoch) do nothing;
 return platform_private.mobilerun_llm_source_current_route(j,p_device,null);
exception when no_data_found or too_many_rows or lock_not_available then return null;
end $$;
revoke all on function platform_private.mobilerun_llm_configured_source_route(platform_private.mobilerun_booking_relay_jobs,uuid) from public,anon,authenticated,service_role;

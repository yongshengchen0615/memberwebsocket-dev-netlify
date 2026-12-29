-- #516: no extra boot. A new managed forwarding cycle may check a
-- still-pending booking even if the last cycle ended under five minutes
-- ago. Only an actual completed delivery for this tenant in this cycle
-- qualifies. Keep the cooldown for cold starts, externally owned devices,
-- unclosed attempts and recovery. Never scan twice in one managed cycle.
create function platform_private.mobilerun_llm_scan_blocked(p_tenant uuid,p_job uuid)
returns boolean language sql volatile set search_path='' as $$
 select exists(
  select 1 from platform_private.mobilerun_llm_backend_scans prior
  left join platform_private.mobilerun_reply_runtime u
   on u.singleton and u.cycle_managed and u.phone_cycle is not null
  where prior.job_id=p_job and (
   prior.created_at>=u.cycle_started_at
   or (prior.created_at>clock_timestamp()-interval '5 minutes' and (
     prior.status not in ('discarded','completed') or not exists(
      select 1 from platform_private.mobilerun_booking_relay_jobs sent
      where sent.tenant_id=p_tenant and sent.tenant_id=u.cycle_tenant
       and sent.updated_at>=u.cycle_started_at and sent.status='sent'
       and sent.event_kind in ('created','cancelled') and sent.provider_task_id is not null
     )
   ))
  )
 )
$$;
revoke all on function platform_private.mobilerun_llm_scan_blocked(uuid,uuid)
 from public,anon,authenticated,service_role;

create or replace function platform_private.mobilerun_llm_scan_claim(p_tenant uuid,p_lease uuid,p_device uuid)
returns jsonb language plpgsql set search_path='' as $$
declare s platform_private.mobilerun_llm_backend_scans; item record;
begin
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 if not coalesce(platform_private.mobilerun_llm_scan_lane_live(p_tenant,p_lease),false) then return null;end if;
 if exists(select 1 from platform_private.mobilerun_llm_backend_scans
    where device_id=p_device and expires_at>clock_timestamp() and status in ('claimed','navigating','running')) then return null;end if;
 select j.id job_id,j.chat_name,r.route_identity_id,r.reference,r.expires_at,
   i.official_account_id into item
 from platform_private.mobilerun_booking_relay_jobs j
 join platform_private.mobilerun_llm_backend_original_receipts r on r.job_id=j.id
 join platform_private.mobilerun_llm_backend_route_identity i on i.id=r.route_identity_id
 where j.tenant_id=p_tenant and j.event_kind='created' and j.status='sent'
 and r.provider_task_id=j.provider_task_id and r.sealed_at is not null
 and r.expires_at>clock_timestamp()+interval '15 seconds' and i.device_id=p_device
 and platform_private.mobilerun_llm_source_current_route(j,p_device,i.official_account_id)=i.id
 and platform_private.mobilerun_llm_configured_source_matches(r.reference,j.tenant_id,j.booking_id,j.destination_id,j.route_epoch,j.chat_name,j.booking_version)
 and not platform_private.mobilerun_llm_scan_blocked(p_tenant,j.id)
 order by r.expires_at,j.id limit 1 for share of j,r,i skip locked;
 if not found then return null;end if;
 insert into platform_private.mobilerun_llm_backend_scans(tenant_id,job_id,route_identity_id,reference,device_id,claim_lease,expires_at)
 values(p_tenant,item.job_id,item.route_identity_id,item.reference,p_device,p_lease,
 least(item.expires_at,clock_timestamp()+interval '3 minutes')) returning * into s;
 return jsonb_build_object('scanId',s.id,'chat',item.chat_name,'reference',item.reference,
 'officialAccountId',item.official_account_id,'expiresAt',s.expires_at);
exception when lock_not_available then return null;
end $$;
revoke all on function platform_private.mobilerun_llm_scan_claim(uuid,uuid,uuid) from public,anon,authenticated,service_role;

create or replace function platform_private.mobilerun_llm_scan_pending(p_tenant uuid,p_lease uuid,p_device uuid)
returns boolean language sql volatile set search_path='' as $$
 select platform_private.mobilerun_llm_scan_lane_live(p_tenant,p_lease)
 and (
 exists(select 1 from platform_private.mobilerun_llm_backend_scans s
  where s.tenant_id=p_tenant and s.device_id=p_device and s.status in ('running','navigating')
   and platform_private.mobilerun_llm_scan_current(s,p_lease))
 or (not exists(select 1 from platform_private.mobilerun_llm_backend_scans s
  where s.device_id=p_device and s.expires_at>clock_timestamp() and s.status in ('claimed','navigating','running'))
 and exists(select 1 from platform_private.mobilerun_booking_relay_jobs j
  join platform_private.mobilerun_llm_backend_original_receipts r on r.job_id=j.id
  join platform_private.mobilerun_llm_backend_route_identity i on i.id=r.route_identity_id
  where j.tenant_id=p_tenant and j.event_kind='created' and j.status='sent'
  and r.provider_task_id=j.provider_task_id and r.sealed_at is not null
  and r.expires_at>clock_timestamp()+interval '15 seconds' and i.device_id=p_device
  and platform_private.mobilerun_llm_source_current_route(j,p_device,i.official_account_id)=i.id
  and platform_private.mobilerun_llm_configured_source_matches(r.reference,j.tenant_id,j.booking_id,j.destination_id,j.route_epoch,j.chat_name,j.booking_version)
  and not platform_private.mobilerun_llm_scan_blocked(p_tenant,j.id))))
$$;
revoke all on function platform_private.mobilerun_llm_scan_pending(uuid,uuid,uuid) from public,anon,authenticated,service_role;

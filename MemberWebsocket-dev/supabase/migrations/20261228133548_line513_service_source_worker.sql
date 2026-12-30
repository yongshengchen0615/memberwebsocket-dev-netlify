-- Narrow metadata-only worker adapter. No route enrollment, booking writes,
-- confirmation or notification. The existing authenticated Edge worker is
-- its only application caller; the current queue lease owns every action.
create function public.mobilerun_llm_source_worker(
 p_tenant uuid,p_lease uuid,p_job uuid,p_device uuid,p_action text,
 p_task text default null,p_reference uuid default null,p_digest text default null,p_conversation_digest text default null
) returns jsonb language plpgsql security definer set search_path='' as $$
declare j platform_private.mobilerun_booking_relay_jobs;
 identity platform_private.mobilerun_llm_backend_route_identity;
 receipt platform_private.mobilerun_llm_backend_original_receipts;
 until_at timestamptz; ms integer;
begin
 if p_action is null or p_action not in ('prepare','scope','seal') then return null;end if;
 if (p_action='prepare' and (p_task is not null or p_reference is null or p_digest is null or p_conversation_digest is not null))
 or (p_action='scope' and (p_reference is not null or p_digest is not null or p_conversation_digest is not null))
 or (p_action='seal' and (p_reference is null or p_digest is null))
 or (p_action<>'prepare' and coalesce(p_task,'')!~'^[A-Za-z0-9-]{1,100}$') then return null;end if;
 select j0.* into strict j from platform_private.mobilerun_booking_relay_jobs j0
 join platform_private.mobilerun_booking_relay_lanes l on l.tenant_id=j0.tenant_id
 where j0.id=p_job and j0.tenant_id=p_tenant and l.lease_id=p_lease
 and l.lease_until>clock_timestamp() and j0.event_kind='created'
 and ((p_action='prepare' and j0.status='submitting' and j0.provider_task_id is null)
 or (p_action<>'prepare' and j0.status='running' and j0.provider_task_id=p_task))
 for share of j0,l nowait;
 if p_action='prepare' then
  return to_jsonb(platform_private.mobilerun_llm_source_prepare(p_tenant,p_lease,p_job,p_device,p_reference,null,p_digest));
 end if;
 select r.* into strict identity from platform_private.mobilerun_llm_backend_route_identity r
 where r.tenant_id=j.tenant_id and r.destination_id=j.destination_id and r.route_epoch=j.route_epoch
 and r.enabled and r.device_id=p_device and r.official_account_id is null and platform_private.mobilerun_pair_route_current(j)
 for share of r nowait;
 select r.* into strict receipt from platform_private.mobilerun_llm_backend_original_receipts r
 where r.job_id=j.id and r.route_identity_id=identity.id and r.sealed_at is null
 and r.expires_at>clock_timestamp() and r.prepared_at<=j.updated_at for share nowait;
 if p_action='seal' then
  return to_jsonb(platform_private.mobilerun_llm_source_seal(p_tenant,p_lease,p_job,p_device,p_reference,identity.official_account_id,p_digest,p_task,p_conversation_digest));
 end if;
 select lease_until into strict until_at from platform_private.mobilerun_booking_relay_lanes
 where tenant_id=p_tenant and lease_id=p_lease;
 ms:=least(45000,greatest(0,floor(extract(epoch from (until_at-clock_timestamp()))*1000)))::integer;
 if ms<=0 then return null;end if;
 return jsonb_build_object('chat',j.chat_name,'reference',receipt.reference,
 'officialAccountId',identity.official_account_id,'remainingMs',ms);
exception when no_data_found or too_many_rows or lock_not_available then return null;
end $$;
revoke all on function public.mobilerun_llm_source_worker(uuid,uuid,uuid,uuid,text,text,uuid,text,text) from public,anon,authenticated,service_role;
grant execute on function public.mobilerun_llm_source_worker(uuid,uuid,uuid,uuid,text,text,uuid,text,text) to service_role;

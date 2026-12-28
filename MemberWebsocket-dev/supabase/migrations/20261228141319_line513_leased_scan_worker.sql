-- Narrow service adapter for the existing authenticated relay Edge worker.
-- No client/anon grant, code-based booking lookup, or authorization from
-- provider callback data. The private transaction still validates source,
-- reply digest, exact model task, current route, booking and member outbox.
alter table platform_private.mobilerun_llm_backend_scans add column webhook_seen boolean not null default false;

create function platform_private.mobilerun_llm_scan_pending(p_tenant uuid,p_lease uuid,p_device uuid)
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
  and not exists(select 1 from platform_private.mobilerun_llm_backend_scans prior
   where prior.job_id=j.id and prior.created_at>clock_timestamp()-interval '5 minutes'))))
$$;
revoke all on function platform_private.mobilerun_llm_scan_pending(uuid,uuid,uuid) from public,anon,authenticated,service_role;

create function public.mobilerun_llm_scan_worker(
 p_tenant uuid,p_lease uuid,p_device uuid,p_action text,p_scan uuid default null,
 p_task text default null,p_intent text default null,p_reply_digest text default null,p_message_digest text default null,p_conversation_digest text default null
) returns jsonb language plpgsql security definer set search_path='' as $$
declare s platform_private.mobilerun_llm_backend_scans; j platform_private.mobilerun_booking_relay_jobs;
 identity platform_private.mobilerun_llm_backend_route_identity; claim jsonb; until_at timestamptz; ms integer; target uuid;
begin
 if p_action is null or p_action not in ('pending','claim','scope','bind','finish','discard','bind_navigation','complete_navigation') then return null;end if;
 if p_action in ('pending','claim','scope') and
 (p_task is not null or p_intent is not null or p_reply_digest is not null or p_message_digest is not null or p_conversation_digest is not null or
 (p_action in ('pending','claim') and p_scan is not null)) then return null;end if;
 if p_action='bind' and (p_scan is null or p_intent is not null or p_message_digest is not null or p_conversation_digest is not null) then return 'false'::jsonb;end if;
 if p_action in ('bind_navigation','complete_navigation') and
 (p_scan is null or coalesce(p_task,'')!~'^[A-Za-z0-9-]{1,100}$' or p_intent is not null or
 p_reply_digest is not null or p_message_digest is not null or p_conversation_digest is not null) then return null;end if;
 if p_action='finish' and p_scan is null then return 'false'::jsonb;end if;
 if p_action='discard' and (p_scan is null or p_intent is not null or p_reply_digest is not null or p_message_digest is not null or p_conversation_digest is not null) then return 'false'::jsonb;end if;
 if p_action='bind' then return to_jsonb(platform_private.mobilerun_llm_scan_bind_model(p_tenant,p_lease,p_device,p_scan,p_task,p_reply_digest));end if;
 if p_action='finish' then return to_jsonb(platform_private.mobilerun_llm_scan_finish(p_tenant,p_lease,p_device,p_scan,p_task,p_intent,p_reply_digest,p_message_digest,p_conversation_digest));end if;
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 if not coalesce(platform_private.mobilerun_llm_scan_lane_live(p_tenant,p_lease),false) then
  return case when p_action='discard' then 'false'::jsonb else null end;
 end if;
 if p_action='pending' then return to_jsonb(platform_private.mobilerun_llm_scan_pending(p_tenant,p_lease,p_device));end if;
 select lease_until into strict until_at from platform_private.mobilerun_booking_relay_lanes where tenant_id=p_tenant and lease_id=p_lease;
 ms:=least(45000,greatest(0,floor(extract(epoch from (until_at-clock_timestamp()))*1000)))::integer;
 if ms<=0 then return null;end if;
 if p_action='claim' then
  -- Do not claim a candidate at the end of a previous forwarding lease.
  if ms<39000 then return null;end if;
  claim:=platform_private.mobilerun_llm_scan_claim(p_tenant,p_lease,p_device);
  if claim is null then return null;end if;
  target:=(claim->>'scanId')::uuid;
 else target:=p_scan;end if;
 select * into strict s from platform_private.mobilerun_llm_backend_scans
 where tenant_id=p_tenant and device_id=p_device and expires_at>clock_timestamp()
 and ((target is not null and id=target and status in ('claimed','navigating','running'))
 or (target is null and status in ('running','navigating')))
 for update nowait;
 if p_action='discard' then
  if (case when s.status='navigating' then s.navigation_task_id else s.model_task_id end) is distinct from p_task then return 'false'::jsonb;end if;
  update platform_private.mobilerun_llm_backend_scans set status='discarded' where id=s.id;
  return to_jsonb(found);
 end if;
 if not coalesce(platform_private.mobilerun_llm_scan_current(s,p_lease),false) then return null;end if;
 if p_action='bind_navigation' then
  if s.status<>'claimed' or s.claim_lease is distinct from p_lease or s.navigation_task_id is not null
   or exists(select 1 from platform_private.mobilerun_llm_backend_scans prior where prior.model_task_id=p_task or prior.navigation_task_id=p_task) then return 'false'::jsonb;end if;
  update platform_private.mobilerun_llm_backend_scans set status='navigating',navigation_task_id=p_task,webhook_seen=false where id=s.id;
  return to_jsonb(found);
 end if;
 if p_action='complete_navigation' then
  if s.status<>'navigating' or s.navigation_task_id is distinct from p_task then return null;end if;
  update platform_private.mobilerun_llm_backend_scans set status='claimed',claim_lease=p_lease,webhook_seen=false
   where id=s.id returning * into s;
 end if;
 select * into strict j from platform_private.mobilerun_booking_relay_jobs where id=s.job_id and tenant_id=p_tenant;
 select * into strict identity from platform_private.mobilerun_llm_backend_route_identity where id=s.route_identity_id;
 return jsonb_build_object('scanId',s.id,'chat',j.chat_name,'reference',s.reference,'officialAccountId',identity.official_account_id,
 'conversationSha256',(select r.conversation_sha256 from platform_private.mobilerun_llm_backend_original_receipts r where r.job_id=s.job_id),
 'status',s.status,'taskId',s.model_task_id,'navTaskId',s.navigation_task_id,'expiresAt',s.expires_at,'remainingMs',ms);
exception when no_data_found or too_many_rows or lock_not_available then
 return case when p_action='discard' then 'false'::jsonb else null end;
end $$;
revoke all on function public.mobilerun_llm_scan_worker(uuid,uuid,uuid,text,uuid,text,text,text,text,text) from public,anon,authenticated,service_role;
grant execute on function public.mobilerun_llm_scan_worker(uuid,uuid,uuid,text,uuid,text,text,text,text,text) to service_role;

-- Signed provider callback only wakes a recorded semantic task; it never
-- conveys intent, identity, booking data, or authority to confirm.
create function public.mobilerun_llm_scan_wake_task(p_task text)
returns boolean language plpgsql security definer set search_path='' as $$
begin
 if coalesce(p_task,'')!~'^[A-Za-z0-9-]{1,100}$' then return false;end if;
 update platform_private.mobilerun_llm_backend_scans set webhook_seen=true
 where ((model_task_id=p_task and status='running') or (navigation_task_id=p_task and status='navigating')) and not webhook_seen and expires_at>clock_timestamp();
 return found;
end $$;
revoke all on function public.mobilerun_llm_scan_wake_task(text) from public,anon,authenticated,service_role;
grant execute on function public.mobilerun_llm_scan_wake_task(text) to service_role;

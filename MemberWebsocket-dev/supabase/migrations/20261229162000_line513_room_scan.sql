-- TEST #513: one authenticated navigation per room. Each original keeps its
-- own scan, receipt, authorization, cooldown, decision digest and transaction.
-- NULL identifies pre-upgrade scans. Only the leader owns the unique task ID.
alter table platform_private.mobilerun_llm_backend_scans add column room_scan_id uuid;
create index mobilerun_llm_room_members on platform_private.mobilerun_llm_backend_scans(room_scan_id)
 where room_scan_id is not null;

create function platform_private.mobilerun_llm_claim_room(p_tenant uuid,p_lease uuid,p_device uuid)
returns uuid language plpgsql set search_path='' as $$
declare first_id uuid; leader uuid;
begin
 -- Reuse the existing shared-device lock, priority, route and #516 rules.
 first_id:=(platform_private.mobilerun_llm_scan_claim(p_tenant,p_lease,p_device)->>'scanId')::uuid;
 if first_id is null then return null;end if;
 update platform_private.mobilerun_llm_backend_scans set room_scan_id=id where id=first_id;
 insert into platform_private.mobilerun_llm_backend_scans
  (tenant_id,job_id,route_identity_id,reference,device_id,claim_lease,expires_at,room_scan_id)
 select p_tenant,j.id,r.route_identity_id,r.reference,p_device,p_lease,
  least(r.expires_at,clock_timestamp()+interval '3 minutes'),first_id
 from platform_private.mobilerun_llm_backend_scans s
 join platform_private.mobilerun_booking_relay_jobs anchor on anchor.id=s.job_id
 join platform_private.mobilerun_booking_relay_jobs j on j.tenant_id=anchor.tenant_id
  and j.destination_id=anchor.destination_id and j.route_epoch=anchor.route_epoch
  and j.chat_name=anchor.chat_name and j.id<>anchor.id
 join platform_private.mobilerun_llm_backend_original_receipts r on r.job_id=j.id and r.route_identity_id=s.route_identity_id
 where s.id=first_id and j.tenant_id=p_tenant and j.event_kind='created' and j.status='sent'
  and r.provider_task_id=j.provider_task_id and r.sealed_at is not null
  and r.terminal_task_id=j.provider_task_id and r.expires_at>clock_timestamp()+interval '15 seconds'
  and platform_private.mobilerun_llm_source_current_route(j,p_device,null)=s.route_identity_id
  and platform_private.mobilerun_llm_configured_source_matches(r.reference,j.tenant_id,j.booking_id,j.destination_id,j.route_epoch,j.chat_name,j.booking_version)
  and not platform_private.mobilerun_llm_scan_blocked(p_tenant,j.id)
 order by r.expires_at,j.id limit 9 for share of j,r skip locked;
 -- A short-lived original must not shorten other members' validity.
 select id into strict leader from platform_private.mobilerun_llm_backend_scans
  where room_scan_id=first_id order by expires_at desc,id limit 1;
 if leader<>first_id then
  update platform_private.mobilerun_llm_backend_scans set room_scan_id=leader where room_scan_id=first_id;
 end if;
 return leader;
end $$;
revoke all on function platform_private.mobilerun_llm_claim_room(uuid,uuid,uuid)
 from public,anon,authenticated,service_role;

-- Called only with the leased room locked and the real navigation task matched.
-- Bind each digest to its own immutable member. No booking, recipient, chat
-- content or displayed code is accepted from the caller.
create function platform_private.mobilerun_llm_finish_room(
 lead platform_private.mobilerun_llm_backend_scans,p_lease uuid,p_results jsonb
) returns integer language plpgsql set search_path='' as $$
declare member record; successes integer:=0;
begin
 if jsonb_typeof(p_results) is distinct from 'array' then return null;end if;
 if jsonb_array_length(p_results)>10 then return null;end if;
 update platform_private.mobilerun_llm_backend_scans set status='claimed',claim_lease=p_lease
 where room_scan_id=lead.id and tenant_id=lead.tenant_id and device_id=lead.device_id
 and route_identity_id=lead.route_identity_id and status in ('claimed','navigating');
 for member in
  select s.id,entry->>'task' task,entry->>'intent' intent,entry->>'replySha256' reply_digest,
   entry->>'messageSha256' message_digest,entry->>'conversationSha256' conversation_digest
  from platform_private.mobilerun_llm_backend_scans s
  join jsonb_array_elements(p_results) entry on entry->>'scanId'=s.id::text
  where s.room_scan_id=lead.id and s.tenant_id=lead.tenant_id and s.device_id=lead.device_id
   and s.route_identity_id=lead.route_identity_id and s.status='claimed'
   and (select count(*) from jsonb_array_elements(p_results) x where x->>'scanId'=s.id::text)=1
   -- Recompute the Edge decision key using the database reference and
   -- bound task. All fields below have restricted, space-free alphabets.
   and entry->>'replySha256' ~ '^[0-9a-f]{64}$'
   and entry->>'task' = 'direct-'||encode(sha256(convert_to(replace(jsonb_build_array(
    s.id,lead.navigation_task_id,entry->>'conversationSha256',left(replace(s.reference::text,'-',''),10),
    entry->>'intent',entry->>'replySha256')::text,', ',','),'UTF8')),'hex')
   and entry->>'intent' in ('confirmed','not_confirmed','uncertain')
   and entry->>'messageSha256' ~ '^[0-9a-f]{64}$' and entry->>'conversationSha256' ~ '^[0-9a-f]{64}$'
  order by s.id
 loop
  begin
   if public.mobilerun_llm_vision_source(lead.tenant_id,p_lease,lead.device_id,member.id) is null then continue;end if;
   if not platform_private.mobilerun_llm_scan_bind_model(lead.tenant_id,p_lease,lead.device_id,member.id,member.task,member.reply_digest) then continue;end if;
   if platform_private.mobilerun_llm_scan_finish(lead.tenant_id,p_lease,lead.device_id,member.id,member.task,
       member.intent,member.reply_digest,member.message_digest,member.conversation_digest)
   then successes:=successes+1;end if;
  exception when raise_exception then
   -- A conflicting booking or outbox rolls back that member alone.
   if sqlerrm not in ('LINE513_CONFIRM_CONFLICT','LINE513_NOTICE_CONFLICT') then raise;end if;
  end;
 end loop;
 update platform_private.mobilerun_llm_backend_scans set status='discarded'
 where room_scan_id=lead.id and tenant_id=lead.tenant_id and device_id=lead.device_id
 and status in ('claimed','running');
 return successes;
end $$;
revoke all on function platform_private.mobilerun_llm_finish_room(platform_private.mobilerun_llm_backend_scans,uuid,jsonb)
 from public,anon,authenticated,service_role;

create function public.mobilerun_llm_room_worker(
 p_tenant uuid,p_lease uuid,p_device uuid,p_action text,p_batch uuid default null,
 p_task text default null,p_results jsonb default null
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
 lead platform_private.mobilerun_llm_backend_scans; target uuid:=p_batch; chat text;
 ms integer; until_at timestamptz; started timestamptz; items jsonb;
begin
 if p_action is null or p_action not in ('take','scope','bind','discard','finish')
  or (p_action='take')<>(p_batch is null) or (p_action='finish')<>(p_results is not null)
  or (p_action in ('take','scope') and p_task is not null)
  or (p_action in ('bind','finish') and coalesce(p_task,'')!~'^[A-Za-z0-9-]{1,100}$')
 then return null;end if;
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 if platform_private.mobilerun_llm_scan_lane_live(p_tenant,p_lease) is not true then return null;end if;
 select lease_until into strict until_at from platform_private.mobilerun_booking_relay_lanes
 where tenant_id=p_tenant and lease_id=p_lease;
 select cycle_started_at into strict started from platform_private.mobilerun_reply_runtime
 where singleton and cycle_managed and phone_cycle is not null and cycle_started_at is not null for share nowait;
 if p_action='take' then
  select * into lead from platform_private.mobilerun_llm_backend_scans
   where tenant_id=p_tenant and device_id=p_device and expires_at>clock_timestamp()
   and status in ('running','navigating') for update nowait;
  if found then
   if lead.room_scan_id is null then return jsonb_build_object('legacy',true);end if;
   target:=lead.id;
  else
   if until_at<clock_timestamp()+interval '39 seconds' then return null;end if;
   target:=platform_private.mobilerun_llm_claim_room(p_tenant,p_lease,p_device);
   if target is null then return null;end if;
  end if;
 end if;
 select * into strict lead from platform_private.mobilerun_llm_backend_scans
 where id=target and room_scan_id=target and tenant_id=p_tenant and device_id=p_device
 and created_at>=started and expires_at>clock_timestamp() and model_task_id is null
 and ((status='claimed' and navigation_task_id is null and claim_lease=p_lease)
   or (status='navigating' and navigation_task_id is not null))
 for update nowait;
 if p_action in ('discard','finish') then
  if lead.navigation_task_id is distinct from p_task then return null;end if;
  if p_action='discard' then
   update platform_private.mobilerun_llm_backend_scans set status='discarded'
   where room_scan_id=target and tenant_id=p_tenant and device_id=p_device and status in ('claimed','navigating');
   return to_jsonb(found);
  end if;
  return to_jsonb(platform_private.mobilerun_llm_finish_room(lead,p_lease,p_results));
 end if;
 if p_action='bind' then
  if lead.status<>'claimed' or exists(select 1 from platform_private.mobilerun_llm_backend_scans
    where model_task_id=p_task or navigation_task_id=p_task)
   or not exists(select 1 from platform_private.mobilerun_llm_backend_scans s
    where s.room_scan_id=target and s.tenant_id=p_tenant and s.device_id=p_device
     and public.mobilerun_llm_vision_source(p_tenant,p_lease,p_device,s.id) is not null)
  then return 'false'::jsonb;end if;
  update platform_private.mobilerun_llm_backend_scans set status='navigating',navigation_task_id=p_task,webhook_seen=false where id=target;
  return to_jsonb(found);
 end if;
 if p_action='take' and lead.status='navigating' then
  -- Only a bound provider task can carry its siblings across leases.
  update platform_private.mobilerun_llm_backend_scans set claim_lease=p_lease
   where room_scan_id=target and tenant_id=p_tenant and device_id=p_device and status='claimed' and claim_lease<>p_lease;
 end if;
 select chat_name into strict chat from platform_private.mobilerun_booking_relay_jobs
 where id=lead.job_id and tenant_id=p_tenant;
 -- Preserve the locator set for exact prompt matching, even if one booking
 -- has since been cancelled. Only a fresh source may contribute a result.
 select jsonb_agg(jsonb_build_object('scanId',s.id,'reference',s.reference,'conversationSha256',r.conversation_sha256,
   'source',public.mobilerun_llm_vision_source(p_tenant,p_lease,p_device,s.id)) order by s.id)
 into items from platform_private.mobilerun_llm_backend_scans s
 join platform_private.mobilerun_booking_relay_jobs j on j.id=s.job_id and j.tenant_id=s.tenant_id and j.chat_name=chat
 join platform_private.mobilerun_llm_backend_original_receipts r on r.job_id=s.job_id and r.route_identity_id=s.route_identity_id
 where s.room_scan_id=target and s.tenant_id=p_tenant and s.device_id=p_device and s.route_identity_id=lead.route_identity_id;
 ms:=least(45000,greatest(0,floor(extract(epoch from (least(until_at,lead.expires_at)-clock_timestamp()))*1000)))::integer;
 if ms<=0 or items is null then return null;end if;
 return jsonb_build_object('batchId',target,'chat',chat,'navTaskId',lead.navigation_task_id,
  'remainingMs',ms,'items',items);
exception when no_data_found or too_many_rows or lock_not_available or unique_violation then return null;
end $$;
revoke all on function public.mobilerun_llm_room_worker(uuid,uuid,uuid,text,uuid,text,jsonb)
 from public,anon,authenticated,service_role;
grant execute on function public.mobilerun_llm_room_worker(uuid,uuid,uuid,text,uuid,text,jsonb) to service_role;

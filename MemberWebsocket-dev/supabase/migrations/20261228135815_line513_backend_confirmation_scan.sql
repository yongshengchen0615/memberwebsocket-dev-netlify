-- Private future-only scan transaction. No public scan or confirmation RPC
-- is installed here. A subsequent authenticated worker will supply its own
-- bound terminal model task and independently verified native observations.
create table platform_private.mobilerun_llm_backend_scans(
 id uuid primary key default gen_random_uuid(),
 tenant_id uuid not null,job_id uuid not null references platform_private.mobilerun_booking_relay_jobs(id) on delete cascade,
 route_identity_id uuid not null references platform_private.mobilerun_llm_backend_route_identity(id) on delete cascade,
 device_id uuid not null,reference uuid not null,claim_lease uuid not null,
 created_at timestamptz not null default clock_timestamp(),expires_at timestamptz not null,
 status text not null default 'claimed' check(status in ('claimed','navigating','running','completed','discarded')),
 navigation_task_id text unique, model_task_id text unique,reply_fingerprint bytea,
 check(status<>'navigating' or navigation_task_id is not null),
 check((model_task_id is null)=(reply_fingerprint is null))
);
alter table platform_private.mobilerun_llm_backend_scans enable row level security;
revoke all on platform_private.mobilerun_llm_backend_scans from public,anon,authenticated,service_role;
create index mobilerun_llm_scan_device on platform_private.mobilerun_llm_backend_scans(device_id,expires_at) where status in ('claimed','navigating','running');
create index mobilerun_llm_scan_job on platform_private.mobilerun_llm_backend_scans(job_id,created_at desc);

create function platform_private.mobilerun_llm_scan_lane_live(p_tenant uuid,p_lease uuid)
returns boolean language sql volatile set search_path='' as $$
 select exists(select 1 from platform_private.mobilerun_booking_relay_lanes l
  where l.tenant_id=p_tenant and l.lease_id=p_lease and l.lease_until>clock_timestamp()
   and l.enabled and l.phase='owned' for share nowait)
 and not exists(select 1 from platform_private.mobilerun_booking_relay_jobs
  where status in ('queued','submitting','running'))
$$;
revoke all on function platform_private.mobilerun_llm_scan_lane_live(uuid,uuid) from public,anon,authenticated,service_role;

create function platform_private.mobilerun_llm_scan_current(s platform_private.mobilerun_llm_backend_scans,p_lease uuid)
returns boolean language sql volatile set search_path='' as $$
 select s.expires_at>clock_timestamp() and s.status in ('claimed','navigating','running')
 and platform_private.mobilerun_llm_scan_lane_live(s.tenant_id,p_lease)
 and exists(select 1 from platform_private.mobilerun_booking_relay_jobs j
  join platform_private.mobilerun_llm_backend_original_receipts r on r.job_id=j.id
  join platform_private.mobilerun_llm_backend_route_identity i on i.id=r.route_identity_id
  where j.id=s.job_id and j.tenant_id=s.tenant_id and j.event_kind='created' and j.status='sent'
   and r.reference=s.reference and r.route_identity_id=s.route_identity_id and r.provider_task_id=j.provider_task_id
   and r.sealed_at is not null and r.expires_at>clock_timestamp() and i.device_id=s.device_id
   and platform_private.mobilerun_llm_source_current_route(j,s.device_id,i.official_account_id)=i.id
   and platform_private.mobilerun_llm_configured_source_matches(s.reference,j.tenant_id,j.booking_id,j.destination_id,j.route_epoch,j.chat_name,j.booking_version)
  for share of j,r,i nowait)
$$;
revoke all on function platform_private.mobilerun_llm_scan_current(platform_private.mobilerun_llm_backend_scans,uuid) from public,anon,authenticated,service_role;

-- One bounded candidate per shared device at a time. No caller-supplied
-- booking identifier or room is accepted when choosing a scan.
create function platform_private.mobilerun_llm_scan_claim(p_tenant uuid,p_lease uuid,p_device uuid)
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
 and not exists(select 1 from platform_private.mobilerun_llm_backend_scans prior
  where prior.job_id=j.id and prior.created_at>clock_timestamp()-interval '5 minutes')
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

-- The reply digest is salted to this scan; no raw reply text is persisted.
create function platform_private.mobilerun_llm_scan_bind_model(p_tenant uuid,p_lease uuid,p_device uuid,p_scan uuid,p_task text,p_reply_digest text)
returns boolean language plpgsql set search_path='' as $$
declare s platform_private.mobilerun_llm_backend_scans;
begin
 if coalesce(p_task,'')!~'^[A-Za-z0-9-]{1,100}$' or coalesce(p_reply_digest,'')!~'^[a-f0-9]{64}$' then return false;end if;
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 select * into strict s from platform_private.mobilerun_llm_backend_scans
 where id=p_scan and tenant_id=p_tenant and device_id=p_device and claim_lease=p_lease and status='claimed' for update nowait;
 if not coalesce(platform_private.mobilerun_llm_scan_current(s,p_lease),false) or exists(select 1 from platform_private.mobilerun_llm_backend_scans prior where prior.navigation_task_id=p_task) then return false;end if;
 update platform_private.mobilerun_llm_backend_scans set status='running',model_task_id=p_task,webhook_seen=false,
 reply_fingerprint=sha256(convert_to(jsonb_build_array(s.id,p_reply_digest)::text,'UTF8')) where id=s.id;
 return found;
exception when no_data_found or lock_not_available or unique_violation then return false;
end $$;
revoke all on function platform_private.mobilerun_llm_scan_bind_model(uuid,uuid,uuid,uuid,text,text) from public,anon,authenticated,service_role;

-- Private canonical transaction. The eventual caller must independently
-- validate the terminal provider task, model intent and identical native
-- quoted reply before calling. Neither model output nor a displayed code
-- can choose a booking/recipient or alone reach this function.
create function platform_private.mobilerun_llm_scan_finish(
 p_tenant uuid,p_lease uuid,p_device uuid,p_scan uuid,p_task text,p_intent text,p_reply_digest text,p_message_digest text,p_conversation_digest text default null
) returns boolean language plpgsql set search_path='' as $$
declare s platform_private.mobilerun_llm_backend_scans; j platform_private.mobilerun_booking_relay_jobs;
 identity platform_private.mobilerun_llm_backend_route_identity; shop text; expected timestamptz; note text; recipient text;
 notice_count bigint; notice_ok boolean;
begin
 if coalesce(p_intent,'') not in ('confirmed','not_confirmed','uncertain') or
 coalesce(p_reply_digest,'')!~'^[a-f0-9]{64}$' or coalesce(p_task,'')!~'^[A-Za-z0-9-]{1,100}$' then return false;end if;
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 select * into strict s from platform_private.mobilerun_llm_backend_scans where id=p_scan and tenant_id=p_tenant
 and device_id=p_device and model_task_id=p_task and status='running' for update nowait;
 if s.reply_fingerprint<>sha256(convert_to(jsonb_build_array(s.id,p_reply_digest)::text,'UTF8'))
 or not coalesce(platform_private.mobilerun_llm_scan_current(s,p_lease),false) then return false;end if;
 if p_intent<>'confirmed' then
  update platform_private.mobilerun_llm_backend_scans set status='discarded' where id=s.id;
  return false;
 end if;
 select * into strict j from platform_private.mobilerun_booking_relay_jobs where id=s.job_id and tenant_id=p_tenant for share nowait;
 select * into strict identity from platform_private.mobilerun_llm_backend_route_identity where id=s.route_identity_id for share nowait;
 if not coalesce(platform_private.mobilerun_llm_source_verified(p_tenant,j.id,p_device,s.reference,identity.official_account_id,p_message_digest,p_conversation_digest),false)
 then return false;end if;
 select runtime_schema into strict shop from platform_private.tenants where id=p_tenant for share nowait;
 if shop is distinct from ('business_'||replace(p_tenant::text,'-','')) then return false;end if;
 execute format($sql$
  select b.updated_at,coalesce(b.admin_note,''),m.line_user_id from %1$I.bookings b join %1$I.members m on m.id=b.member_id
  where b.id=$1 and b.updated_at=$2 and b.status='pending' and b.confirmed_at is null and m.status='active'
  and b.contact_source='member' and left(b.request_id,5)='BOOK-' and b.receipt_submission_id is null
  and b.start_at>timezone('Asia/Taipei',clock_timestamp())
  for update of b for share of m nowait
 $sql$,shop) into expected,note,recipient using j.booking_id,j.booking_version;
 if expected is null or nullif(recipient,'') is null or s.expires_at<=clock_timestamp() then return false;end if;
 if platform_private.confirm_authorized_merchant_booking(shop,'system:line-backend-confirmation',j.booking_id,expected,note,s.expires_at)
  is distinct from j.booking_id then raise exception 'LINE513_CONFIRM_CONFLICT';end if;
 execute format('set constraints %I.bookings_enqueue_line_notification immediate',shop);
 execute format('set constraints %I.bookings_enqueue_line_notification deferred',shop);
 execute format($sql$
  select count(*),coalesce(bool_and(n.recipient=$2 and n.status='pending' and n.attempt_count=0 and n.accepted_at is null),false)
  from %I.notice_outbox n where n.booking_id=$1 and n.channel='member' and n.event_key like $1::text||':confirmed:%%'
 $sql$,shop) into notice_count,notice_ok using j.booking_id,recipient;
 if notice_count<>1 or notice_ok is not true then raise exception 'LINE513_NOTICE_CONFLICT';end if;
 if s.expires_at<=clock_timestamp() or not platform_private.mobilerun_llm_scan_lane_live(p_tenant,p_lease)
 or platform_private.mobilerun_llm_source_current_route(j,p_device,identity.official_account_id) is distinct from identity.id
 then raise exception 'LINE513_CONFIRM_CONFLICT';end if;
 update platform_private.mobilerun_llm_backend_scans set status='completed' where id=s.id;
 return found;
exception when no_data_found or too_many_rows or lock_not_available then return false;
end $$;
revoke all on function platform_private.mobilerun_llm_scan_finish(uuid,uuid,uuid,uuid,text,text,text,text,text) from public,anon,authenticated,service_role;

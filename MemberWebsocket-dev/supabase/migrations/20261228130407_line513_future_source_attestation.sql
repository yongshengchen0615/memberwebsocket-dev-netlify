-- New future-source check, separate from the historical one-notice trial.
create function platform_private.mobilerun_llm_configured_source_matches(
 p_reference uuid,p_tenant uuid,p_booking uuid,p_destination uuid,
 p_epoch uuid,p_chat text,p_booking_version timestamptz
) returns boolean language plpgsql security invoker set search_path='' as $fn$
declare
 prefix text;
 shop_schema text;
 eligible boolean;
begin
 if p_reference is null or p_tenant is null or p_booking is null or p_destination is null
  or p_epoch is null or nullif(btrim(p_chat),'') is null or p_booking_version is null
  or not isfinite(p_booking_version) then return false;end if;

 -- Probe the existing reply_reference btree, not a text projection of every
 -- row. A collision in ANY tenant (even on an inactive booking) disqualifies both.
 prefix:=left(replace(p_reference::text,'-',''),10);
 if exists(select 1 from platform_private.mobilerun_dispatch_events e
  where e.reply_reference between (prefix||repeat('0',22))::uuid and (prefix||repeat('f',22))::uuid
   and e.reply_reference<>p_reference) then return false;end if;

 -- mobilerun_event_destination_once admits only one created job per room.
 select t.runtime_schema into shop_schema
 from platform_private.tenants t
 join platform_private.mobilerun_dispatch_events e on e.tenant_id=t.id and e.booking_id=p_booking
 join platform_private.mobilerun_booking_relay_jobs j
   on j.tenant_id=e.tenant_id and j.booking_id=e.booking_id and j.event_kind=e.event_kind
 join platform_private.mobilerun_destination_bindings d on d.id=j.destination_id and d.chat_name=j.chat_name
 where t.id=p_tenant and t.features->'booking'='true'::jsonb
  and t.runtime_schema='business_'||replace(t.id::text,'-','')
  and e.event_kind='created' and e.reply_reference=p_reference
  and j.destination_id=p_destination and j.route_epoch=p_epoch and j.chat_name=p_chat
  and j.status='sent' and j.provider_task_id is not null and j.failure_reason is null
  and j.booking_version=p_booking_version
  and j.pending_room_cancel is null and not j.stop_review_pending
  and not exists(select 1 from platform_private.mobilerun_dispatch_events x
   where x.tenant_id=t.id and x.booking_id=p_booking and x.event_kind='cancelled')
  -- #895 verifies dedicated, non-acceptance, live tenant, route, lane and contact grant.
  and platform_private.mobilerun_pair_route_current(j)
  -- The approved configured route and globally unique code bind this exact
  -- outgoing original. Separate merchants may use the same display title.
  ;
 if shop_schema is null then return false;end if;

 execute format($sql$
  select exists(select 1 from %1$I.bookings b
   where b.id=$1 and b.updated_at=$2 and b.status='pending' and b.confirmed_at is null
    and b.contact_source='member' and b.member_id is not null and left(b.request_id,5)='BOOK-'
    and b.receipt_submission_id is null and b.start_at>timezone('Asia/Taipei',clock_timestamp())
    and (b.cancellation_requested_at is null or b.cancellation_reviewed_at is not null)
    -- Preserve normal late-reminder processing; only a duplicate member
    -- confirmation is excluded. The canonical transaction owns reminders.
    and not exists(select 1 from %1$I.booking_audit_events a
     where a.target_type='booking' and a.target_id=b.id::text and a.action='BOOKING_CONFIRMED' and a.result='success')
    and not exists(select 1 from %1$I.notice_outbox n
     where n.booking_id=b.id and n.channel='member' and n.event_key like b.id::text||':confirmed:%%'))
 $sql$,shop_schema) into eligible using p_booking,p_booking_version;
 return eligible is true;
exception when undefined_table or undefined_column or invalid_schema_name then return false;
end $fn$;
revoke all on function platform_private.mobilerun_llm_configured_source_matches(uuid,uuid,uuid,uuid,uuid,text,timestamptz)
 from public,anon,authenticated,service_role;

-- #513 private metadata-only foundation. No public endpoint, route enrollment,
-- schedule, booking confirmation or notification. Never backfill an old send.
create table platform_private.mobilerun_llm_backend_route_identity(
 id uuid primary key default gen_random_uuid(), tenant_id uuid not null,
 destination_id uuid not null, route_epoch uuid not null, device_id uuid not null,
 official_account_id text check(official_account_id is null),
 enabled boolean not null default true, unique(tenant_id,destination_id,route_epoch)
);
alter table platform_private.mobilerun_llm_backend_route_identity enable row level security;
revoke all on platform_private.mobilerun_llm_backend_route_identity from public,anon,authenticated,service_role;
create table platform_private.mobilerun_llm_backend_original_receipts(
 job_id uuid primary key references platform_private.mobilerun_booking_relay_jobs(id) on delete cascade,
 route_identity_id uuid not null references platform_private.mobilerun_llm_backend_route_identity(id) on delete cascade,
 reference uuid not null, prepared_fingerprint bytea not null check(octet_length(prepared_fingerprint)=32),
 prepared_at timestamptz not null default clock_timestamp(), expires_at timestamptz not null,
 provider_task_id text, sealed_at timestamptz, conversation_sha256 text check(conversation_sha256~'^[0-9a-f]{64}$'),
 check((sealed_at is null)=(provider_task_id is null)), check((sealed_at is null)=(conversation_sha256 is null))
);
alter table platform_private.mobilerun_llm_backend_original_receipts enable row level security;
revoke all on platform_private.mobilerun_llm_backend_original_receipts from public,anon,authenticated,service_role;
create index mobilerun_llm_backend_original_expiry on platform_private.mobilerun_llm_backend_original_receipts(expires_at);

-- Store a job-specific fingerprint, not the message or standalone body hash.
create function platform_private.mobilerun_llm_source_fingerprint(j platform_private.mobilerun_booking_relay_jobs,p_reference uuid,p_account text,p_digest text)
returns bytea language sql stable set search_path='' as $$
 select case when p_digest~'^[0-9a-f]{64}$' then sha256(convert_to(jsonb_build_array('line-llm-source-v1',
 j.tenant_id,j.id,j.booking_id,extract(epoch from j.booking_version),j.destination_id,j.route_epoch,
 j.chat_name,p_reference,coalesce(p_account,'configured-route'),p_digest)::text,'UTF8')) end
$$;
revoke all on function platform_private.mobilerun_llm_source_fingerprint(platform_private.mobilerun_booking_relay_jobs,uuid,text,text) from public,anon,authenticated,service_role;
-- Require the existing configured recipient route/device binding, not an
-- additional official-account identity or a model-supplied authorization.
create function platform_private.mobilerun_llm_source_current_route(j platform_private.mobilerun_booking_relay_jobs,p_device uuid,p_account text)
returns uuid language sql volatile set search_path='' as $$
 select r.id from platform_private.mobilerun_llm_backend_route_identity r
 where r.tenant_id=j.tenant_id and r.destination_id=j.destination_id and r.route_epoch=j.route_epoch
 and r.device_id=p_device and r.official_account_id is not distinct from p_account and r.enabled
 and platform_private.mobilerun_pair_route_current(j) for share of r nowait
$$;
revoke all on function platform_private.mobilerun_llm_source_current_route(platform_private.mobilerun_booking_relay_jobs,uuid,text) from public,anon,authenticated,service_role;

create function platform_private.mobilerun_llm_source_prepare(p_tenant uuid,p_lease uuid,p_job uuid,p_device uuid,p_reference uuid,p_account text,p_digest text)
returns boolean language plpgsql set search_path='' as $$
declare j platform_private.mobilerun_booking_relay_jobs; binding uuid; ref uuid; shop text; expiry timestamptz; digest bytea;
begin
 if p_reference is null or p_account is not null or coalesce(p_digest,'')!~'^[0-9a-f]{64}$' then return false;end if;
 select j0.* into strict j from platform_private.mobilerun_booking_relay_jobs j0
 join platform_private.mobilerun_booking_relay_lanes l on l.tenant_id=j0.tenant_id
 where j0.tenant_id=p_tenant and l.lease_id=p_lease and l.lease_until>clock_timestamp()
 and j0.id=p_job and j0.event_kind='created' and j0.status='submitting' and j0.provider_task_id is null
 for update of j0,l nowait;
 select reply_reference into strict ref from platform_private.mobilerun_dispatch_events
 where tenant_id=p_tenant and booking_id=j.booking_id and event_kind='created';
 if ref is distinct from p_reference then return false;end if;
 select runtime_schema into strict shop from platform_private.tenants where id=p_tenant for share;
 if shop is distinct from ('business_'||replace(p_tenant::text,'-','')) then return false;end if;
 execute format($q$select least(b.start_at at time zone 'Asia/Taipei',clock_timestamp()+interval '30 days')
 from %1$I.bookings b join %1$I.members m on m.id=b.member_id
 where b.id=$1 and b.updated_at=$2 and b.status='pending' and b.confirmed_at is null and m.status='active'
 and b.contact_source='member' and left(b.request_id,5)='BOOK-' and b.receipt_submission_id is null
 and b.start_at>timezone('Asia/Taipei',clock_timestamp()) for share of b,m nowait$q$,shop)
 into expiry using j.booking_id,j.booking_version;
 if expiry is null or expiry<=clock_timestamp() then return false;end if;
 digest:=platform_private.mobilerun_llm_source_fingerprint(j,p_reference,p_account,p_digest);
 if digest is null then return false;end if;
 binding:=platform_private.mobilerun_llm_configured_source_route(j,p_device);
 if binding is null then return false;end if;
 insert into platform_private.mobilerun_llm_backend_original_receipts(job_id,route_identity_id,reference,prepared_fingerprint,expires_at)
 values(j.id,binding,p_reference,digest,expiry) on conflict(job_id) do nothing;
 return found;
exception when no_data_found or too_many_rows or lock_not_available or undefined_table or undefined_column then return false;
end $$;
revoke all on function platform_private.mobilerun_llm_source_prepare(uuid,uuid,uuid,uuid,uuid,text,text) from public,anon,authenticated,service_role;

create function platform_private.mobilerun_llm_source_seal(p_tenant uuid,p_lease uuid,p_job uuid,p_device uuid,p_reference uuid,p_account text,p_digest text,p_task text,p_conversation_digest text default null)
returns boolean language plpgsql set search_path='' as $$
declare j platform_private.mobilerun_booking_relay_jobs; binding uuid;
begin
 if coalesce(p_task,'')!~'^[A-Za-z0-9-]{1,100}$' or coalesce(p_digest,'')!~'^[0-9a-f]{64}$'
 or coalesce(p_conversation_digest,'')!~'^[0-9a-f]{64}$' then return false;end if;
 select j0.* into strict j from platform_private.mobilerun_booking_relay_jobs j0
 join platform_private.mobilerun_booking_relay_lanes l on l.tenant_id=j0.tenant_id
 where j0.tenant_id=p_tenant and l.lease_id=p_lease and l.lease_until>clock_timestamp()
 and j0.id=p_job and j0.event_kind='created' and j0.status='running' and j0.provider_task_id=p_task
 for update of j0,l nowait;
 binding:=platform_private.mobilerun_llm_source_current_route(j,p_device,p_account);
 if binding is null then return false;end if;
 update platform_private.mobilerun_llm_backend_original_receipts r
 set provider_task_id=p_task,sealed_at=clock_timestamp(),conversation_sha256=p_conversation_digest
 where r.job_id=j.id and r.route_identity_id=binding and r.reference=p_reference
 and r.prepared_at<=j.updated_at and r.expires_at>clock_timestamp() and r.sealed_at is null
 and r.prepared_fingerprint=platform_private.mobilerun_llm_source_fingerprint(j,p_reference,p_account,p_digest);
 return found;
exception when no_data_found or too_many_rows or lock_not_available then return false;
end $$;
revoke all on function platform_private.mobilerun_llm_source_seal(uuid,uuid,uuid,uuid,uuid,text,text,text,text) from public,anon,authenticated,service_role;

-- A necessary source check, never a confirmation permission. A future writer
-- must ALSO own an authorized fresh scan lease and revalidate live state and
-- configured notification recipients immediately before the canonical event.
create function platform_private.mobilerun_llm_source_verified(p_tenant uuid,p_job uuid,p_device uuid,p_reference uuid,p_account text,p_digest text,p_conversation_digest text default null)
returns boolean language sql volatile set search_path='' as $$
 select exists(select 1 from platform_private.mobilerun_booking_relay_jobs j
 join platform_private.mobilerun_llm_backend_original_receipts r on r.job_id=j.id
 where j.tenant_id=p_tenant and j.id=p_job and j.status='sent' and j.event_kind='created'
 and r.route_identity_id=platform_private.mobilerun_llm_source_current_route(j,p_device,p_account)
 and r.reference=p_reference and r.sealed_at is not null and r.conversation_sha256=p_conversation_digest and r.expires_at>clock_timestamp()
 and r.provider_task_id=j.provider_task_id and coalesce(p_digest,'')~'^[0-9a-f]{64}$'
 and r.prepared_fingerprint=platform_private.mobilerun_llm_source_fingerprint(j,p_reference,p_account,p_digest)
 and platform_private.mobilerun_llm_configured_source_matches(p_reference,j.tenant_id,j.booking_id,j.destination_id,j.route_epoch,j.chat_name,j.booking_version))
$$;
revoke all on function platform_private.mobilerun_llm_source_verified(uuid,uuid,uuid,uuid,text,text,text) from public,anon,authenticated,service_role;

-- Never revive or retarget a recorded identity. A new binding must have a
-- fresh route epoch, or explicitly replace the old identity (which cascades
-- its receipts). In either case no previous source can become valid again.
create function platform_private.mobilerun_llm_route_identity_guard()
returns trigger language plpgsql set search_path='' as $$
begin
 if (new.id,new.tenant_id,new.destination_id,new.route_epoch,new.device_id,new.official_account_id)
 is distinct from (old.id,old.tenant_id,old.destination_id,old.route_epoch,old.device_id,old.official_account_id)
 or (old.enabled=false and new.enabled=true) then raise exception 'LINE513_ROUTE_IDENTITY_IMMUTABLE';end if;
 return new;
end $$;
revoke all on function platform_private.mobilerun_llm_route_identity_guard() from public,anon,authenticated,service_role;
create trigger mobilerun_llm_route_identity_guard before update on platform_private.mobilerun_llm_backend_route_identity
 for each row execute function platform_private.mobilerun_llm_route_identity_guard();

-- Bounded privacy cleanup only; no new scheduler or job invocation here.
create function platform_private.mobilerun_llm_source_prune()
returns integer language plpgsql set search_path='' as $$
declare removed integer;
begin
 with stale as(select job_id from platform_private.mobilerun_llm_backend_original_receipts
   where expires_at<=clock_timestamp() order by expires_at,job_id limit 100 for update skip locked)
 delete from platform_private.mobilerun_llm_backend_original_receipts r using stale s where r.job_id=s.job_id;
 get diagnostics removed=row_count;
 return removed;
end $$;
revoke all on function platform_private.mobilerun_llm_source_prune() from public,anon,authenticated,service_role;

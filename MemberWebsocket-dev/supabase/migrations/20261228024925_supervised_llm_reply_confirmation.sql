-- Supervised TEST-only operator grant. This is a human-authorized
-- confirmation, not independent machine proof of a LINE reply. The TEST
-- platform handler verifies the real root login before issuing a grant.
-- No automatic scans, model credentials or LINE push credentials are added.
create table platform_private.mobilerun_llm_supervised_grants (
 id uuid primary key default gen_random_uuid(),
 business text not null,
 session_hash text not null,
 tenant_id uuid not null,
 room text not null,
 references_allowed uuid[] not null check (cardinality(references_allowed) between 1 and 10),
 consumed uuid[] not null default '{}',
 expires_at timestamptz not null
);
alter table platform_private.mobilerun_llm_supervised_grants enable row level security;
revoke all on platform_private.mobilerun_llm_supervised_grants from public,anon,authenticated,service_role;

-- Resolve a display code only inside the explicit operator scope, and
-- disqualify prefix collisions across all merchants via the existing
-- source verifier. Never infer a tenant, booking version or recipient from
-- the model or from a client-provided UUID.
create function platform_private.mobilerun_llm_supervised_source(
 p_tenant uuid,p_room text,p_code text
) returns platform_private.mobilerun_booking_relay_jobs
language plpgsql set search_path='' as $fn$
declare j platform_private.mobilerun_booking_relay_jobs; ref uuid; t platform_private.tenants; enabled boolean;
begin
 if coalesce(p_code,'')!~'^[0-9a-f]{10}$' then return null;end if;
 select e.reply_reference into strict ref
 from platform_private.mobilerun_dispatch_events e
 where e.reply_reference between (p_code||repeat('0',22))::uuid and (p_code||repeat('f',22))::uuid;
 select jobs.* into strict j from platform_private.mobilerun_booking_relay_jobs jobs
 join platform_private.mobilerun_dispatch_events e using(tenant_id,booking_id,event_kind)
 where e.reply_reference=ref and jobs.tenant_id=p_tenant and jobs.chat_name=p_room
  and jobs.status='sent' and jobs.event_kind='created' for share of jobs,e;
 if not platform_private.mobilerun_quote_source_matches(ref,j.tenant_id,j.booking_id,j.destination_id,j.route_epoch,j.chat_name,j.booking_version) then return null;end if;
 select * into strict t from platform_private.tenants where id=p_tenant for share;
 if t.module_line->'booking'->'notifications'->'member'->>'mode'='disabled' then return null;end if;
 -- The tenant's existing notification switch is independent of relay.
 execute format('select enabled from %I.notice_config where id=true',t.runtime_schema) into enabled;
 if enabled is distinct from true then return null;end if;
 return j;
exception when no_data_found or too_many_rows or undefined_table or undefined_column then return null;
end $fn$;
revoke all on function platform_private.mobilerun_llm_supervised_source(uuid,text,text) from public,anon,authenticated,service_role;

-- Only the trusted platform Edge route may issue this bounded operator
-- approval after verified root authentication; raw user input cannot
-- supply actor or authentication timestamps. A worker cannot self-issue.
create function public.platform_mobilerun_llm_supervised_authorize(
 p_business text,p_session_hash text,p_tenant uuid,p_room text,p_codes text[]
) returns jsonb language plpgsql security definer set search_path='' as $fn$
declare grant_id uuid:=gen_random_uuid(); access jsonb; t platform_private.tenants; code text; j platform_private.mobilerun_booking_relay_jobs; ref uuid; refs uuid[]:='{}';
 stamp timestamptz:=clock_timestamp(); expiry timestamptz;
begin
 perform pg_advisory_xact_lock(1936588913,1);
 access:=public.platform_root_merchant_workbench_session(p_business,'admin',p_session_hash);
 if (access->>'tenantId')::uuid is distinct from p_tenant or access->>'business' is distinct from p_business
  or (access->>'sessionExpiresAt')::timestamptz<=stamp
  or coalesce(cardinality(p_codes),0) not between 1 and 10 or array_ndims(p_codes)<>1
  or array_position(p_codes,null) is not null or cardinality(p_codes)<>(select count(distinct c) from unnest(p_codes) c)
 then return null;end if;
 select * into strict t from platform_private.tenants where id=p_tenant;
 access:=platform_private.lock_root_native_workbench_session_target(p_business,'admin',p_session_hash,t.id,t.runtime_schema);
 if access->'features'->'booking' is distinct from 'true'::jsonb then return null;end if;
 foreach code in array p_codes loop
  j:=platform_private.mobilerun_llm_supervised_source(p_tenant,p_room,code);
  if j.id is null then return null;end if;
  select reply_reference into strict ref from platform_private.mobilerun_dispatch_events
   where tenant_id=p_tenant and booking_id=j.booking_id and event_kind='created';
  refs:=array_append(refs,ref);
 end loop;
 expiry:=least((access->>'sessionExpiresAt')::timestamptz,stamp+interval '10 minutes');
 -- Retire expired grants; one successful grant per tenant at a time,
 -- preventing accidental duplicate approvals during the same test.
 delete from platform_private.mobilerun_llm_supervised_grants g where g.expires_at<=stamp;
 if exists(select 1 from platform_private.mobilerun_llm_supervised_grants g
   where g.tenant_id=p_tenant and not g.consumed@>g.references_allowed) then return null;end if;
 insert into platform_private.mobilerun_llm_supervised_grants(id,business,session_hash,tenant_id,room,references_allowed,expires_at)
 values(grant_id,p_business,p_session_hash,p_tenant,p_room,refs,expiry);
 return jsonb_build_object('grantId',grant_id,'expiresAt',expiry,'count',cardinality(refs));
end $fn$;
revoke all on function public.platform_mobilerun_llm_supervised_authorize(text,text,uuid,text,text[]) from public,anon,authenticated,service_role;
grant execute on function public.platform_mobilerun_llm_supervised_authorize(text,text,uuid,text,text[]) to service_role;

-- Execute a root-approved, exact reference via the existing canonical
-- booking transaction. The actor is the actual grant issuer, NEVER the
-- automatic LINE system identity. The caller does not name a recipient.
-- No grant is valid without service-role access; no replay can notify twice.
create function public.platform_mobilerun_llm_supervised_confirm(p_grant uuid,p_code text)
returns jsonb language plpgsql security definer set search_path='' as $fn$
declare g platform_private.mobilerun_llm_supervised_grants; j platform_private.mobilerun_booking_relay_jobs;
 access jsonb; t platform_private.tenants; actor text; ref uuid; shop text; expected timestamptz; note text; recipient text; notice uuid; notice_count bigint;
begin
 perform pg_advisory_xact_lock(1936588913,1);
 select * into g from platform_private.mobilerun_llm_supervised_grants
  where id=p_grant and expires_at>clock_timestamp() for update;
 if not found then return null;end if;
 access:=public.platform_root_merchant_workbench_session(g.business,'admin',g.session_hash);
 if (access->>'tenantId')::uuid is distinct from g.tenant_id then return null;end if;
 select * into strict t from platform_private.tenants where id=g.tenant_id;
 access:=platform_private.lock_root_native_workbench_session_target(g.business,'admin',g.session_hash,t.id,t.runtime_schema);
 if access->'features'->'booking' is distinct from 'true'::jsonb then return null;end if;
 actor:=access->>'actor'; shop:=t.runtime_schema;
 j:=platform_private.mobilerun_llm_supervised_source(g.tenant_id,g.room,p_code);
 if j.id is null then return null;end if;
 select reply_reference into strict ref from platform_private.mobilerun_dispatch_events
  where tenant_id=g.tenant_id and booking_id=j.booking_id and event_kind='created';
 if not (ref=any(g.references_allowed)) or ref=any(g.consumed) then return null;end if;
 execute format('select b.updated_at,coalesce(b.admin_note,''''),m.line_user_id from %1$I.bookings b join %1$I.members m
  on m.id=b.member_id where b.id=$1 and b.status=''pending'' and b.updated_at=$2 and m.status=''active''
  for update of b for share of m nowait',shop) into expected,note,recipient using j.booking_id,j.booking_version;
 if expected is null or recipient is null or g.expires_at<=clock_timestamp() then return null;end if;
 -- The exact selected root approval is the confirmation authority. This
 -- uses normal operator audit attribution and the canonical transition.
 if platform_private.confirm_authorized_merchant_booking(shop,actor,j.booking_id,expected,note,least(g.expires_at,(access->>'sessionExpiresAt')::timestamptz)) is distinct from j.booking_id
 then raise exception 'BOOKING_CONFLICT';end if;
 execute format('set constraints %I.bookings_enqueue_line_notification immediate',shop);
 execute format('set constraints %I.bookings_enqueue_line_notification deferred',shop);
 -- A single new confirmation for the real member, independent of lawful
 -- reminders. Disabled/missing/wrong routes roll back the transaction.
 execute format($sql$
  select count(*),(array_agg(n.id))[1] from %I.notice_outbox n
   where n.booking_id=$1 and n.channel='member' and n.event_key like $1::text||':confirmed:%%'
 $sql$,shop) into notice_count,notice using j.booking_id;
 if notice_count<>1 or notice is null then raise exception 'BOOKING_NOTICE_CONFLICT';end if;
 execute format($sql$
  select n.id from %I.notice_outbox n where n.id=$1 and n.recipient=$2
    and n.status='pending' and n.attempt_count=0 and n.accepted_at is null
 $sql$,shop) into notice using notice,recipient;
 if notice is null then raise exception 'BOOKING_NOTICE_CONFLICT';end if;
 if g.expires_at<=clock_timestamp() then raise exception 'BOOKING_CONFLICT';end if;
 update platform_private.mobilerun_llm_supervised_grants set consumed=array_append(consumed,ref) where id=g.id;
 -- pg_net schedules only after commit. Delivery failure must not replay
 -- a committed booking; the existing durable outbox scheduler recovers.
 begin perform public.platform_dispatch_booking(g.tenant_id);
 exception when others then null;end;
 return jsonb_build_object('status','confirmed','noticeQueued',true);
exception when lock_not_available or no_data_found or too_many_rows then return null;
end $fn$;
revoke all on function public.platform_mobilerun_llm_supervised_confirm(uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.platform_mobilerun_llm_supervised_confirm(uuid,text) to service_role;
notify pgrst,'reload schema';

-- TEST only. The protected approver can pin one exact combination before
-- the attended session. No identifiers, grants or credentials are seeded.
-- An empty table, an expired pin or its consumed marker confers no authority.
create table platform_private.mobilerun_oa_one_preparation (
 singleton boolean primary key default true check(singleton),
 digest bytea check(octet_length(digest)=32),
 created_at timestamptz not null, expires_at timestamptz not null,
 check(isfinite(created_at) and expires_at>created_at and expires_at<=created_at+interval '30 minutes')
);
alter table platform_private.mobilerun_oa_one_preparation enable row level security;
revoke all on platform_private.mobilerun_oa_one_preparation from public,anon,authenticated,service_role;

-- The only transition is to erase the digest permanently on use or revocation.
create function platform_private.mobilerun_oa_one_seal_pin()
returns trigger language plpgsql set search_path='' as $fn$
begin
 if tg_op<>'UPDATE' or old.digest is null or new.digest is not null
  or new.created_at is distinct from old.created_at or new.expires_at is distinct from old.expires_at
 then raise exception 'OA_ONE_PIN_FIXED';end if;
 return new;
end $fn$;
revoke all on function platform_private.mobilerun_oa_one_seal_pin() from public,anon,authenticated,service_role;
create trigger mobilerun_oa_one_seal_pin before update or delete on platform_private.mobilerun_oa_one_preparation
 for each row execute function platform_private.mobilerun_oa_one_seal_pin();

-- The prior independent approval is accepted ONLY through a private owner
-- connection, never from the participant, the platform API or its worker.
create function platform_private.mobilerun_oa_one_pin(p_digest text,p_expires_at timestamptz)
returns boolean language plpgsql set search_path='' as $fn$
declare issued timestamptz;
begin
 if current_user<>session_user or current_user<>pg_catalog.pg_get_userbyid(
  (select relowner from pg_catalog.pg_class where oid='platform_private.mobilerun_oa_one_preparation'::regclass))
  or coalesce(p_digest,'')!~'^[0-9a-f]{64}$' or p_expires_at is null or not isfinite(p_expires_at)
 then return false;end if;
 if not pg_try_advisory_xact_lock(1936588913,1) then return false;end if;
 issued:=clock_timestamp();
 if p_expires_at<=issued or p_expires_at>issued+interval '30 minutes'
  or exists(select 1 from platform_private.mobilerun_oa_one_scope) then return false;end if;
 insert into platform_private.mobilerun_oa_one_preparation(digest,created_at,expires_at)
 values(decode(p_digest,'hex'),issued,p_expires_at) on conflict(singleton) do nothing;
 return found;
end $fn$;
revoke all on function platform_private.mobilerun_oa_one_pin(text,timestamptz)
 from public,anon,authenticated,service_role;

-- Before preparation, erase the pin. After preparation the owner can use
-- the existing immediate stop, which also clears captures and trial permits.
create function platform_private.mobilerun_oa_one_unpin()
returns boolean language plpgsql set search_path='' as $fn$
begin
 perform pg_advisory_xact_lock(1936588913,1);
 update platform_private.mobilerun_oa_one_preparation set digest=null where singleton and digest is not null;
 if found then return true;end if;
 return platform_private.mobilerun_oa_one_revoke();
end $fn$;
revoke all on function platform_private.mobilerun_oa_one_unpin() from public,anon,authenticated,service_role;

-- Canonical UTF-8, no newline. All fields have strict alphabets excluding
-- the separator. The server derives the IDs again from the authorized shop.
create function platform_private.mobilerun_oa_one_take_pin(s platform_private.mobilerun_oa_one_scope)
returns timestamptz language plpgsql set search_path='' as $fn$
declare deadline timestamptz;
begin
 update platform_private.mobilerun_oa_one_preparation p set digest=null
 where p.singleton and p.digest=sha256(convert_to(
   'oa-one-v1|bmwhojszsnxliekkhrka|'||s.tenant_id::text||'|'||s.actor||'|'||s.recipient||'|'||
   s.device::text||'|'||s.destination_id::text||'|'||s.epoch::text||'|'||s.oa,'UTF8'))
  and p.created_at<=s.created_at and p.expires_at>clock_timestamp()+interval '120 seconds'
  and exists(select 1 from platform_private.tenants t where t.id=s.tenant_id
   and (t.access_revoked_before is null or t.access_revoked_before<p.created_at))
  and platform_private.mobilerun_current_contact_grant(s.tenant_id,s.destination_id,s.epoch,null,p.created_at)
 returning least(p.expires_at,s.expires_at) into deadline;
 return deadline;
end $fn$;
revoke all on function platform_private.mobilerun_oa_one_take_pin(platform_private.mobilerun_oa_one_scope)
 from public,anon,authenticated,service_role;

-- The authenticated member backend supplies its existing canonical booking
-- options, never a precomputed digest. This cannot arm, submit or dispatch.
create function public.platform_mobilerun_oa_prepare(
 p_tenant uuid,p_actor text,p_member uuid,p_options text,p_oa text
) returns jsonb language plpgsql security definer set search_path='' as $fn$
declare o jsonb; root_actor text; shop text; target uuid; epoch_id uuid; ok boolean;
begin
 if p_tenant is null or p_member is null or coalesce(p_actor,'')!~'^U[0-9a-f]{32}$'
  or coalesce(p_oa,'')!~'^@[a-z0-9._-]{4,18}$' or p_options is null then return null;end if;
 o:=p_options::jsonb;
 if jsonb_typeof(o) is distinct from 'object' or nullif(o->>'bookingDate','') is null
  or nullif(o->>'startTime','') is null or o->'reminderEnabled' is distinct from 'false'::jsonb
  or jsonb_array_length(o->'participants') is distinct from 1
  or (o#>>'{participants,0,technicianId}')::uuid is null
  or o#>'{participants,0,friendMemberId}' is distinct from 'null'::jsonb
  or o->'benefits' is distinct from '[]'::jsonb then return null;end if;
 if not pg_try_advisory_xact_lock(1936588913,1) then return null;end if;
 if not exists(select 1 from platform_private.mobilerun_oa_one_preparation
    where singleton and digest is not null and expires_at>clock_timestamp())
  or exists(select 1 from platform_private.mobilerun_oa_one_scope) then return null;end if;
 select r.line_user_id into strict root_actor from platform_private.super_admins r
 join public.admins a on a.id=r.admin_id and a.line_user_id=r.line_user_id
 where r.singleton and r.enabled and a.status='active' and a.role='admin' for share of r,a nowait;
 select t.runtime_schema into strict shop from platform_private.tenants t
 where t.id=p_tenant and t.runtime_schema='business_'||replace(p_tenant::text,'-','')
  and t.status='active' and t.features->'booking'='true'::jsonb for share nowait;
 select d.destination_id,d.route_epoch into strict target,epoch_id
 from platform_private.mobilerun_destination_targets(p_tenant) d where d.route_mode='dedicated';
 execute format($q$
  select true from %I.members where line_user_id=$1 and id=$2
   and status='active' and is_test_account is false for share nowait
 $q$,shop) into ok using p_actor,p_member;
 if ok is not true then return null;end if;
 if platform_private.mobilerun_oa_one_allow(root_actor,p_tenant,target,epoch_id,p_actor,
    platform_private.mobilerun_oa_one_device(),p_oa,o->>'requestId',
    encode(sha256(convert_to(p_options,'UTF8')),'hex')) is not true then return null;end if;
 if not exists(select 1 from platform_private.mobilerun_oa_one_scope
   where singleton and stage='approved' and tenant_id=p_tenant and actor=root_actor
    and recipient=p_actor and member_id=p_member and expires_at>clock_timestamp()+interval '120 seconds')
 then raise exception 'OA_ONE_STOPPED';end if;
 return jsonb_build_object('stage','prepared');
exception when others then return null;
end $fn$;
revoke all on function public.platform_mobilerun_oa_prepare(uuid,text,uuid,text,text)
 from public,anon,authenticated,service_role;
grant execute on function public.platform_mobilerun_oa_prepare(uuid,text,uuid,text,text) to service_role;

-- A lookup never allocates or reissues a permit. The original, active
-- root can recover the request for revocation after a lost response.
create function public.platform_mobilerun_oa_pending(p_actor text,p_tenant uuid)
returns jsonb language plpgsql security definer set search_path='' as $fn$
declare s platform_private.mobilerun_oa_one_scope;
begin
 select * into s from platform_private.mobilerun_oa_one_scope
 where singleton and tenant_id=p_tenant and actor=p_actor
  and stage in ('approved','armed','bound','observe','confirm') for share nowait;
 if not found or platform_private.mobilerun_oa_one_live(s) is not true then return null;end if;
 return jsonb_build_object('requestId',s.request_id,'stage',s.stage);
exception when others then return null;
end $fn$;
revoke all on function public.platform_mobilerun_oa_pending(text,uuid)
 from public,anon,authenticated,service_role;
grant execute on function public.platform_mobilerun_oa_pending(text,uuid) to service_role;
notify pgrst,'reload schema';

-- This bounded queue is not a public member messaging endpoint. Every
-- worker receives only its own tenant's leased IDs, then revalidates the
-- exact previously verified manager binding and the member's active join.
-- Expired or uncertain deliveries are terminal (never automatically sent
-- again), even if the worker stops between network dispatch and receipt.
create function public.platform_claim_member_join_admin_notices(p_tenant_id uuid,p_limit integer)
returns jsonb language plpgsql security invoker set search_path='' as $fn$
declare t platform_private.tenants; result jsonb;
begin
 if p_tenant_id is null or p_limit is null or p_limit not between 1 and 20 then
  raise exception 'INVALID_MEMBER_JOIN_NOTICE_SCOPE';
 end if;
 select * into t from platform_private.tenants where id=p_tenant_id;
 if not found or t.status is distinct from 'active'
    or t.runtime_schema is distinct from ('business_'||replace(p_tenant_id::text,'-',''))
    or (t.expires_at is not null and t.expires_at<=clock_timestamp()) then return '[]'::jsonb;end if;
 update platform_private.member_join_admin_notices
   set status='uncertain',lease_until=null,last_result='lease_expired'
   where tenant_id=t.id and status='sending' and (lease_until is null or lease_until<=clock_timestamp());
 update platform_private.member_join_admin_notices
   set status='cancelled',last_result='notice_expired'
   where tenant_id=t.id and status='pending' and event_at<clock_timestamp()-interval '24 hours';
 if t.features->>'membership' is distinct from 'true' or t.features->>'booking' is distinct from 'true' then
   update platform_private.member_join_admin_notices set status='cancelled',last_result='feature_disabled'
    where tenant_id=t.id and status='pending';
   return '[]'::jsonb;
 end if;
 with ready as (
   select id from platform_private.member_join_admin_notices
    where tenant_id=t.id and status='pending' and attempt_count<3 and next_attempt_at<=clock_timestamp()
      and event_at>=clock_timestamp()-interval '24 hours'
    order by next_attempt_at,id limit p_limit for update skip locked
 ), leased as (
   update platform_private.member_join_admin_notices q
    set status='sending',attempt_count=q.attempt_count+1,lease_until=clock_timestamp()+interval '120 seconds'
    from ready where q.id=ready.id returning q.id,q.attempt_count
 )
 select coalesce(jsonb_agg(jsonb_build_object('id',id,'attempt',attempt_count) order by id),'[]'::jsonb) into result from leased;
 return result;
end $fn$;

create function public.platform_read_member_join_admin_notice(p_tenant_id uuid,p_id uuid,p_attempt integer)
returns jsonb language plpgsql security invoker set search_path='' as $fn$
declare t platform_private.tenants; job platform_private.member_join_admin_notices; proof jsonb; active_member boolean;
begin
 if p_tenant_id is null or p_id is null or p_attempt is null or p_attempt not between 1 and 3 then return null;end if;
 select * into t from platform_private.tenants where id=p_tenant_id;
 if not found or t.status is distinct from 'active'
    or t.runtime_schema is distinct from ('business_'||replace(p_tenant_id::text,'-',''))
    or (t.expires_at is not null and t.expires_at<=clock_timestamp())
    or t.features->>'membership' is distinct from 'true' or t.features->>'booking' is distinct from 'true'
 then return null;end if;
 select * into job from platform_private.member_join_admin_notices
  where tenant_id=t.id and id=p_id and status='sending' and attempt_count=p_attempt
    and lease_until>clock_timestamp() and event_at>=clock_timestamp()-interval '24 hours';
 if not found then return null;end if;
 execute format('select exists(select 1 from %I.members where id=$1 and membership_status=''active''
   and status=''active'' and is_test_account is false and joined_at=$2)',t.runtime_schema)
   into active_member using job.member_id,job.event_at;
 if active_member is not true then return null;end if;
 -- The existing credential-owning binding must still match this job's
 -- original epoch. A later rebind to a new recipient does not retarget it.
 -- Check the epoch and read the existing delivery proof in the same
 -- statement snapshot; a rebind between two statements must not retarget it.
 select eligible.proof into proof
 from platform_private.merchant_notification_recipients r
 join platform_private.tenants live on live.id=r.tenant_id
 cross join lateral (select public.platform_notification_delivery_recipient(r.tenant_id,r.login_line_user_id,r.messaging_channel_id) proof) eligible
 where r.tenant_id=t.id and r.login_line_user_id=job.login_line_user_id and r.status='active'
   and r.messaging_channel_id=job.messaging_channel_id and r.verified_at=job.binding_verified_at
   and live.status='active' and live.features->>'membership'='true' and live.features->>'booking'='true'
   and (live.expires_at is null or live.expires_at>clock_timestamp())
   and eligible.proof->>'recipientId'=r.notification_line_user_id;
 if proof is null or coalesce(proof->>'recipientId','')!~'^U[0-9a-f]{32}$'
     or job.lease_until<=clock_timestamp() then return null;end if;
 return jsonb_build_object('recipientId',proof->>'recipientId','channelId',job.messaging_channel_id,'leaseUntil',job.lease_until);
end $fn$;

create function public.platform_finish_member_join_admin_notice(p_tenant_id uuid,p_id uuid,p_attempt integer,p_result text)
returns boolean language plpgsql security invoker set search_path='' as $fn$
begin
 if p_tenant_id is null or p_id is null or p_attempt is null or p_attempt not between 1 and 3
    or p_result is null or p_result not in ('sent','retry','failed','cancelled','uncertain') then return false;end if;
 -- Receipt processing never changes the tenant, binding or membership.
 -- An already accepted send is still recorded if permission changes after
 -- network acceptance, but a stale lease cannot write or claim it again.
 update platform_private.member_join_admin_notices
  set status=case when p_result='retry' then case when attempt_count<3 then 'pending' else 'failed' end else p_result end,
      next_attempt_at=case when p_result='retry' then clock_timestamp()+interval '2 minutes' else next_attempt_at end,
      accepted_at=case when p_result='sent' then clock_timestamp() else accepted_at end,
      lease_until=null,last_result=p_result
  where tenant_id=p_tenant_id and id=p_id and status='sending' and attempt_count=p_attempt
     and lease_until>clock_timestamp();
 return found;
end $fn$;

revoke all on function public.platform_claim_member_join_admin_notices(uuid,integer),
 public.platform_read_member_join_admin_notice(uuid,uuid,integer),
 public.platform_finish_member_join_admin_notice(uuid,uuid,integer,text)
 from public,anon,authenticated,service_role;
grant execute on function public.platform_claim_member_join_admin_notices(uuid,integer),
 public.platform_read_member_join_admin_notice(uuid,uuid,integer),
 public.platform_finish_member_join_admin_notice(uuid,uuid,integer,text)
 to service_role;
notify pgrst,'reload schema';

-- Isolated validation only. This is not a migration or a new callable RPC.
-- No operator, general grant worker or client role can write these rows.
do $guard$
begin
 if current_database() !~ '^ci_booking_[0-9a-f]{32}$' then raise exception 'DISPOSABLE_DB_REQUIRED';end if;
end $guard$;
create schema isolated_449;
revoke all on schema isolated_449 from public,anon,authenticated,service_role;
alter table qa449_claims add unique (shop,receipt,recipient);
create table isolated_449.reward_notices(
 id uuid primary key default gen_random_uuid(),
 tenant_id uuid not null, receipt uuid not null unique, member_id uuid not null,
 foreign key(tenant_id,receipt,member_id) references qa449_claims(shop,receipt,recipient),
 line_user_id text not null check(line_user_id ~ '^U[0-9a-f]{32}$'),
 request_id text generated always as ('MEMBERSHIP-REWARD-'||receipt::text) stored,
 schedule_id text generated always as ('MEMBERSHIP-REWARD-'||receipt::text) stored,
 created_by text not null default 'membership-reward-automation' check(created_by='membership-reward-automation'),
 status text not null default 'pending' check(status in ('pending','sending','cancelled','sent','failed')),
 attempt_count integer not null default 0 check(attempt_count between 0 and 3),
 updated_at timestamptz not null default clock_timestamp(),
 scheduled_for timestamptz not null default clock_timestamp()
);
alter table isolated_449.reward_notices enable row level security;
revoke all on isolated_449.reward_notices from public,anon,authenticated,service_role;
create index reward_notices_pending on isolated_449.reward_notices(tenant_id,scheduled_for,id)
 where status in ('pending','sending');

-- Retries preserve the job ID. A late worker can finish only the attempt
-- it obtained. Nothing here calls a provider or populates the legacy outbox.
create function isolated_449.claim(p_tenant uuid,p_limit integer)
returns setof isolated_449.reward_notices language plpgsql set search_path='' as $$
begin
 if p_tenant is null or p_limit is null or p_limit not between 1 and 20 then return;end if;
 update isolated_449.reward_notices set status='failed',updated_at=now()
  where tenant_id=p_tenant and status='sending' and updated_at<now()-interval '10 minutes' and attempt_count>=3;
 return query with eligible as (
  select id from isolated_449.reward_notices where tenant_id=p_tenant and attempt_count<3
   and ((status='pending' and scheduled_for<=now())
    or (status='sending' and updated_at<now()-interval '10 minutes'))
   order by scheduled_for,id for update skip locked limit p_limit
 )
 update isolated_449.reward_notices j set status='sending',updated_at=now(),attempt_count=j.attempt_count+1
 from eligible where j.id=eligible.id and j.tenant_id=p_tenant returning j.*;
end $$;
revoke all on function isolated_449.claim(uuid,integer) from public,anon,authenticated,service_role;

create function isolated_449.finish(p_tenant uuid,p_id uuid,p_attempt integer,p_state text)
returns boolean language plpgsql set search_path='' as $$
begin
 if p_state is null or p_state not in ('sent','cancelled','failed') then return false;end if;
 update isolated_449.reward_notices set status=p_state,updated_at=now()
  where tenant_id=p_tenant and id=p_id and status='sending' and attempt_count=p_attempt
    and updated_at>=now()-interval '10 minutes';
 return found;
end $$;
revoke all on function isolated_449.finish(uuid,uuid,integer,text) from public,anon,authenticated,service_role;

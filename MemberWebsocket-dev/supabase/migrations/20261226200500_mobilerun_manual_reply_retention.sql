-- TEST only. The new schedule is inactive until separately authorized.
-- Once activated, the database-local sweep is independent of the worker,
-- review switch and phone. No dispatch or external transport is involved.
-- The only durable receipt is an aggregate, not a list of images or tenants.
create table platform_private.mobilerun_manual_reply_retention (
 singleton boolean primary key default true check(singleton),
 job_id bigint,
 sweep_at timestamptz,
 sweep_pid integer,
 sweeps bigint not null default 0,
 sweep_removed integer not null default 0 check(sweep_removed between 0 and 100),
 pending boolean not null default true,
 initial_removed bigint not null default 0,
 total_removed bigint not null default 0,
 last_removed_at timestamptz
);
alter table platform_private.mobilerun_manual_reply_retention enable row level security;
revoke all on platform_private.mobilerun_manual_reply_retention from public,anon,authenticated,service_role;
-- A global bound on live permits complements the existing per-shop cap.
create index mobilerun_manual_live_permits on platform_private.mobilerun_manual_reply_evidence(expires_ms);

-- Early collection leaves two 30-second opportunities before the original
-- five-minute deadline. Skip locked rows, retain all deduplication keys,
-- and refuse collection while any eligible backlog remains. A SQL NULL
-- removes both crops from the live row, not from backups or retained WAL.
create function platform_private.mobilerun_manual_reply_prune(p_scheduled boolean)
returns integer language plpgsql set search_path='' as $$
declare
 cutoff bigint:=floor(extract(epoch from clock_timestamp())*1000)::bigint+
   case when p_scheduled then 60000 else 0 end;
 removed integer;
begin
 if not pg_try_advisory_xact_lock(1936588913,952) then return 0;end if;
 with due as (
  select operation_id from platform_private.mobilerun_manual_reply_evidence
  where frames is not null and expires_ms<=cutoff
  order by expires_ms limit 100 for update skip locked
 )
 update platform_private.mobilerun_manual_reply_evidence e set frames=null
 from due where e.operation_id=due.operation_id;
 get diagnostics removed=row_count;
 if p_scheduled or removed>0 then
  update platform_private.mobilerun_manual_reply_retention set
   total_removed=total_removed+removed,
   last_removed_at=case when removed>0 then clock_timestamp() else last_removed_at end,
   sweeps=case when p_scheduled then sweeps+1 else sweeps end,
   sweep_at=case when p_scheduled then clock_timestamp() else sweep_at end,
   sweep_pid=case when p_scheduled then pg_backend_pid() else sweep_pid end,
   sweep_removed=case when p_scheduled then removed else sweep_removed end,
   pending=case when p_scheduled then exists(
    select 1 from platform_private.mobilerun_manual_reply_evidence
    where frames is not null and expires_ms<=cutoff
   ) else pending end
  where singleton;
 end if;
 return removed;
end $$;

-- Legacy worker purges still remove expired pixels. They cannot establish
-- or refresh a scheduler heartbeat.
create or replace function platform_private.mobilerun_manual_reply_purge()
returns integer language sql set search_path='' as $$
 select platform_private.mobilerun_manual_reply_prune(false)
$$;
create function platform_private.mobilerun_manual_reply_sweep()
returns integer language sql set search_path='' as $$
 select platform_private.mobilerun_manual_reply_prune(true)
$$;

-- Require the exact enabled job, its last completed run, a matching DB
-- backend and a receipt inside that successful run. Merely calling the
-- function, deploying its definition or reusing an old job name never
-- grants capture rights. Missing scheduler history fails closed.
create function platform_private.mobilerun_manual_reply_ready(p_reserve boolean)
returns boolean language plpgsql set search_path='' as $$
declare stamp timestamptz:=clock_timestamp(); ms bigint:=floor(extract(epoch from stamp)*1000)::bigint;
begin
 if not exists(
  select 1 from platform_private.mobilerun_manual_reply_retention r
  join cron.job j on j.jobid=r.job_id
  join lateral (
   select status,job_pid,start_time,end_time,command from cron.job_run_details
   where jobid=j.jobid and end_time is not null order by runid desc limit 1
  ) last_run on true
  where r.singleton and not r.pending and r.sweep_at between stamp-interval '45 seconds' and stamp
   and j.active and j.jobname='mobilerun-manual-reply-retention' and j.schedule='30 seconds'
   and j.command='select platform_private.mobilerun_manual_reply_sweep();'
   and j.database=current_database() and j.username=current_user
   and last_run.status='succeeded' and last_run.job_pid=r.sweep_pid and last_run.command=j.command
   and r.sweep_at between last_run.start_time and last_run.end_time and last_run.end_time<=stamp
 ) then return false;end if;
 -- Do not accept a backlog that would consume the next batch, or more
 -- live operations than one sweep could ever clear. Check under the
 -- same device mutex as the original admission and store transaction.
 return not exists(select 1 from platform_private.mobilerun_manual_reply_evidence
   where frames is not null and expires_ms<=ms+30000)
  and not exists(select 1 from platform_private.mobilerun_manual_reply_evidence
   where expires_ms>ms offset case when p_reserve then 99 else 100 end limit 1);
exception when undefined_table or undefined_column or invalid_schema_name or insufficient_privilege then
 return false;
end $$;
revoke all on function platform_private.mobilerun_manual_reply_prune(boolean),
 platform_private.mobilerun_manual_reply_purge(),platform_private.mobilerun_manual_reply_sweep(),
 platform_private.mobilerun_manual_reply_ready(boolean) from public,anon,authenticated,service_role;

-- Keep the existing RPC, privileges, expiry, booking checks and ordinary
-- forwarding paths intact. Only the four manual device actions require
-- cleanup readiness, including a fresh check before final storage.
do $guard$
declare
 definition text;
 anchor constant text:=$old$ if not pg_try_advisory_xact_lock(1936588913,1) then return denied;end if;$old$;
 gate constant text:=$new$
 if p_action in ('begin','inspect','claim','store') and
    platform_private.mobilerun_manual_reply_ready(p_action='begin') is not true then return denied;end if;$new$;
begin
 definition:=pg_get_functiondef('public.mobilerun_private_reply_evidence(text,uuid,text,uuid,uuid,uuid,jsonb)'::regprocedure);
 if length(definition)-length(replace(definition,anchor,''))<>length(anchor)
 then raise exception 'MOBILERUN_MANUAL_GUARD_DRIFT';end if;
 execute replace(definition,anchor,anchor||gate);
end $guard$;

-- No old pixels may be stranded by an inactive job. Keep the keys and
-- the original deadlines. Install and deactivate in the same transaction,
-- never replace another command. Without compatible pg_cron, the manual
-- path stays closed and ordinary forwarding still works.
do $install$
declare task bigint; removed bigint;
begin
 lock table platform_private.mobilerun_manual_reply_evidence in share row exclusive mode;
 update platform_private.mobilerun_manual_reply_evidence set frames=null where frames is not null;
 get diagnostics removed=row_count;
 if to_regclass('cron.job') is not null and to_regclass('cron.job_run_details') is not null
  and exists(select 1 from pg_attribute where attrelid=to_regclass('cron.job_run_details')
    and attname='job_pid' and not attisdropped)
  and to_regprocedure('cron.alter_job(bigint,text,text,text,text,boolean)') is not null
  and (to_regprocedure('cron.schedule(text,text,text)') is not null
       or to_regprocedure('cron.schedule(name,text,text)') is not null) then
  if exists(select 1 from cron.job where jobname='mobilerun-manual-reply-retention')
   then raise exception 'MOBILERUN_MANUAL_JOB_CONFLICT';end if;
  task:=cron.schedule('mobilerun-manual-reply-retention','30 seconds',
   'select platform_private.mobilerun_manual_reply_sweep();');
  if not exists(select 1 from cron.job where jobid=task and jobname='mobilerun-manual-reply-retention')
   then raise exception 'MOBILERUN_MANUAL_JOB_MISMATCH';end if;
  perform cron.alter_job(job_id=>task,active=>false);
  if not exists(select 1 from cron.job where jobid=task and active is false)
   then raise exception 'MOBILERUN_MANUAL_JOB_NOT_DISABLED';end if;
 end if;
 insert into platform_private.mobilerun_manual_reply_retention(job_id,initial_removed,total_removed,last_removed_at)
 values(task,removed,removed,case when removed>0 then clock_timestamp() end);
end $install$;

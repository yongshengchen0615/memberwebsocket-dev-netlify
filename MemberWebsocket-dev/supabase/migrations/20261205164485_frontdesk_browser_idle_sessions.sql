-- Idle metadata supplements the existing, separately verified LINE credential
-- and current merchant authorization. It is never a login credential itself.
create table platform_private.frontdesk_browser_idle_sessions (
  key_hash text primary key check (key_hash ~ '^[a-f0-9]{64}$'),
  actor_hash text not null check (actor_hash ~ '^[a-f0-9]{64}$'),
  channel_id text not null check (channel_id ~ '^[0-9]{5,30}$'),
  last_activity_at timestamptz not null,
  ended_at timestamptz
);
alter table platform_private.frontdesk_browser_idle_sessions enable row level security;
revoke all on platform_private.frontdesk_browser_idle_sessions from public,anon,authenticated,service_role;
create index frontdesk_browser_idle_sessions_activity_idx
  on platform_private.frontdesk_browser_idle_sessions(last_activity_at);

create function public.platform_frontdesk_browser_idle_session(
 p_key_hash text,p_actor text,p_channel text,p_operation text)
returns boolean language plpgsql security definer set search_path='' as $fn$
declare
 caller_hash text;
 checked_at timestamptz:=clock_timestamp();
begin
 if coalesce(p_key_hash,'') !~ '^[a-f0-9]{64}$' or coalesce(p_actor,'') !~ '^U[0-9a-f]{32}$'
    or coalesce(p_channel,'') !~ '^[0-9]{5,30}$' then return false; end if;
 caller_hash:=encode(sha256(convert_to('frontdesk-browser-session:'||p_actor,'UTF8')),'hex');
 if p_operation='begin' then
  -- Cleanup is bounded and never on the high-frequency background read path.
  delete from platform_private.frontdesk_browser_idle_sessions
   where key_hash in (
    select key_hash from platform_private.frontdesk_browser_idle_sessions
     where key_hash<>p_key_hash and last_activity_at < checked_at-interval '1 day'
     order by last_activity_at limit 10 for update skip locked
   );
  insert into platform_private.frontdesk_browser_idle_sessions(key_hash,actor_hash,channel_id,last_activity_at)
    values (p_key_hash,caller_hash,p_channel,checked_at) on conflict do nothing;
  if found then return true; end if;
  -- A bootstrap can commit the marker before its business response is lost.
  -- Accept only that still-active marker and do not extend its lifetime.
  checked_at:=clock_timestamp();
 end if;
 if p_operation in ('begin','check') then
  return exists(select 1 from platform_private.frontdesk_browser_idle_sessions
   where key_hash=p_key_hash and actor_hash=caller_hash and channel_id=p_channel
    and ended_at is null and last_activity_at>checked_at-interval '30 minutes');
 end if;
 if p_operation='touch' then
  update platform_private.frontdesk_browser_idle_sessions
    set last_activity_at=greatest(last_activity_at,checked_at)
    where key_hash=p_key_hash and actor_hash=caller_hash and channel_id=p_channel
     and ended_at is null and last_activity_at>checked_at-interval '30 minutes';
  return found;
 end if;
 if p_operation='end' then
  update platform_private.frontdesk_browser_idle_sessions set ended_at=checked_at
    where key_hash=p_key_hash and actor_hash=caller_hash and channel_id=p_channel and ended_at is null;
  return found;
 end if;
 return false;
end $fn$;
revoke all on function public.platform_frontdesk_browser_idle_session(text,text,text,text) from public,anon,authenticated;
grant execute on function public.platform_frontdesk_browser_idle_session(text,text,text,text) to service_role;
notify pgrst,'reload schema';

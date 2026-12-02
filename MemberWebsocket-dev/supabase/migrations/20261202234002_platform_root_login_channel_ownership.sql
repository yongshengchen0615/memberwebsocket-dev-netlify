-- Never stage another merchant's currently active admin Login Channel.
-- New isolated assignments are already unique on login_channel_id.
create or replace function platform_private.reject_root_admin_channel_collision()
returns trigger language plpgsql set search_path='' as $fn$
begin
 if exists (
  select 1 from platform_private.tenants existing
  where existing.id<>new.tenant_id
    and existing.line_config->>'adminChannelId'=new.login_channel_id
 ) then
  raise exception 'LINE_CHANNEL_IN_USE';
 end if;
 return new;
end $fn$;
revoke all on function platform_private.reject_root_admin_channel_collision() from public,anon,authenticated;
drop trigger if exists root_admin_line_channel_collision on platform_private.root_admin_line_assignments;
create trigger root_admin_line_channel_collision
before insert or update of login_channel_id on platform_private.root_admin_line_assignments
for each row execute function platform_private.reject_root_admin_channel_collision();

-- Generated with Supabase CLI, ordered after its root-assignment prerequisites.
-- Merchant ownership and qualification remain enforced by the existing writers.
-- A root-created assignment must not keep an obsolete Channel after the owner
-- saves a replacement through the existing atomic Login/notification transaction.
create or replace function platform_private.sync_merchant_admin_line_assignment()
returns trigger language plpgsql set search_path='' as $fn$
begin
 if new.updated_by is distinct from new.owner_line_user_id
   or (new.line_config->>'adminChannelId' is not distinct from old.line_config->>'adminChannelId'
    and new.line_config->>'adminLiffId' is not distinct from old.line_config->>'adminLiffId')
 then return new; end if;
 if not coalesce(new.line_config->>'adminChannelId' ~ '^[0-9]{5,30}$',false)
   or not coalesce(new.line_config->>'adminLiffId' ~
     ('^'||(new.line_config->>'adminChannelId')||'-[A-Za-z0-9_-]+$'),false)
 then return new; end if;
 if exists(select 1 from platform_private.root_admin_line_assignments a
   where a.tenant_id<>new.id and a.login_channel_id=new.line_config->>'adminChannelId')
 then raise exception 'LINE_CHANNEL_IN_USE'; end if;
 update platform_private.root_admin_line_assignments
 set login_channel_id=new.line_config->>'adminChannelId',confirmed_at=clock_timestamp()
 where tenant_id=new.id;
 return new;
end $fn$;
revoke all on function platform_private.sync_merchant_admin_line_assignment() from public,anon,authenticated;
drop trigger if exists merchant_admin_line_assignment_sync on platform_private.tenants;
create trigger merchant_admin_line_assignment_sync
after update of line_config on platform_private.tenants
for each row execute function platform_private.sync_merchant_admin_line_assignment();

-- Update only cosmetic LINE display names from server-verified LINE identity.
-- The API entrypoints authenticate the ID token before calling either RPC.
-- Revoke direct client access: neither RPC verifies an ID token itself.
begin;

create or replace function public.platform_sync_verified_admin_name(
  p_actor text, p_display_name text
) returns boolean
language plpgsql
set search_path = ''
as $function$
declare v_name text := btrim(coalesce(p_display_name, ''));
begin
  if p_actor is null or p_actor !~ '^U[0-9a-f]{32}$'
     or char_length(v_name) not between 1 and 120
     or v_name in ('LINE 使用者', 'LINE 管理員')
     or v_name ~ '[[:cntrl:]]'
  then return false; end if;

  -- No INSERT, permission edits, status changes, or version increments.
  -- The LINE user id, not display name, is the stable identity key.
  update platform_private.admin_qualifications
     set display_name = left(v_name, 100), updated_at = clock_timestamp()
   where applicant_line_user_id = p_actor
     and display_name is distinct from left(v_name, 100);

  update platform_private.merchant_admin_grants
     set display_name = left(v_name, 100)
   where login_line_user_id = p_actor
     and display_name is distinct from left(v_name, 100);

  update public.admins
     set display_name = left(v_name, 120), updated_at = clock_timestamp()
   where line_user_id = p_actor
     and display_name is distinct from left(v_name, 120);

  return true;
end;
$function$;

create or replace function public.platform_sync_verified_frontdesk_name(
  p_tenant_id uuid, p_actor text, p_channel_id text,
  p_issued_at timestamptz, p_display_name text
) returns boolean
language plpgsql
set search_path = ''
as $function$
declare
  t platform_private.tenants;
  cfg jsonb;
  v_name text := btrim(coalesce(p_display_name, ''));
  v_changed integer;
begin
  if p_tenant_id is null or p_actor is null or p_actor !~ '^U[0-9a-f]{32}$'
     or char_length(v_name) not between 1 and 120
     or v_name in ('LINE 使用者', 'LINE 管理員')
     or v_name ~ '[[:cntrl:]]'
  then return false; end if;

  t := platform_private.frontdesk_tenant(p_tenant_id);
  cfg := t.module_line->'booking'->'frontdesk';
  if cfg->>'enabled' is distinct from 'true'
     or p_channel_id is distinct from cfg->>'loginChannelId'
     or p_issued_at is null or not isfinite(p_issued_at)
     or p_issued_at > clock_timestamp() + interval '60 seconds'
     or p_issued_at <= coalesce(t.access_revoked_before, '-infinity'::timestamptz)
     or p_issued_at <= coalesce((cfg->>'featureRevokedBefore')::timestamptz, '-infinity'::timestamptz)
  then return false; end if;

  -- A name update never creates staff, grants review access or reactivates a
  -- suspended identity. Tenant AND login channel AND actor must all match.
  update platform_private.frontdesk_staff
     set display_name = v_name, updated_at = clock_timestamp()
   where tenant_id = t.id and login_channel_id = p_channel_id
     and line_user_id = p_actor and status in ('pending', 'approved')
     and p_issued_at > coalesce(access_revoked_before, '-infinity'::timestamptz)
     and display_name is distinct from v_name;
  get diagnostics v_changed = row_count;
  return v_changed > 0;
end;
$function$;

revoke all on function public.platform_sync_verified_admin_name(text,text)
  from public, anon, authenticated;
grant execute on function public.platform_sync_verified_admin_name(text,text)
  to service_role;
revoke all on function public.platform_sync_verified_frontdesk_name(uuid,text,text,timestamptz,text)
  from public, anon, authenticated;
grant execute on function public.platform_sync_verified_frontdesk_name(uuid,text,text,timestamptz,text)
  to service_role;

commit;

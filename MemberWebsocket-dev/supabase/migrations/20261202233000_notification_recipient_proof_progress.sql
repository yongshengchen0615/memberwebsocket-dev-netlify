-- AC-RECIPIENT-PROGRESS-001..005: report proof stage to the verified
-- merchant actor only. A status read never activates or grants a recipient.
create or replace function public.platform_notification_recipient_progress(
  p_actor text, p_tenant_id uuid, p_issued_at timestamptz, p_code_hash text
) returns jsonb language plpgsql stable set search_path = '' as $$
declare
  c platform_private.merchant_notification_challenges;
begin
  if not platform_private.notification_admin_allowed(p_actor, p_tenant_id, p_issued_at)
  then raise exception 'BUSINESS_FORBIDDEN'; end if;
  if p_code_hash is null or p_code_hash !~ '^[0-9a-f]{64}$'
  then raise exception 'PLATFORM_INVALID_INPUT'; end if;

  select * into c from platform_private.merchant_notification_challenges
   where code_hash = p_code_hash
     and tenant_id = p_tenant_id and login_line_user_id = p_actor;
  if not found or c.used_at is not null or c.expires_at <= clock_timestamp()
  then return jsonb_build_object('state', 'expired'); end if;

  if not exists (
    select 1 from platform_private.merchant_notification_login n
    where n.tenant_id = p_tenant_id and n.messaging_channel_id = c.messaging_channel_id
      and n.login_channel_id = c.login_channel_id and n.login_liff_id = c.login_liff_id
  ) or not exists (
    select 1 from platform_private.module_notification_routes r
    where r.tenant_id = p_tenant_id and r.feature = 'booking' and r.purpose = 'admin'
      and r.mode = 'custom' and r.channel_id = c.messaging_channel_id
  ) then return jsonb_build_object('state', 'stale'); end if;

  if c.candidate_recipient_id is null or c.proved_at is null
  then return jsonb_build_object('state', 'pending'); end if;
  return jsonb_build_object('state', 'verified');
end $$;
revoke all on function public.platform_notification_recipient_progress(text,uuid,timestamptz,text)
  from public, anon, authenticated;
grant execute on function public.platform_notification_recipient_progress(text,uuid,timestamptz,text)
  to service_role;

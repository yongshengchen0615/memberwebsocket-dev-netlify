-- AC-001..005: one merchant-scoped, all-or-nothing shared Login + admin-notice save.
-- Both existing RPCs run in the SAME PostgreSQL transaction. The second
-- failure rolls back the first write, audit and idempotency row as well.
-- Deterministic child ids keep uncertain-response retries idempotent.
create or replace function public.platform_save_shared_login_with_admin_notice(
 p_actor text, p_tenant_id uuid, p_issued_at timestamptz,
 p_expected_version integer, p_request_id uuid, p_payload_hash text,
 p_admin_channel_id text, p_admin_liff_id text, p_trusted_channel_id text,
 p_mode text, p_channel_id text, p_envelope jsonb
) returns jsonb
language plpgsql
set search_path to ''
as $function$
declare
 snapshot jsonb;
begin
 if p_request_id is null or p_expected_version is null or p_expected_version < 1
    or p_expected_version = 2147483647
    or p_mode is null or p_mode not in ('custom','disabled')
    or (p_mode = 'custom' and
      (p_channel_id is null or p_channel_id !~ '^[0-9]{5,30}$'
       or p_envelope is null))
    or (p_mode = 'disabled' and (p_channel_id is not null or p_envelope is not null))
 then raise exception 'PLATFORM_INVALID_INPUT'; end if;

 snapshot := public.platform_save_shared_login_for_merchant(
  p_actor,p_tenant_id,p_issued_at,p_expected_version,
  md5(p_request_id::text || ':shared-login')::uuid,p_payload_hash,
  p_admin_channel_id,p_admin_liff_id,p_trusted_channel_id
 );
 -- Existing notification RPC checks the booking grant, the approved owner,
 -- current business state, version and replay. It never accepts another
 -- merchant or purpose. Both calls are one statement / transaction.
 return public.platform_save_notification_route(
  p_actor,'booking','admin',p_mode,p_expected_version+1,
  md5(p_request_id::text || ':admin-notification')::uuid,
  p_payload_hash,p_channel_id,p_envelope
 );
end
$function$;

revoke all on function public.platform_save_shared_login_with_admin_notice(
 text,uuid,timestamptz,integer,uuid,text,text,text,text,text,text,jsonb
) from public,anon,authenticated;
grant execute on function public.platform_save_shared_login_with_admin_notice(
 text,uuid,timestamptz,integer,uuid,text,text,text,text,text,text,jsonb
) to service_role;

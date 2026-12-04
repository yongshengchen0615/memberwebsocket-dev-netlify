-- Cosmetic profile sync from the current, server-verified staff OA response.
-- Reuse the existing self-scope guards after checking the same merchant route
-- and observed name; a slow request cannot overwrite a concurrent name update.
create function public.platform_sync_current_frontdesk_name(
 p_tenant_id uuid,p_actor text,p_channel_id text,p_issued_at timestamptz,
 p_display_name text,p_expected_name text,p_messaging_channel_id text,p_revision integer
) returns boolean
language plpgsql
security invoker
set search_path=''
as $function$
declare
 t platform_private.tenants;
 cfg jsonb;
 v_current_name text;
begin
 if p_tenant_id is null or p_actor is null or p_actor !~ '^U[0-9a-f]{32}$'
    or p_channel_id is null or p_messaging_channel_id is null or p_revision is null
 then return false; end if;
 -- Serializes this verification against a merchant route or feature change.
 t:=platform_private.frontdesk_tenant(p_tenant_id);
 cfg:=t.module_line->'booking'->'frontdesk';
 if cfg->>'enabled' is distinct from 'true'
    or cfg->>'loginChannelId' is distinct from p_channel_id
    or cfg->>'messagingChannelId' is distinct from p_messaging_channel_id
    or cfg->'revision' is distinct from to_jsonb(p_revision)
 then return false; end if;

 select s.display_name into v_current_name
 from platform_private.frontdesk_staff s
 where s.tenant_id=t.id and s.login_channel_id=p_channel_id and s.line_user_id=p_actor
   and s.status in ('pending','approved')
 for update;
 if not found or v_current_name is distinct from p_expected_name then return false; end if;

 return public.platform_sync_verified_frontdesk_name(
  p_tenant_id,p_actor,p_channel_id,p_issued_at,p_display_name
 );
end;
$function$;
revoke all on function public.platform_sync_current_frontdesk_name(uuid,text,text,timestamptz,text,text,text,integer)
 from public,anon,authenticated;
grant execute on function public.platform_sync_current_frontdesk_name(uuid,text,text,timestamptz,text,text,text,integer)
 to service_role;
notify pgrst,'reload schema';

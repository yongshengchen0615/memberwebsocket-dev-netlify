-- Match the operational snapshot entry without changing the canonical dismissal transaction.
create or replace function public.platform_root_native_receipt_dismiss(
 p_slug text,p_session_hash text,p_receipt_id text,p_expected timestamptz
) returns boolean language plpgsql volatile security definer set search_path='' as $fn$
declare access jsonb; t platform_private.tenants;
begin
 if p_receipt_id is null or p_receipt_id !~* '^BR-[a-f0-9]{32}$'
    or p_expected is null or not isfinite(p_expected)
 then raise exception 'PLATFORM_INVALID_INPUT'; end if;
 access:=public.platform_root_merchant_workbench_session(p_slug,'admin',p_session_hash);
 select * into strict t from platform_private.tenants where id=(access->>'tenantId')::uuid;
 access:=platform_private.lock_root_native_workbench_session_target(p_slug,'admin',p_session_hash,t.id,t.runtime_schema);
 select * into strict t from platform_private.tenants where id=t.id;
 if (access->'settingsOnly')='true'::jsonb or t.features->'booking' is distinct from 'true'::jsonb
    or not (t.features->'points' is not distinct from 'true'::jsonb
      or t.features->'events' is not distinct from 'true'::jsonb
      or t.features->'calendar' is not distinct from 'true'::jsonb)
 then raise exception 'PLATFORM_FEATURE_DISABLED'; end if;
 return platform_private.dismiss_snapshot_receipt(t.runtime_schema,p_receipt_id,p_expected,
   access->>'actor',(access->>'sessionExpiresAt')::timestamptz);
end $fn$;
revoke all on function public.platform_root_native_receipt_dismiss(text,text,text,timestamptz) from public,anon,authenticated;
grant execute on function public.platform_root_native_receipt_dismiss(text,text,text,timestamptz) to service_role;
notify pgrst,'reload schema';

-- Both callers authorize their own actor. No externally callable core.
create function platform_private.dismiss_snapshot_receipt(
 s text,rid text,expected timestamptz,actor text,expires timestamptz
) returns boolean language plpgsql volatile set search_path='' as $fn$
declare m uuid; r record; affected integer;
begin
 execute format('select member_id from %I.booking_receipts where receipt_id=$1',s) into m using rid;
 if m is null then raise exception 'RECEIPT_NOT_FOUND'; end if;
 execute format('select 1 from %I.members where id=$1 for update',s) using m;
 execute format('select id,member_id,submission_mode,booking_id,status,failure_reason,updated_at,object_path
   from %I.booking_receipts where receipt_id=$1 for update',s) into r using rid;
 if expires is not null and expires<=clock_timestamp() then raise exception 'WORKBENCH_SESSION_INVALID'; end if;
 if r.id is null or r.member_id is distinct from m then raise exception 'RECEIPT_NOT_FOUND'; end if;
 if r.status='failed' and r.failure_reason='admin-dismissed' then return true; end if;
 if r.submission_mode is distinct from 'accessible' or r.booking_id is not null
    or r.status is distinct from 'awaiting_review' then raise exception 'RECEIPT_NOT_PENDING'; end if;
 if expected is null or r.updated_at is distinct from expected then raise exception 'BOOKING_CONFLICT'; end if;
 execute format($change$
   update %I.booking_receipts set status='failed',failure_reason='admin-dismissed',updated_at=now()
     where id=$1 and updated_at=$2
 $change$,s) using r.id,expected;
 get diagnostics affected = row_count;
 if affected<>1 then raise exception 'BOOKING_CONFLICT'; end if;
 execute format($queue$
   insert into %I.booking_receipt_cleanup_queue(object_path,reason)
   values($1,'admin-dismissed') on conflict(object_path) do nothing
 $queue$,s) using r.object_path;
 execute format($audit$
   insert into %1$I.audit_logs(audit_id,actor_line_user_id,actor_role,action,target_type,target_id,result,detail)
   values(%1$I.new_public_id('AUD'),$1,'admin','admin.booking.receipt.dismiss','receipt',$2,'success','{}')
 $audit$,s) using actor,rid;
 return true;
end $fn$;
revoke all on function platform_private.dismiss_snapshot_receipt(text,text,timestamptz,text,timestamptz)
 from public,anon,authenticated,service_role;

-- The existing merchant RPC is still service-only and still checks its own
-- active merchant administrator. The root is never added to tenant admins.
create function platform_private.install_shared_snapshot_dismiss(s text)
returns void language plpgsql security definer set search_path='' as $install$
begin
 if s !~ '^business_[a-f0-9]{32}$' or
    to_regprocedure(format('%I.dismiss_accessible_receipt_request(text,timestamptz,text)',s)) is null
 then raise exception 'SNAPSHOT_DISMISS_INSTALL_CONTRACT'; end if;
 execute format($install_sql$
   create or replace function %1$I.dismiss_accessible_receipt_request(
      p_receipt_id text,p_expected_updated_at timestamptz,p_actor text
   ) returns boolean language plpgsql volatile security definer set search_path='' as $merchant$
   begin
    perform 1 from %1$I.admins where line_user_id=p_actor and role='admin' and status='active';
    if not found then raise exception 'ADMIN_REQUIRED'; end if;
    return platform_private.dismiss_snapshot_receipt(%1$L,p_receipt_id,p_expected_updated_at,p_actor,null);
   end $merchant$
 $install_sql$,s);
 execute format('revoke all on function %I.dismiss_accessible_receipt_request(text,timestamptz,text) from public,anon,authenticated',s);
 execute format('grant execute on function %I.dismiss_accessible_receipt_request(text,timestamptz,text) to service_role',s);
end $install$;
revoke all on function platform_private.install_shared_snapshot_dismiss(text)
 from public,anon,authenticated,service_role;

do $upgrade$
declare s text;
begin
 for s in select runtime_schema from platform_private.tenants where runtime_schema is not null order by runtime_schema loop
  perform platform_private.install_shared_snapshot_dismiss(s);
 end loop;
end $upgrade$;

alter function public.platform_provision_business(uuid) rename to platform_provision_before_shared_snapshot_dismiss;
revoke all on function public.platform_provision_before_shared_snapshot_dismiss(uuid) from public,anon,authenticated,service_role;
create function public.platform_provision_business(p_tenant_id uuid)
returns void language plpgsql security definer set search_path='' as $provision$
declare s text;
begin
 perform public.platform_provision_before_shared_snapshot_dismiss(p_tenant_id);
 select runtime_schema into strict s from platform_private.tenants where id=p_tenant_id;
 perform platform_private.install_shared_snapshot_dismiss(s);
end $provision$;
revoke all on function public.platform_provision_business(uuid) from public,anon,authenticated;
grant execute on function public.platform_provision_business(uuid) to service_role;

create function public.platform_root_native_receipt_dismiss(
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
    or t.features->'points' is distinct from 'true'::jsonb
 then raise exception 'PLATFORM_FEATURE_DISABLED'; end if;
 return platform_private.dismiss_snapshot_receipt(t.runtime_schema,p_receipt_id,p_expected,
   access->>'actor',(access->>'sessionExpiresAt')::timestamptz);
end $fn$;
revoke all on function public.platform_root_native_receipt_dismiss(text,text,text,timestamptz) from public,anon,authenticated;
grant execute on function public.platform_root_native_receipt_dismiss(text,text,text,timestamptz) to service_role;
notify pgrst,'reload schema';

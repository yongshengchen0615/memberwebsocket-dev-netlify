-- Notification grants authorize receipt only; never insert them into tenant admins.
-- Each tenant-local view pins its own runtime schema; callers cannot supply a
-- different business identifier to select notification recipients.
create or replace function platform_private.notification_manager_recipients(p_schema text)
returns table(line_user_id text) language sql stable set search_path='' as $fn$
 select g.login_line_user_id
 from platform_private.tenants t
 join platform_private.merchant_admin_grants g on g.tenant_id=t.id
 join platform_private.merchant_notification_login n on n.tenant_id=t.id
 where t.runtime_schema=p_schema and g.role='notification_admin' and g.state='active'
  and public.platform_notification_delivery_recipient(t.id,g.login_line_user_id,n.messaging_channel_id) is not null
$fn$;
revoke all on function platform_private.notification_manager_recipients(text) from public,anon,authenticated;
grant execute on function platform_private.notification_manager_recipients(text) to service_role;

-- Follow the existing tenant-local subscription boundary. Business template
-- functions must not reference control-plane schemas, including private helpers.
create or replace function platform_private.install_notification_manager_view(p_schema text)
returns void language plpgsql set search_path='' as $fn$
begin
 if p_schema !~ '^business_[a-f0-9]{32}$' or not exists(
  select 1 from platform_private.tenants where runtime_schema=p_schema)
 then raise exception 'INVALID_NOTIFICATION_RUNTIME_SCHEMA';end if;
 execute format('create or replace view %I.notification_manager_recipients with (security_invoker=true,security_barrier=true) as select line_user_id from platform_private.notification_manager_recipients(%L)',p_schema,p_schema);
 execute format('revoke all on %I.notification_manager_recipients from public,anon,authenticated',p_schema);
 execute format('grant select on %I.notification_manager_recipients to service_role',p_schema);
end $fn$;
revoke all on function platform_private.install_notification_manager_view(text) from public,anon,authenticated,service_role;
do $views$ declare t record;begin
 for t in select runtime_schema from platform_private.tenants where runtime_schema is not null loop
  perform platform_private.install_notification_manager_view(t.runtime_schema);
 end loop;
end $views$;

do $install$
declare tpl jsonb;f jsonb;items jsonb:='[]';def text;t record;changed integer:=0;source_pos integer;
 old_guard text:=$old$        and a.role = 'admin'
    );$old$;
 new_guard text:=$new$        and a.role = 'admin'
    )
    and not exists (
      select 1 from public.notification_manager_recipients m where m.line_user_id=q.recipient
    );$new$;
 old_modification text:=$old$from public.admins
        where status='active' and role='admin' and line_user_id ~ '^U[0-9a-f]{32}$'$old$;
 new_modification text:=$new$from (
          select line_user_id from public.admins
          where status='active' and role='admin' and line_user_id ~ '^U[0-9a-f]{32}$'
          union
          select line_user_id from public.notification_manager_recipients
        ) r$new$;
begin
 select snapshot into strict tpl from platform_private.business_templates
 where version='business-v1-20261019' for update;
 for f in select value from jsonb_array_elements(tpl->'functions') loop
  if f->>'name' in ('claim_booking_notifications','notice_enqueue') then
   def:=f->>'definition';
   if position('public.notification_manager_recipients' in def)=0 then
    if f->>'name'='claim_booking_notifications' then
     if position(old_guard in def)=0 then raise exception 'NOTIFICATION_CLAIM_GUARD_SOURCE_DRIFT';end if;
     def:=replace(def,old_guard,new_guard);
    else
     source_pos:=position(old_modification in def);
     if source_pos=0 or position($context$notification_coalesce_key,now()+interval '15 seconds'$context$ in right(left(def,source_pos-1),180))=0
     then raise exception 'NOTIFICATION_COALESCING_SOURCE_DRIFT';end if;
     -- Enqueue member edits in the booking transaction itself. Keep the
     -- existing partial unique index, 15-second delay, lifecycle suppression
     -- and retry behavior instead of copying mutable owner rows later.
     -- Replace only the coalesced branch's source. In particular, preserve
     -- the deployed message-size setting (older 2200 / current 8000).
     def:=overlay(def placing new_modification from source_pos for length(old_modification));
    end if;
   end if;
   f:=jsonb_set(f,'{definition}',to_jsonb(def));changed:=changed+1;
   for t in select runtime_schema from platform_private.tenants where runtime_schema is not null loop
    execute platform_private.business_sql(def,t.runtime_schema);
   end loop;
  end if;
  items:=items||jsonb_build_array(f);
 end loop;
 if changed<>2 then raise exception 'NOTIFICATION_DELIVERY_TEMPLATE_MISSING';end if;
 update platform_private.business_templates set snapshot=jsonb_set(tpl,'{functions}',items)
 where version='business-v1-20261019';
end $install$;

-- Preserve the complete current provisioning chain and install the scoped view
-- after its existing blueprint/entitlement/booking installers finish.
do $wrap$ begin
 if to_regprocedure('public.platform_provision_business_before_notification_delivery(uuid)') is null then
  alter function public.platform_provision_business(uuid) rename to platform_provision_business_before_notification_delivery;
 end if;
end $wrap$;
revoke all on function public.platform_provision_business_before_notification_delivery(uuid) from public,anon,authenticated,service_role;
create or replace function public.platform_provision_business(p_tenant_id uuid)
returns void language plpgsql security definer set search_path='' as $fn$
declare s text;begin
 perform public.platform_provision_business_before_notification_delivery(p_tenant_id);
 select runtime_schema into strict s from platform_private.tenants where id=p_tenant_id;
 perform platform_private.install_notification_manager_view(s);
end $fn$;
revoke all on function public.platform_provision_business(uuid) from public,anon,authenticated;
grant execute on function public.platform_provision_business(uuid) to service_role;
notify pgrst,'reload schema';

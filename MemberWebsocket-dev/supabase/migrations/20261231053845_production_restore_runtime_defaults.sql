-- A retained release ledger does not recreate missing singleton rows.
-- Do not recreate an identity generation over an existing binding, or
-- unstick old deliveries. A partial reset needs separate reconciliation.
do $repair$
begin
  if (not exists (select from platform_private.member_join_notice_epoch)
      and exists (select from platform_private.member_join_admin_notices
                  where status in ('pending','sending','uncertain')))
    or (not exists (select from platform_private.default_frontdesk_notification)
      and (exists (select from platform_private.frontdesk_notification_proofs)
        or exists (select from platform_private.frontdesk_notification_source where mode='default')))
    or (not exists (select from platform_private.shared_frontdesk_portal)
      and (exists (select from platform_private.shared_frontdesk_staff)
        or exists (select from platform_private.shared_frontdesk_stores)
        or exists (select from platform_private.shared_frontdesk_grants)
        or exists (select from platform_private.shared_frontdesk_merchant_consents)))
    or (not exists (select from platform_private.merchant_frontdesk_shared_source)
      and exists (select from platform_private.merchant_frontdesk_shared_choices)) then
    raise exception 'RUNTIME_DEFAULTS_REQUIRE_RECONCILIATION';
  end if;

  insert into platform_private.default_frontdesk_notification(singleton,enabled)
    values (true,false) on conflict (singleton) do nothing;
  insert into platform_private.shared_frontdesk_portal(singleton,enabled)
    values (true,false) on conflict (singleton) do nothing;
  insert into platform_private.merchant_frontdesk_shared_source(singleton,tenant_id)
    values (true,null) on conflict (singleton) do nothing;

  -- Use the repair time, never the historical migration timestamp.
  -- The existing worker still validates the tenant, admission and recipient.
  insert into platform_private.member_join_notice_epoch(singleton,enabled_at)
    values (true,clock_timestamp()) on conflict (singleton) do nothing;
end $repair$;

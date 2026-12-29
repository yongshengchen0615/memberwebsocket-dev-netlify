-- Add copy authorization to the already tenant/OA-bound private delivery lookup.
-- Notification-only recipients keep the same notification, not booking access.
create or replace function public.platform_notification_delivery_recipient(
 p_tenant_id uuid,p_actor text,p_messaging_channel_id text
) returns jsonb language sql stable set search_path='' as $fn$
 select jsonb_build_object(
   'recipientId',r.notification_line_user_id,
   'adminLiffId',case
     when t.line_config->>'adminChannelId' ~ '^[0-9]{10}$'
       and t.line_config->>'adminLiffId' ~
         ('^'||(t.line_config->>'adminChannelId')||'-[A-Za-z0-9_-]+$')
     then t.line_config->>'adminLiffId'
     else (select d.admin_liff_id from platform_private.default_admin_login d where d.singleton)
   end,
   'bookingCopyAllowed',coalesce(t.owner_line_user_id=p_actor
     and t.features->'booking'='true'::jsonb
     and (g.feature_grants is null or g.feature_grants->'booking'='true'::jsonb),false)
 )
 from platform_private.merchant_notification_recipients r
 join platform_private.tenants t on t.id=r.tenant_id
 left join platform_private.merchant_owner_permissions g
   on g.tenant_id=t.id and g.owner_line_user_id=t.owner_line_user_id
 join platform_private.merchant_notification_login n on n.tenant_id=r.tenant_id
 join platform_private.module_notification_routes route on route.tenant_id=r.tenant_id
   and route.feature='booking' and route.purpose='admin'
 where r.tenant_id=p_tenant_id and r.login_line_user_id=p_actor and r.status='active'
  and r.messaging_channel_id=p_messaging_channel_id
  and n.messaging_channel_id=p_messaging_channel_id
  and route.mode='custom' and route.channel_id=p_messaging_channel_id
  and platform_private.notification_admin_allowed(p_actor,p_tenant_id,clock_timestamp() + interval '1 second')
$fn$;
revoke all on function public.platform_notification_delivery_recipient(uuid,text,text) from public,anon,authenticated;
grant execute on function public.platform_notification_delivery_recipient(uuid,text,text) to service_role;

-- Any still-running legacy Edge instance knows only this custom route reader.
-- Never let it recover the old custom credential for an explicitly shared
-- selection. Current dispatch authorizes the actual outbox job via
-- platform_frontdesk_notification_claim_route and does not use this fallback.
create or replace function public.platform_notification_credentials(p_tenant_id uuid,p_feature text)
returns jsonb language sql security invoker set search_path='' as $fn$
 select coalesce(jsonb_object_agg(n.purpose,jsonb_build_object('mode',n.mode,'envelope',n.envelope)),'{}'::jsonb)
 from platform_private.module_notification_routes n join platform_private.tenants t on t.id=n.tenant_id
 where n.tenant_id=p_tenant_id and n.feature=p_feature and t.status='active'
 and (t.expires_at is null or t.expires_at>clock_timestamp()) and t.features->>p_feature='true'
 and not (n.purpose='frontdesk' and exists(
  select 1 from platform_private.frontdesk_notification_source s
  where s.tenant_id=t.id and s.mode in ('default','borrowed')));
$fn$;
revoke all on function public.platform_notification_credentials(uuid,text) from public,anon,authenticated;
grant execute on function public.platform_notification_credentials(uuid,text) to service_role;
-- A legacy worker could have already loaded a custom token before selection
-- changed. Its old dispatch authorization must also refuse the shared route.
do $guard$
declare def text;
begin
 select pg_get_functiondef('public.platform_frontdesk_delivery(uuid,text)'::regprocedure) into strict def;
 if strpos(def,'FUNCTION public.platform_frontdesk_delivery(')=0 then raise exception 'LEGACY_FRONTDESK_DELIVERY_DRIFT';end if;
 execute replace(def,'FUNCTION public.platform_frontdesk_delivery(','FUNCTION platform_private.frontdesk_authorized_delivery(');
 select pg_get_functiondef('public.platform_frontdesk_notification_claim_route(uuid,text,uuid,integer)'::regprocedure) into strict def;
 if strpos(def,'public.platform_frontdesk_delivery(p_tenant_id,p_actor)')=0 then raise exception 'CURRENT_FRONTDESK_DELIVERY_DRIFT';end if;
 execute replace(def,'public.platform_frontdesk_delivery(p_tenant_id,p_actor)','platform_private.frontdesk_authorized_delivery(p_tenant_id,p_actor)');
end $guard$;
create or replace function public.platform_frontdesk_delivery(p_tenant_id uuid,p_actor text)
returns jsonb language plpgsql security invoker set search_path='' as $fn$
begin
 if exists(select 1 from platform_private.frontdesk_notification_source s
   where s.tenant_id=p_tenant_id and s.mode in ('default','borrowed')) then return '{"allowed":false}';end if;
 return platform_private.frontdesk_authorized_delivery(p_tenant_id,p_actor);
end $fn$;
revoke all on function platform_private.frontdesk_authorized_delivery(uuid,text),public.platform_frontdesk_delivery(uuid,text)
 from public,anon,authenticated;
grant execute on function platform_private.frontdesk_authorized_delivery(uuid,text),public.platform_frontdesk_delivery(uuid,text)
 to service_role;
notify pgrst,'reload schema';

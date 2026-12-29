-- The receiving shop may adopt the root-selected entrance through its existing
-- frontdesk settings grant. Root source assignments and operations grants are unchanged.
create or replace function public.platform_merchant_frontdesk_shared_choice(
 p_actor text,p_tenant_id uuid,p_issued_at timestamptz,p_action text,p_enabled boolean,p_source_version integer
) returns jsonb language plpgsql security definer set search_path='' as $f$
declare t platform_private.tenants;c platform_private.merchant_frontdesk_shared_source;
 choice platform_private.merchant_frontdesk_shared_choices;r jsonb;active boolean;ready boolean;selected boolean;
begin
 if p_action is null or p_action not in ('get','save') or (p_action='save' and p_enabled is null)
 then raise exception 'PLATFORM_INVALID_INPUT';end if;
 if p_action='save' then
  select * into strict c from platform_private.merchant_frontdesk_shared_source where singleton for share;
 else select * into strict c from platform_private.merchant_frontdesk_shared_source where singleton;end if;
 -- Root source assignment and merchant choice preserve source-row -> tenant
 -- lock order. The tenant guard serializes grant/feature revocation with a save.
 t:=platform_private.require_frontdesk_settings_access(p_actor,p_tenant_id,p_issued_at);
 r:=platform_private.merchant_frontdesk_shared_route(c.tenant_id);
 ready:=r is not null and exists(select 1 from platform_private.merchant_frontdesk_shared_recipients(r));
 if p_action='save' then
  if p_enabled then
   if t.id=c.tenant_id then raise exception 'MERCHANT_SHARED_FRONTDESK_SELF';end if;
   if not ready then raise exception 'MERCHANT_SHARED_FRONTDESK_SOURCE_NOT_READY';end if;
   if c.version is distinct from p_source_version then raise exception 'PLATFORM_CONFLICT';end if;
   insert into platform_private.merchant_frontdesk_shared_choices as prior(tenant_id,source_version)
    values(t.id,c.version) on conflict(tenant_id) do update set
      source_version=excluded.source_version,selected_at=clock_timestamp()
    where prior.source_version<>excluded.source_version;
  else
   delete from platform_private.merchant_frontdesk_shared_choices where tenant_id=t.id;
  end if;
  if found then insert into platform_private.audit_events(actor,tenant_id,action,detail)
   values(p_actor,t.id,'MERCHANT_SHARED_FRONTDESK_SOURCE_CHOICE',jsonb_build_object('enabled',p_enabled,'sourceVersion',c.version));
  end if;
 end if;
 select * into choice from platform_private.merchant_frontdesk_shared_choices where tenant_id=t.id;
 selected:=coalesce(t.id<>c.tenant_id and choice.source_version=c.version,false);
 active:=ready and selected;
 return jsonb_build_object('active',active,'selected',selected,'wasSelected',choice.tenant_id is not null,
   'isSource',coalesce(t.id=c.tenant_id,false),'version',c.version,'sourceReady',ready,
   'sourceName',r->'name','liffId',case when active then r->'liffId' end,
   'business',case when active then r->'business' end);
end $f$;


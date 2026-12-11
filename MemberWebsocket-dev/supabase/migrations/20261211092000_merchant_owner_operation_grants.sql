-- A merchant's original applicant is not a delegated operator. Personal
-- restrictions are stored separately from tenant publication and ownership.
create table platform_private.merchant_owner_permissions (
 tenant_id uuid primary key references platform_private.tenants(id) on delete cascade,
 owner_line_user_id text not null check (owner_line_user_id ~ '^U[0-9a-f]{32}$'),
 feature_grants jsonb check (feature_grants is null or jsonb_typeof(feature_grants)='object'),
 action_grants jsonb check (action_grants is null or jsonb_typeof(action_grants)='array'),
 version integer not null check (version>0),
 updated_at timestamptz not null default clock_timestamp(),
 check (feature_grants is not null or action_grants is null)
);
alter table platform_private.merchant_owner_permissions enable row level security;
revoke all on table platform_private.merchant_owner_permissions from public,anon,authenticated;
grant select,insert,update on table platform_private.merchant_owner_permissions to service_role;

create function public.platform_root_merchant_owner_permissions(p_actor text,p_tenant_id uuid)
returns jsonb language plpgsql stable security invoker set search_path='' as $fn$
declare t platform_private.tenants;g platform_private.merchant_owner_permissions;
begin
 if public.platform_is_super_admin(p_actor) is distinct from true then raise exception 'PLATFORM_ADMIN_REQUIRED';end if;
 select * into t from platform_private.tenants where id=p_tenant_id and status='active' and (expires_at is null or expires_at>now());
 if not found then raise exception 'PLATFORM_TENANT_NOT_FOUND';end if;
 select * into g from platform_private.merchant_owner_permissions
   where tenant_id=t.id and owner_line_user_id=t.owner_line_user_id;
 return jsonb_build_object('tenantId',t.id,'ownerLineUserId',t.owner_line_user_id,'version',coalesce(g.version,0),
   'tenantFeatures',t.features,'featureGrants',g.feature_grants,'actionGrants',g.action_grants);
end $fn$;

create function public.platform_root_save_merchant_owner_permissions(
 p_actor text,p_tenant_id uuid,p_target text,p_expected_version integer,p_features jsonb,p_actions jsonb
) returns jsonb language plpgsql security invoker set search_path='' as $fn$
declare
 t platform_private.tenants;g platform_private.merchant_owner_permissions;
 features jsonb:=nullif(p_features,'null'::jsonb);
 actions jsonb:=nullif(p_actions,'null'::jsonb);
 old_version integer;
 feature_keys constant text[]:=array['membership','points','events','calendar','booking','frontdesk','integrations','testing','usage'];
 -- Same operation catalogue as the root-reviewed common-manager editor.
 action_keys constant text[]:=array[
  'membership.manage','membership.grant','points.manage','points.grant','events.manage','events.grant',
  'calendar.manage','booking.review','booking.edit','booking.complete','booking.settings','booking.roster',
  'frontdesk.manage','testing.manage',
  'membership.tiers','membership.terms','membership.records','membership.records-scoped',
  'membership.member-actions-scoped','membership.member-status','membership.member-removal',
  'membership.member-logout','membership.grant-presets',
  'events.tiers','events.services','events.amount','events.party','events.validity',
  'calendar.tiers','calendar.services','calendar.amount','calendar.party',
  'booking.messages','booking.risk','booking.customer','booking.technician-review'
 ];
begin
 if public.platform_is_super_admin(p_actor) is distinct from true then raise exception 'PLATFORM_ADMIN_REQUIRED';end if;
 if p_target is null or p_target !~ '^U[0-9a-f]{32}$' or p_expected_version is null or p_expected_version<0 or p_expected_version>=2147483647
 then raise exception 'PLATFORM_INVALID_INPUT';end if;
 select * into t from platform_private.tenants where id=p_tenant_id for update;
 if not found or t.status<>'active' or t.expires_at<=clock_timestamp()
 then raise exception 'PLATFORM_TENANT_NOT_FOUND';end if;
 if t.owner_line_user_id is distinct from p_target then raise exception 'PLATFORM_CONFLICT';end if;
 select * into g from platform_private.merchant_owner_permissions where tenant_id=t.id for update;
 old_version:=case when g.owner_line_user_id=p_target then g.version else 0 end;
 if old_version<>p_expected_version then raise exception 'PLATFORM_CONFLICT';end if;
 if features is null and actions is not null then raise exception 'PLATFORM_INVALID_ENTITLEMENTS';end if;
 if features is not null then
  if jsonb_typeof(features)<>'object' or features='{}'::jsonb then raise exception 'PLATFORM_INVALID_ENTITLEMENTS';end if;
  if exists(select 1 from jsonb_each(features) as f(key,value)
    where not (f.key=any(feature_keys)) or f.value<>'true'::jsonb or t.features->f.key is distinct from 'true'::jsonb)
  then raise exception 'PLATFORM_INVALID_ENTITLEMENTS';end if;
 end if;
 if actions is not null then
  if jsonb_typeof(actions)<>'array' then raise exception 'PLATFORM_INVALID_ENTITLEMENTS';end if;
  if jsonb_array_length(actions)>cardinality(action_keys) or exists (
    select 1 from jsonb_array_elements(actions) as a(value)
    where jsonb_typeof(a.value)<>'string' or not (a.value #>> '{}' = any(action_keys))
      or features->>split_part(a.value #>> '{}','.',1) is distinct from 'true'
  ) or (select count(distinct value) from jsonb_array_elements(actions))<>jsonb_array_length(actions)
    or (actions ? 'booking.technician-review' and t.features->'technician'='false'::jsonb)
  then raise exception 'PLATFORM_INVALID_ENTITLEMENTS';end if;
  select coalesce(jsonb_agg(value order by value),'[]'::jsonb) into actions from jsonb_array_elements(actions);
 end if;
 insert into platform_private.merchant_owner_permissions(tenant_id,owner_line_user_id,feature_grants,action_grants,version)
 values(t.id,p_target,features,actions,old_version+1)
 on conflict(tenant_id) do update set owner_line_user_id=excluded.owner_line_user_id,
   feature_grants=excluded.feature_grants,action_grants=excluded.action_grants,
   version=excluded.version,updated_at=clock_timestamp()
 returning * into g;
 insert into platform_private.audit_events(actor,tenant_id,action,detail)
 values(p_actor,t.id,'MERCHANT_OWNER_PERMISSIONS_UPDATED',
   jsonb_build_object('targetLineUserId',p_target,'version',g.version,'featureGrants',features,'actionGrants',actions));
 return jsonb_build_object('tenantId',t.id,'ownerLineUserId',p_target,'version',g.version,
   'tenantFeatures',t.features,'featureGrants',g.feature_grants,'actionGrants',g.action_grants);
end $fn$;

revoke all on function public.platform_root_merchant_owner_permissions(text,uuid),
 public.platform_root_save_merchant_owner_permissions(text,uuid,text,integer,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.platform_root_merchant_owner_permissions(text,uuid),
 public.platform_root_save_merchant_owner_permissions(text,uuid,text,integer,jsonb,jsonb) to service_role;

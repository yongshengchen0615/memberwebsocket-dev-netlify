-- Sparse public display preferences only; missing keys retain the visible badge.
create function platform_private.valid_client_version_visibility(p_value jsonb)
returns boolean language sql immutable set search_path='' as $f$
 select case when jsonb_typeof(p_value)='object' then not exists (
  select 1 from jsonb_each(p_value) item where item.key not in ('membership','points','events','calendar','booking')
   or jsonb_typeof(item.value)<>'boolean')
 else false end
$f$;

alter table platform_private.tenants add column client_version_visibility jsonb not null default '{}'::jsonb;
alter table platform_private.tenants add constraint client_version_visibility_valid
 check(platform_private.valid_client_version_visibility(client_version_visibility));

create function public.platform_save_client_display_for_merchant(
 p_actor text,p_tenant_id uuid,p_issued_at timestamptz,p_expected_version integer,
 p_request_id uuid,p_payload_hash text,p_title text,p_visibility jsonb
) returns jsonb language plpgsql set search_path='' as $f$
declare t platform_private.tenants;prior platform_private.requests;hash text;
begin
 if p_actor is null or p_tenant_id is null or p_request_id is null
  or p_expected_version is null or p_expected_version<1
  or coalesce(p_payload_hash,'') !~ '^[a-f0-9]{64}$'
  or (p_title is not null and (p_title<>btrim(p_title) or char_length(p_title) not between 1 and 60 or p_title ~ '[[:cntrl:]]'))
  or not platform_private.valid_client_version_visibility(p_visibility)
  or p_visibility='{}'::jsonb then raise exception 'PLATFORM_INVALID_INPUT';end if;
 t:=platform_private.require_merchant_setting_access(p_actor,p_tenant_id,p_issued_at,'clientPageTitle');
 perform pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));
 hash:=encode(sha256(convert_to(p_tenant_id::text||':'||p_payload_hash,'UTF8')),'hex');
 select * into prior from platform_private.requests where request_id=p_request_id;
 if found then
  if prior.actor<>p_actor or prior.operation<>'merchant_client_display' or prior.payload_hash<>hash
  then raise exception 'PLATFORM_REQUEST_CONFLICT';end if;
  return to_jsonb(t);
 end if;
 if t.version<>p_expected_version then raise exception 'PLATFORM_CONFLICT';end if;
 -- An unopened surface cannot be configured via forged input. Previously
 -- saved choices remain dormant if the platform temporarily disables a page.
 if exists(select 1 from jsonb_object_keys(p_visibility) k(feature)
  where t.features->k.feature is distinct from 'true'::jsonb) then raise exception 'FEATURE_DISABLED';end if;
 update platform_private.tenants set site_title=p_title,client_version_visibility=client_version_visibility||p_visibility,
   version=version+1,updated_at=clock_timestamp(),updated_by=p_actor where id=t.id returning * into t;
 insert into platform_private.audit_events(actor,tenant_id,action,detail)
 values(p_actor,t.id,'MERCHANT_CLIENT_DISPLAY_UPDATED',jsonb_build_object('version',t.version,'versionDisplays',p_visibility));
 insert into platform_private.requests(request_id,actor,operation,payload_hash,result)
 values(p_request_id,p_actor,'merchant_client_display',hash,jsonb_build_object('version',t.version));
 return to_jsonb(t);
end $f$;
revoke all on function platform_private.valid_client_version_visibility(jsonb) from public,anon,authenticated;
grant execute on function platform_private.valid_client_version_visibility(jsonb) to service_role;
revoke all on function public.platform_save_client_display_for_merchant(text,uuid,timestamptz,integer,uuid,text,text,jsonb)
 from public,anon,authenticated;
grant execute on function public.platform_save_client_display_for_merchant(text,uuid,timestamptz,integer,uuid,text,text,jsonb)
 to service_role;
notify pgrst,'reload schema';

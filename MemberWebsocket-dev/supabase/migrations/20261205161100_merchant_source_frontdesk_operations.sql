-- A root-selected source merchant's authenticated reviewers may service only
-- merchants which still opt in to this exact source generation.
create function platform_private.require_source_frontdesk_store(
 p_source uuid,p_actor text,p_channel_id text,p_issued_at timestamptz,p_target uuid,p_scope text
) returns platform_private.tenants language plpgsql security invoker set search_path='' as $fn$
declare cfg platform_private.merchant_frontdesk_shared_source; target platform_private.tenants;
 picked platform_private.merchant_frontdesk_shared_choices;
begin
 if p_scope not in ('read','confirm','reject') or p_scope is null then raise exception 'PLATFORM_INVALID_INPUT';end if;
 select * into strict cfg from platform_private.merchant_frontdesk_shared_source where singleton for share;
 if cfg.tenant_id is distinct from p_source then raise exception 'SHARED_FRONTDESK_STORE_FORBIDDEN';end if;
 -- Check the actual source's LINE channel, approved review mode, and
 -- current revocation state rather than adding or impersonating target staff.
 perform public.platform_frontdesk_request(p_source,p_actor,p_channel_id,p_issued_at,'sync.status','{}');
 if not exists(select 1 from platform_private.merchant_frontdesk_shared_choices where tenant_id=p_target and source_version=cfg.version)
 then raise exception 'SHARED_FRONTDESK_STORE_FORBIDDEN';end if;
 target:=platform_private.frontdesk_tenant(p_target);
 select * into picked from platform_private.merchant_frontdesk_shared_choices where tenant_id=p_target for share;
 if not found or picked.source_version is distinct from cfg.version or p_target=p_source
 then raise exception 'SHARED_FRONTDESK_STORE_FORBIDDEN';end if;
 if platform_private.merchant_frontdesk_shared_active(target) is null
 then raise exception 'SHARED_FRONTDESK_STORE_FORBIDDEN';end if;
 return target;
end $fn$;
revoke all on function platform_private.require_source_frontdesk_store(uuid,text,text,timestamptz,uuid,text)
 from public,anon,authenticated,service_role;

create function public.platform_merchant_source_frontdesk_stores(
 p_source uuid,p_actor text,p_channel_id text,p_issued_at timestamptz
) returns jsonb language plpgsql security definer set search_path='' as $fn$
declare cfg platform_private.merchant_frontdesk_shared_source;
begin
 select * into strict cfg from platform_private.merchant_frontdesk_shared_source where singleton for share;
 if cfg.tenant_id is distinct from p_source then return jsonb_build_object('stores','[]'::jsonb);end if;
 perform public.platform_frontdesk_request(p_source,p_actor,p_channel_id,p_issued_at,'sync.status','{}');
 return jsonb_build_object('stores',coalesce((
  select jsonb_agg(jsonb_build_object('business',t.slug,'name',t.name) order by t.name,t.slug)
  from platform_private.tenants t join platform_private.merchant_frontdesk_shared_choices c on c.tenant_id=t.id and c.source_version=cfg.version
  where t.id<>p_source and platform_private.merchant_frontdesk_shared_active(t) is not null
 ),'[]'::jsonb));
end $fn$;
revoke all on function public.platform_merchant_source_frontdesk_stores(uuid,text,text,timestamptz) from public,anon,authenticated;
grant execute on function public.platform_merchant_source_frontdesk_stores(uuid,text,text,timestamptz) to service_role;

do $migrate$
declare src text; kind text; f text; signature text; body text;
 auth_old constant text:='platform_private.require_shared_frontdesk_store(p_actor,p_channel_id,''https://access.line.me'',p_issued_at,';
 auth_new constant text:='platform_private.require_source_frontdesk_store(p_source,p_actor,p_channel_id,p_issued_at,';
 core_old constant text:='platform_private.execute_shared_frontdesk_';
 core_new constant text:='platform_private.execute_source_frontdesk_';
 booking_policy constant text:='platform_private.shared_frontdesk_effective_rejection(';
 stores_start constant text:='  v_staff:=platform_private.require_shared_frontdesk_staff(';
 stores_end constant text:='  return v_result;';
 a int;b int;
begin
 foreach kind in array array['booking','rejection','duration'] loop
  f:=core_old||kind;
  signature:=f||case when kind='duration' then '(uuid,text,timestamptz,text,text,text,date,time,integer,text)'
   else '(uuid,text,text,timestamptz,text,jsonb)' end;
  select pg_get_functiondef(signature::regprocedure) into strict src;
  if position(auth_old in src)=0 or position(f||'(p_tenant_id uuid' in src)=0
   then raise exception 'SOURCE_FRONTDESK_OPERATION_CONTRACT_%',kind;end if;
  a:=position(E'\n RETURNS' in src);
  body:=substring(src from a);
  body:=replace(body,auth_old,auth_new);
  body:=replace(body,core_old||'booking(',core_new||'booking(p_source,');
  body:=replace(body,core_old||'duration(',core_new||'duration(p_source,');
  -- Use the target shop's locally configured reasons just as its local desk does.
  body:=replace(body,booking_policy||'t)','coalesce(t.module_line#>''{booking,frontdesk,rejectionSettings}'',platform_private.frontdesk_rejection_defaults())');
  body:=replace(body,'''frontdesk:shared-booking:''','''frontdesk:source-booking:''');
  body:=replace(body,'''authority'',''shared''','''authority'',''merchant-source''');
  body:=replace(body,'metadata->>''authority''=''shared''','metadata->>''authority''=''merchant-source''');
  execute replace(left(src,a-1),f||'(p_tenant_id uuid',core_new||kind||'(p_source uuid, p_tenant_id uuid')||body;
 end loop;
 select pg_get_functiondef('public.platform_shared_frontdesk_request(text,text,timestamptz,text,text,jsonb)'::regprocedure) into strict src;
 if position(auth_old in src)=0 or position(stores_start in src)=0
  or position(core_old||'booking(' in src)=0 or position(core_old||'rejection(' in src)=0 then
  raise exception 'SOURCE_FRONTDESK_REQUEST_CONTRACT';end if;
 a:=position(stores_start in src);
 b:=position(stores_end in substring(src from a));
 if b=0 then raise exception 'SOURCE_FRONTDESK_QUEUE_CONTRACT';end if;
 src:=left(src,a-1)||$policy$
  v_result:=v_result||jsonb_build_object('rejectionSettings',
   coalesce(v_tenant.module_line#>'{booking,frontdesk,rejectionSettings}',platform_private.frontdesk_rejection_defaults()));
$policy$||substring(src from a+b-1);
 src:=replace(src,'public.platform_shared_frontdesk_request(p_actor text','public.platform_merchant_source_frontdesk_request(p_source uuid,p_actor text');
 src:=replace(src,auth_old,auth_new);
 src:=replace(src,E'platform_private.require_shared_frontdesk_store(p_actor,p_channel_id,''https://access.line.me'',\n    p_issued_at,',auth_new);
 if position('platform_private.require_shared_frontdesk_store(' in src)>0 then
  raise exception 'SOURCE_FRONTDESK_LEGACY_AUTH_PRESENT';end if;
 src:=replace(src,core_old||'booking(',core_new||'booking(p_source,');
 src:=replace(src,core_old||'rejection(',core_new||'rejection(p_source,');
 execute src;
end $migrate$;

revoke all on function platform_private.execute_source_frontdesk_booking(uuid,uuid,text,text,timestamptz,text,jsonb),
 platform_private.execute_source_frontdesk_rejection(uuid,uuid,text,text,timestamptz,text,jsonb),
 platform_private.execute_source_frontdesk_duration(uuid,uuid,text,timestamptz,text,text,text,date,time,integer,text)
 from public,anon,authenticated,service_role;
revoke all on function public.platform_merchant_source_frontdesk_request(uuid,text,text,timestamptz,text,text,jsonb)
 from public,anon,authenticated;
grant execute on function public.platform_merchant_source_frontdesk_request(uuid,text,text,timestamptz,text,text,jsonb)
 to service_role;
notify pgrst,'reload schema';

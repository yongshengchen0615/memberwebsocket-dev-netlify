-- AC-635-011..017: root-reviewed merchant operator lifecycle.
-- Soft-removal revokes access immediately while preserving review history and audit.
-- Removed accounts can only return to pending through a new verified LIFF request.
alter table platform_private.merchant_admin_grants
 drop constraint merchant_admin_grants_state_check;
alter table platform_private.merchant_admin_grants
 add constraint merchant_admin_grants_state_check
 check (state in ('pending','active','suspended','removed'));

create or replace function public.platform_root_review_merchant_operator(
 p_actor text,p_tenant_id uuid,p_target text,p_expected_version integer,
 p_decision text,p_features jsonb
) returns jsonb language plpgsql set search_path='' as $fn$
declare t platform_private.tenants;g platform_private.merchant_admin_grants;
  new_features jsonb:=coalesce(p_features,'{}'::jsonb);
  operator_name text;
begin
 if not public.platform_is_super_admin(p_actor) then raise exception 'PLATFORM_ADMIN_REQUIRED';end if;
 if p_target !~ '^U[0-9a-f]{32}$' or p_expected_version is null or p_expected_version<1
    or p_decision not in ('active','suspended','removed') then raise exception 'PLATFORM_INVALID_INPUT';end if;
 select * into t from platform_private.tenants where id=p_tenant_id for update;
 if not found or t.status<>'active' or t.expires_at<=clock_timestamp()
   or coalesce(t.runtime_schema !~ '^business_[a-f0-9]{32}$',true)
 then raise exception 'BUSINESS_FORBIDDEN';end if;
 if t.owner_line_user_id=p_target then raise exception 'PLATFORM_SELF_OR_ROOT_REVIEW_FORBIDDEN';end if;
 select * into g from platform_private.merchant_admin_grants
  where tenant_id=t.id and login_line_user_id=p_target for update;
 if not found then raise exception 'PLATFORM_APPLICATION_NOT_FOUND';end if;
 if g.version<>p_expected_version then raise exception 'PLATFORM_CONFLICT';end if;
 if g.state='removed' then raise exception 'PLATFORM_APPLICATION_NOT_FOUND';end if;
 if p_decision='active' then
  if jsonb_typeof(new_features)<>'object' or not exists(select 1 from jsonb_each(new_features))
  then raise exception 'PLATFORM_INVALID_ENTITLEMENTS';end if;
  if exists(select 1 from jsonb_each(new_features) f
    where f.key not in ('membership','points','events','calendar','booking','frontdesk','integrations','testing','usage')
       or f.value<>'true'::jsonb or t.features->>f.key is distinct from 'true')
  then raise exception 'PLATFORM_INVALID_ENTITLEMENTS';end if;
  if not exists(select 1 from platform_private.applications a
    join platform_private.admin_qualifications q on q.id=a.qualification_id
    where a.tenant_id=t.id and a.applicant_line_user_id=t.owner_line_user_id
      and a.status='approved' and q.status='approved')
  then raise exception 'PLATFORM_QUALIFICATION_REQUIRED';end if;
 end if;
 update platform_private.merchant_admin_grants
 set role=case when p_decision='active' then 'operator_admin' else role end,
     state=p_decision,
     feature_grants=case when p_decision='active' then new_features else '{}'::jsonb end,
     version=version+1,
     approved_by=p_actor,
     approved_at=case when p_decision='active' then clock_timestamp() else approved_at end,
     revoked_before=case
       when p_decision in ('suspended','removed')
         or (p_decision='active' and (g.state<>'active' or g.role<>'operator_admin'
          or g.feature_grants<>new_features))
       then clock_timestamp() else revoked_before end
 where tenant_id=t.id and login_line_user_id=p_target;
 -- Only the reviewed, server-owned tenant schema is updated. The row-level
 -- Edge action policy and SQL pre-request authority provide independent gates.
 if p_decision='active' then
  execute format('insert into %I.admins(line_user_id,display_name,role,status)
    values($1,$2,''admin'',''active'')
    on conflict(line_user_id) do update
    set role=''admin'',status=''active'',display_name=excluded.display_name,updated_at=clock_timestamp()',t.runtime_schema)
    using p_target,g.display_name;
 else
  execute format('update %I.admins set status=''disabled'',updated_at=clock_timestamp()
    where line_user_id=$1',t.runtime_schema) using p_target;
  update platform_private.merchant_notification_recipients
    set status='revoked',revoked_at=clock_timestamp()
    where tenant_id=t.id and login_line_user_id=p_target and status='active';
  delete from platform_private.merchant_notification_challenges
    where tenant_id=t.id and login_line_user_id=p_target;
 end if;
 insert into platform_private.audit_events(actor,tenant_id,action,detail)
 values(p_actor,t.id,case when p_decision='removed' then 'MERCHANT_OPERATOR_REMOVED' else 'MERCHANT_OPERATOR_REVIEWED' end,
   jsonb_build_object('decision',p_decision,'target',p_target,
     'features',case when p_decision='active' then new_features else '{}'::jsonb end,
     'result','success'));
 return jsonb_build_object('status',p_decision,'version',g.version+1);
end $fn$;
revoke all on function public.platform_root_review_merchant_operator(text,uuid,text,integer,text,jsonb) from public,anon,authenticated;
grant execute on function public.platform_root_review_merchant_operator(text,uuid,text,integer,text,jsonb) to service_role;

create or replace function public.platform_merchant_admin_access_request(
 p_actor text,p_tenant_id uuid,p_name text
) returns jsonb language plpgsql set search_path='' as $request$
declare t platform_private.tenants;g platform_private.merchant_admin_grants;
begin
 if p_actor !~ '^U[0-9a-f]{32}$' or p_name is null or char_length(trim(p_name)) not between 1 and 120
  or p_name ~ '[[:cntrl:]]' then raise exception 'PLATFORM_INVALID_INPUT';end if;
 select * into t from platform_private.tenants where id=p_tenant_id and status='active';
 if not found or t.expires_at<=clock_timestamp() then raise exception 'BUSINESS_FORBIDDEN';end if;
 if t.owner_line_user_id=p_actor then return '{"role":"owner","status":"active"}'::jsonb;end if;
 insert into platform_private.merchant_admin_grants(tenant_id,login_line_user_id,display_name,role,state)
 values(t.id,p_actor,trim(p_name),'notification_admin','pending')
 on conflict(tenant_id,login_line_user_id) do update
 set display_name=excluded.display_name,
     role='notification_admin',state='pending',feature_grants='{}'::jsonb,
     version=platform_private.merchant_admin_grants.version+1,
     requested_at=clock_timestamp(),approved_at=null,approved_by=null
 where platform_private.merchant_admin_grants.state='removed';
 select * into g from platform_private.merchant_admin_grants
  where tenant_id=t.id and login_line_user_id=p_actor;
 return jsonb_build_object('role',g.role,'status',g.state);
end $request$;
revoke all on function public.platform_merchant_admin_access_request(text,uuid,text) from public,anon,authenticated;
grant execute on function public.platform_merchant_admin_access_request(text,uuid,text) to service_role;

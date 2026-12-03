begin;
-- One server-marked control-plane operation or business data statement per
-- PostgREST transaction. A browser role cannot establish either context.
create function platform_private.backend_control_request(h jsonb)
returns void language plpgsql security invoker set search_path='' as $$
declare actor text:=h->>'x-platform-backend-actor'; ch text:=h->>'x-platform-backend-channel';
 tenant uuid:=(h->>'x-platform-backend-tenant')::uuid; stamp timestamptz:=(h->>'x-platform-backend-issued-at')::timestamptz;
 op text:=h->>'x-platform-backend-action'; t platform_private.tenants; rights jsonb; required text[]; initial boolean;
begin
 if current_user<>'service_role' then raise exception 'BUSINESS_FORBIDDEN';end if;
 if actor is null or actor !~ '^U[0-9a-f]{32}$' or ch is null or ch !~ '^[0-9]{5,30}$' then raise exception 'BUSINESS_FORBIDDEN';end if;
 required:=case op when 'workspace' then '{}'::text[] when 'initial_settings' then array['line_settings']
  when 'line_settings' then array['line_settings'] when 'frontdesk' then array['frontdesk']
  when 'frontdesk_settings' then array['frontdesk','line_settings'] when 'notifications' then array['notifications'] end;
 if required is null then raise exception 'BUSINESS_FORBIDDEN';end if;
 t:=platform_private.backend_tenant(tenant,stamp,current_setting('transaction_read_only')='off');
 initial:=op in ('workspace','initial_settings') and t.backend_admin_started_at is null and
  actor=t.owner_line_user_id and h->>'x-platform-backend-account'='true';
 if initial then rights:='{}';
 elsif op='notifications' and ch=platform_private.backend_channel(t) and not exists(select 1 from platform_private.backend_admin_grants
   where tenant_id=t.id and login_channel_id=ch and line_user_id=actor) and exists(select 1 from platform_private.merchant_admin_grants
   where tenant_id=t.id and login_line_user_id=actor and state='active' and role='notification_admin'
   and (revoked_before is null or stamp>revoked_before)) then rights:='{"notifications":true}';
 else rights:=public.platform_backend_admin_authorize(actor,tenant,ch,stamp,required);end if;
 -- Nested settings RPCs consume the decision acquired under the tenant lock.
 -- This survives only THIS transaction, including an atomic Login Channel switch.
 perform set_config('platform.backend_context',jsonb_build_object('actor',actor,'tenant',tenant,'stamp',stamp,
  'action',op,'rights',rights,'initial',coalesce(initial,false))::text,true);
end $$;
create or replace function platform_private.require_runtime_admin_request(p_headers jsonb) returns void
language plpgsql security invoker set search_path='' as $$
declare tenant uuid:=(p_headers->>'x-platform-admin-tenant')::uuid; rights jsonb; schema_name text;
begin
 if current_user<>'service_role' then raise exception 'BUSINESS_FORBIDDEN';end if;
 select runtime_schema into schema_name from platform_private.tenants where id=tenant;
 if schema_name is null or schema_name is distinct from coalesce(p_headers->>'content-profile',p_headers->>'accept-profile') or
  jsonb_typeof((p_headers->>'x-platform-admin-required')::jsonb) is distinct from 'array' then raise exception 'BUSINESS_FORBIDDEN';end if;
 rights:=public.platform_backend_admin_authorize(p_headers->>'x-platform-admin-actor',tenant,p_headers->>'x-platform-admin-channel',
  (p_headers->>'x-platform-admin-issued-at')::timestamptz,array(select jsonb_array_elements_text((p_headers->>'x-platform-admin-required')::jsonb)));
end $$;
create or replace function public.platform_business_pre_request() returns void language plpgsql security invoker set search_path='' as $$
declare h jsonb:=coalesce(nullif(current_setting('request.headers',true),'')::jsonb,'{}'::jsonb);
begin
 if h ?| array['x-platform-backend-actor','x-platform-backend-tenant','x-platform-backend-action'] then
  if current_user<>'service_role' then raise sqlstate 'PT403' using message='BUSINESS_FORBIDDEN';end if;
  perform platform_private.backend_control_request(h);
 elsif h ?| array['x-platform-admin-actor','x-platform-admin-tenant','x-platform-admin-issued-at','x-platform-admin-channel','x-platform-admin-required'] then
  if current_user<>'service_role' then raise sqlstate 'PT403' using message='BUSINESS_FORBIDDEN';end if;
  perform platform_private.require_runtime_admin_request(h);
 end if;
end $$;
create function platform_private.backend_context(p_actor text,p_tenant_id uuid,p_issued_at timestamptz)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare ctx jsonb:=nullif(current_setting('platform.backend_context',true),'')::jsonb;
begin
 if ctx is null or ctx->>'actor' is distinct from p_actor or (ctx->>'tenant')::uuid is distinct from p_tenant_id
  or (ctx->>'stamp')::timestamptz is distinct from p_issued_at then raise exception 'BUSINESS_FORBIDDEN';end if;
 return ctx;
end $$;
create or replace function platform_private.require_merchant_access(p_actor text,p_tenant_id uuid,p_issued_at timestamptz)
returns platform_private.tenants language plpgsql security invoker set search_path='' as $$
declare t platform_private.tenants;
begin
 perform platform_private.backend_context(p_actor,p_tenant_id,p_issued_at);
 select * into strict t from platform_private.tenants where id=p_tenant_id;
 return t;
end $$;
create function public.platform_backend_admin_workspace(p_actor text,p_tenant_id uuid,p_issued_at timestamptz)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare ctx jsonb; app platform_private.applications;
begin
 ctx:=platform_private.backend_context(p_actor,p_tenant_id,p_issued_at);
 select * into strict app from platform_private.applications where tenant_id=p_tenant_id and status='approved';
 return platform_private.merchant_application_json(app)||jsonb_build_object('backendPermissions',ctx->'rights','backendBootstrap',ctx->'initial');
end $$;
-- Existing writers already verify their actor before replay. Preserve their
-- locks, version validation, auditing and idempotency, while using the
-- tenant just authorized by the transaction instead of re-selecting its owner.
do $$ declare f record; def text; before_def text;
begin
 for f in select p.oid from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public'
  and p.proname in ('platform_save_my_line_for_merchant','platform_save_module_line_for_merchant',
  'platform_save_notification_route_for_merchant','platform_notification_test_for_merchant','platform_save_shared_login_for_merchant',
  'platform_confirm_assigned_admin_liff','platform_notification_recipient_config_save') loop
  before_def:=pg_get_functiondef(f.oid); def:=replace(before_def,' and owner_line_user_id=p_actor for update',' for update');
  def:=replace(def,'where applicant_line_user_id=p_actor and tenant_id=p_tenant_id','where tenant_id=p_tenant_id');
  def:=replace(def,'tenant_id=t.id and applicant_line_user_id=p_actor and status=','tenant_id=t.id and status=');
  if def=before_def or position('require_merchant_access' in def)=0 then raise exception 'BACKEND_ADMIN_WRITER_CONTRACT_DRIFT %',f.oid::regprocedure;end if;
  execute def;
 end loop;
end $$;
-- Privately provisioned admin rows are compatibility projections used by
-- session and booking RPCs. Never carry a prior Provider's binding or a
-- backend approval forward to another Login Channel, including a switch back.
create function platform_private.backend_channel_changed() returns trigger language plpgsql security invoker set search_path='' as $$
declare old_channel text:=platform_private.backend_channel(old);
begin
 if old_channel is null or old_channel is not distinct from platform_private.backend_channel(new) then return new;end if;
 update platform_private.backend_admin_grants set status='suspended',permissions='{}',version=version+1,
  revoked_before=clock_timestamp(),review_reason='商家登入 Channel 已變更',reviewed_at=clock_timestamp(),reviewed_by=new.updated_by
  where tenant_id=new.id and login_channel_id=old_channel and status='approved';
 execute format('update %I.admins set status=''disabled'',updated_at=clock_timestamp() where status=''active''',new.runtime_schema);
 update platform_private.merchant_admin_grants set state='suspended',revoked_before=clock_timestamp()
  where tenant_id=new.id and state='active';
 update platform_private.merchant_notification_recipients set status='revoked',revoked_at=clock_timestamp()
  where tenant_id=new.id and status='active';
 delete from platform_private.merchant_notification_challenges where tenant_id=new.id;
 return new;
end $$;
create trigger backend_admin_channel_changed after update of line_config on platform_private.tenants
 for each row execute function platform_private.backend_channel_changed();
do $$ declare def text;begin
 def:=pg_get_functiondef('platform_private.sync_merchant_admin_line_assignment()'::regprocedure);
 def:=replace(def,'if new.updated_by is distinct from new.owner_line_user_id',
 'if (new.updated_by is distinct from new.owner_line_user_id and new.updated_by is distinct from (nullif(current_setting(''platform.backend_context'',true),'''')::jsonb->>''actor''))');
 execute def;
end $$;
revoke all on function platform_private.backend_channel_changed(),platform_private.backend_control_request(jsonb),
 platform_private.backend_context(text,uuid,timestamptz),public.platform_backend_admin_workspace(text,uuid,timestamptz) from public,anon,authenticated;
grant execute on function platform_private.backend_control_request(jsonb),platform_private.backend_context(text,uuid,timestamptz),
 public.platform_backend_admin_workspace(text,uuid,timestamptz) to service_role;
notify pgrst,'reload schema';
commit;

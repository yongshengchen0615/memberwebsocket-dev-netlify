-- Only active, independently-authorized merchant administrators may send
-- a notification test to their own verified OA recipient, never to a supplied ID.
-- Request keys guard the provider retry and prevent cross-tenant reuse.
create or replace function public.platform_notification_recipient_test(
 p_actor text,p_tenant_id uuid,p_issued_at timestamptz,
 p_expected_version integer,p_request_id uuid,p_payload_hash text,
 p_result jsonb default null
) returns jsonb language plpgsql set search_path='' as $fn$
declare
 t platform_private.tenants;
 r platform_private.requests;
 channel text;
 op text:='notification_recipient_self_test:'||p_tenant_id::text;
begin
 if p_actor is null or p_tenant_id is null or p_request_id is null
  or p_issued_at is null or p_payload_hash is null or p_payload_hash !~ '^[a-f0-9]{64}$'
 then raise exception 'PLATFORM_INVALID_INPUT';end if;
 if not platform_private.notification_admin_allowed(p_actor,p_tenant_id,p_issued_at)
 then raise exception 'BUSINESS_FORBIDDEN';end if;
 select * into t from platform_private.tenants where id=p_tenant_id for update;
 if not found or t.status<>'active' or (t.expires_at is not null and t.expires_at<=clock_timestamp())
  or not coalesce((t.features->>'booking')::boolean,false)
 then raise exception 'BUSINESS_FORBIDDEN';end if;
 select n.channel_id into channel from platform_private.module_notification_routes n
  where n.tenant_id=p_tenant_id and n.feature='booking' and n.purpose='admin' and n.mode='custom';
 if channel is null then raise exception 'NOTIFICATION_NOT_CONFIGURED';end if;
 if not exists(select 1 from platform_private.merchant_notification_recipients a
  where a.tenant_id=p_tenant_id and a.login_line_user_id=p_actor
   and a.messaging_channel_id=channel and a.status='active')
 then raise exception 'ADMIN_RECIPIENT_NOT_BOUND';end if;
 perform pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));
 select * into r from platform_private.requests where request_id=p_request_id for update;
 if found then
  if r.actor<>p_actor or r.operation<>op or r.payload_hash<>p_payload_hash
   then raise exception 'PLATFORM_REQUEST_CONFLICT';end if;
  if p_result is not null and r.result->>'state'<>'accepted' then
   if p_result->>'state' not in ('accepted','failed') or
     jsonb_typeof(p_result->'status')<>'number' then raise exception 'PLATFORM_INVALID_INPUT';end if;
   update platform_private.requests set result=p_result where request_id=p_request_id returning * into r;
   insert into platform_private.audit_events(actor,tenant_id,action,detail)
    values(p_actor,t.id,'NOTIFICATION_RECIPIENT_SELF_TEST',jsonb_build_object(
     'state',p_result->>'state','status',p_result->'status','result','committed'));
  end if;
  return r.result;
 end if;
 if p_result is not null or p_expected_version is null or p_expected_version<>t.version
 then raise exception 'PLATFORM_CONFLICT';end if;
 insert into platform_private.requests(request_id,actor,operation,payload_hash,result)
 values(p_request_id,p_actor,op,p_payload_hash,'{"state":"prepared"}'::jsonb);
 return '{"state":"prepared"}'::jsonb;
end $fn$;
revoke all on function public.platform_notification_recipient_test(text,uuid,timestamptz,integer,uuid,text,jsonb)
 from public,anon,authenticated;
grant execute on function public.platform_notification_recipient_test(text,uuid,timestamptz,integer,uuid,text,jsonb)
 to service_role;

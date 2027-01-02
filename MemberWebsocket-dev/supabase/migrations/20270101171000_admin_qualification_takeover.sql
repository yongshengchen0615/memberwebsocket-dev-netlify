-- #417. Compute the same scope for a read-only dialog and the locked write.
-- Only the current owner determines which stores move. Never infer this from
-- an application, a login, or an operator grant.
create function public.platform_admin_qualification_removal_preview(
 p_actor text,p_qualification_id uuid,p_expected_version integer
) returns jsonb language plpgsql stable security invoker set search_path='' as $fn$
declare q platform_private.admin_qualifications; receiver platform_private.admin_qualifications;
 owner_name text; shops jsonb; links jsonb; pending jsonb; scope_hash text;
begin
 if public.platform_is_root_super_admin(p_actor) is distinct from true then raise exception 'PLATFORM_ROOT_REQUIRED'; end if;
 if p_qualification_id is null or p_expected_version is null or p_expected_version<1 then raise exception 'PLATFORM_INVALID_INPUT'; end if;
 select * into q from platform_private.admin_qualifications where id=p_qualification_id;
 if not found then raise exception 'PLATFORM_QUALIFICATION_NOT_FOUND'; end if;
 if p_actor=q.applicant_line_user_id or exists(
  select 1 from platform_private.super_admins s where s.line_user_id=q.applicant_line_user_id and (s.singleton is true or s.enabled is true))
 then raise exception 'PLATFORM_QUALIFICATION_PROTECTED'; end if;
 if q.version<>p_expected_version then raise exception 'PLATFORM_CONFLICT'; end if;
 if q.status not in ('approved','suspended') then raise exception 'PLATFORM_QUALIFICATION_TRANSITION'; end if;

 select display_name into owner_name from platform_private.super_admins where line_user_id=p_actor;
 select coalesce(jsonb_agg(jsonb_build_object('name',t.name,'slug',t.slug) order by t.slug),'[]'),
        jsonb_agg(jsonb_build_array(t.id,t.version,t.status,t.name,t.slug,a.id,a.version,a.qualification_id) order by t.id)
 into shops,links from platform_private.tenants t
 left join platform_private.applications a on a.tenant_id=t.id
 where t.owner_line_user_id=q.applicant_line_user_id;
 if links is not null then
  select * into receiver from platform_private.admin_qualifications where applicant_line_user_id=p_actor;
  if found and receiver.status<>'approved' then raise exception 'PLATFORM_TAKEOVER_QUALIFICATION_REQUIRED'; end if;
 end if;
 select coalesce(jsonb_agg(jsonb_build_array(a.id,a.version,a.slug,a.business_name) order by a.id),'[]')
 into pending from platform_private.applications a where a.qualification_id=q.id
  and a.applicant_line_user_id=q.applicant_line_user_id and a.status='pending' and a.removed_at is null;

 -- Bind the confirmation to identities and versions, even for a same-count
 -- replacement. No IDs, channel configuration or pending contact data leave SQL.
 scope_hash:=encode(sha256(convert_to(jsonb_build_array(p_actor,owner_name,receiver.id,receiver.version,
  q.id,q.applicant_line_user_id,q.version,q.status,links,pending)::text,'UTF8')),'hex');
 return jsonb_build_object('ownerName',owner_name,'merchants',shops,'pendingCount',jsonb_array_length(pending),
  'createsOwnerQualification',links is not null and receiver.id is null,'scopeHash',scope_hash);
end $fn$;

-- An ordinary change of ownership still invalidates future prices. On an
-- uninterrupted, verified root takeover retire only the outgoing owner's
-- future publications. Never cancel another administrator's work or change
-- a price already in effect. All other revocation paths stay intact.
do $pricing$
declare source text; anchor constant text:='if tg_table_name=''admin_qualifications'' then';
begin
 source:=pg_get_functiondef('platform_private.cancel_future_booking_prices()'::regprocedure);
 if cardinality(string_to_array(source,anchor))<>2 then raise exception 'BOOKING_PRICE_AUTHORITY_DRIFT'; end if;
 execute replace(source,anchor,$replacement$
 if tg_table_name='tenants' and tg_op='UPDATE'
    and n->>'owner_line_user_id' is distinct from o->>'owner_line_user_id'
    and (n - array['owner_line_user_id','updated_by','updated_at','version'])
        = (o - array['owner_line_user_id','updated_by','updated_at','version'])
    and n->>'updated_by'=n->>'owner_line_user_id'
    and public.platform_is_root_super_admin(n->>'owner_line_user_id')
    and exists(select 1 from platform_private.applications a
      join platform_private.admin_qualifications q on q.id=a.qualification_id and q.status='approved'
      where a.tenant_id=(n->>'id')::uuid and a.status='approved' and a.applicant_line_user_id=n->>'owner_line_user_id')
 then
  if n->>'runtime_schema' is not null and to_regclass(format('%I.booking_service_price_publications',n->>'runtime_schema')) is not null then
   perform pg_advisory_xact_lock(hashtextextended('booking-prices:'||(n->>'runtime_schema'),0));
   execute format('update %I.booking_service_price_publications
    set cancelled_at=clock_timestamp(),updated_at=clock_timestamp(),cancelled_by=''system'',cancellation_reason=''authority_revoked''
    where actor_line_user_id=$1 and cancelled_at is null and publish_at>clock_timestamp()',n->>'runtime_schema')
    using o->>'owner_line_user_id';
  end if;
  return new;
 end if;
 $replacement$||anchor);
end $pricing$;

-- Keep stale historical approvals auditable, but never include another
-- owner's tenant data in an applicant's list, detail, or submission replay.
do $history$
declare signature text; needle text; definition text;
begin
 for signature,needle in values
  ('public.platform_my_merchant_applications(text)','from platform_private.applications a where a.applicant_line_user_id=p_actor and a.removed_at is null'),
  ('public.platform_get_merchant_application(text,uuid)','from platform_private.applications where id=p_application_id and applicant_line_user_id=p_actor and removed_at is null'),
  ('public.platform_my_application_before_portal_idle(text)','from platform_private.applications where applicant_line_user_id=p_actor and removed_at is null'),
  ('platform_private.require_single_merchant_owner(text,boolean)','from platform_private.applications where applicant_line_user_id=p_actor and removed_at is null')
 loop
  definition:=pg_get_functiondef(signature::regprocedure);
  if cardinality(string_to_array(definition,needle))<>2 then raise exception 'APPLICATION_OWNERSHIP_DRIFT: %',signature; end if;
  execute replace(definition,needle,needle||' and (tenant_id is null or exists
    (select 1 from platform_private.tenants owned where owned.id=tenant_id and owned.owner_line_user_id=p_actor))');
 end loop;
end $history$;

create function public.platform_remove_admin_qualification(
 p_actor text,p_qualification_id uuid,p_expected_version integer,p_reason text,p_request_id uuid,p_scope_hash text
) returns jsonb language plpgsql security invoker set search_path='' as $fn$
declare q platform_private.admin_qualifications; previous platform_private.requests;
 t platform_private.tenants; a platform_private.applications; receiver_id uuid; impact jsonb;
 h text; before_status text; changed_at timestamptz; target text; independent boolean;
 retired uuid[]; moved integer:=0;
begin
 if public.platform_is_root_super_admin(p_actor) is distinct from true then raise exception 'PLATFORM_ROOT_REQUIRED'; end if;
 if p_qualification_id is null or p_request_id is null or p_expected_version is null or p_expected_version<1
    or p_reason is null or char_length(btrim(p_reason)) not between 1 and 500
    or (p_scope_hash is not null and p_scope_hash !~ '^[0-9a-f]{64}$')
 then raise exception 'PLATFORM_INVALID_INPUT'; end if;
 h:=encode(sha256(convert_to(jsonb_strip_nulls(jsonb_build_object('id',p_qualification_id,'version',p_expected_version,
  'reason',btrim(p_reason),'scopeHash',p_scope_hash))::text,'UTF8')),'hex');

 -- Same authority order as merchant submit/review and runtime pre-request.
 -- Take the tenant write locks first, as in merchant settings. The qualification
 -- lock also excludes incoming applications even for an empty portfolio.
 perform platform_private.booking_price_authority_lock();
 perform pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));
 select * into previous from platform_private.requests where request_id=p_request_id;
 if found and (previous.actor<>p_actor or previous.operation<>'qualification_remove' or previous.payload_hash<>h)
 then raise exception 'PLATFORM_REQUEST_CONFLICT'; end if;
 select applicant_line_user_id into target from platform_private.admin_qualifications where id=p_qualification_id;
 if not found then raise exception 'PLATFORM_QUALIFICATION_NOT_FOUND'; end if;
 perform 1 from platform_private.tenants where owner_line_user_id=target order by id for update;
 select * into q from platform_private.admin_qualifications where id=p_qualification_id for update;
 if not found or q.applicant_line_user_id<>target then raise exception 'PLATFORM_CONFLICT'; end if;
 perform 1 from platform_private.admin_qualifications where applicant_line_user_id=p_actor for share;
 perform 1 from platform_private.applications a0
  where (a0.qualification_id=q.id and a0.status='pending' and a0.removed_at is null)
   or a0.tenant_id in (select id from platform_private.tenants where owner_line_user_id=target)
  order by a0.id for update;
 -- A promotion of the target or a demotion of the reviewer must serialize too.
 perform pg_advisory_xact_lock_shared(hashtextextended('platform:reviewer:'||target,0));
 perform platform_private.lock_platform_reviewer(p_actor);
 if public.platform_is_root_super_admin(p_actor) is distinct from true then raise exception 'PLATFORM_ROOT_REQUIRED'; end if;
 if previous.request_id is not null then return platform_private.admin_qualification_json(q); end if;
 impact:=public.platform_admin_qualification_removal_preview(p_actor,p_qualification_id,p_expected_version);
 if p_scope_hash is null then
  if impact->'merchants'<>'[]'::jsonb or (impact->>'pendingCount')::integer<>0 then raise exception 'PLATFORM_CONFLICT'; end if;
 elsif p_scope_hash<>impact->>'scopeHash' then raise exception 'PLATFORM_CONFLICT';
 end if;

 changed_at:=clock_timestamp();
 before_status:=q.status;
 -- Owning an active store requires a matching approved qualification and
 -- application. An explicit, confirmed root takeover can supply a missing
 -- owner record, never approve/restore an existing unapproved qualification.
 if (impact->>'createsOwnerQualification')::boolean then
  insert into platform_private.admin_qualifications(applicant_line_user_id,display_name,status,reviewed_by,
   review_reason,reviewed_at,requested_at,updated_at)
  values(p_actor,left(btrim(impact->>'ownerName'),100),'approved',p_actor,'最高管理員確認接管商家',
   changed_at,changed_at,changed_at)
  on conflict(applicant_line_user_id) do nothing returning id into receiver_id;
  if not found then raise exception 'PLATFORM_CONFLICT'; end if;
  insert into platform_private.audit_events(actor,action,detail)
  values(p_actor,'ADMIN_QUALIFICATION_TAKEOVER_CREATED',
   jsonb_build_object('qualificationId',receiver_id,'requestId',p_request_id,'fromQualificationId',q.id));
 elsif impact->'merchants'<>'[]'::jsonb then
  select id into strict receiver_id from platform_private.admin_qualifications
   where applicant_line_user_id=p_actor and status='approved';
 end if;

 for t in select * from platform_private.tenants where owner_line_user_id=target order by id for update loop
  -- The unique tenant reference and composite qualification/identity key
  -- change together. Keep the original review and application primary key.
  select * into a from platform_private.applications where tenant_id=t.id;
  if found then
   if a.qualification_id<>q.id or a.applicant_line_user_id<>target or a.status<>'approved'
   then raise exception 'PLATFORM_CONFLICT'; end if;
   update platform_private.applications set applicant_line_user_id=p_actor,qualification_id=receiver_id,
    version=version+1,updated_at=changed_at where id=a.id;
  else
   -- Legacy direct provisioning may have no application at all.
   insert into platform_private.applications(applicant_line_user_id,qualification_id,business_name,slug,status,
    tenant_id,reviewed_by,reviewed_at,review_reason,created_at,updated_at)
   values(p_actor,receiver_id,t.name,t.slug,'approved',t.id,p_actor,changed_at,'最高管理員確認接管商家',
    changed_at,changed_at) returning * into a;
  end if;
  if t.runtime_schema is not null and t.runtime_schema<>'business_'||replace(t.id::text,'-','')
  then raise exception 'PLATFORM_CONFLICT'; end if;
  update platform_private.tenants set owner_line_user_id=p_actor,version=version+1,updated_by=p_actor,updated_at=changed_at
   where id=t.id and owner_line_user_id=target;
  if not found then raise exception 'PLATFORM_CONFLICT'; end if;
  update platform_private.merchant_owner_permissions set owner_line_user_id=p_actor,feature_grants=null,
   action_grants=null,version=version+1,updated_at=changed_at where tenant_id=t.id;

  -- Separate grants remain separate. Never repurpose or delete an admins
  -- identity, which can have history and dependent rows in the store.
  select exists(select 1 from platform_private.merchant_admin_grants where tenant_id=t.id
   and login_line_user_id=target and role='operator_admin' and state='active') into independent;
  if not independent then
   delete from platform_private.merchant_setting_grants where tenant_id=t.id and admin_line_user_id=target;
  end if;
  if not independent and not exists(select 1 from platform_private.merchant_admin_grants
   where tenant_id=t.id and login_line_user_id=target and role='notification_admin' and state='active') then
   update platform_private.merchant_notification_recipients set status='revoked',revoked_at=changed_at
    where tenant_id=t.id and login_line_user_id=target and status='active';
   delete from platform_private.merchant_notification_challenges where tenant_id=t.id and login_line_user_id=target;
  end if;
  if t.runtime_schema is not null then
   if not independent then
    execute format('update %I.admins set status=''disabled'',updated_at=$1 where line_user_id=$2',t.runtime_schema)
     using changed_at,target;
   end if;
   execute format('insert into %I.admins(line_user_id,display_name,role,status,updated_at)
    values($1,$2,''admin'',''active'',$3) on conflict(line_user_id) do update
    set role=''admin'',status=''active'',display_name=excluded.display_name,updated_at=excluded.updated_at',t.runtime_schema)
    using p_actor,left(btrim(impact->>'ownerName'),100),changed_at;
   -- A remaining operator can have the same feature flags but a different
   -- set of actions. Advance only this shop's authenticated admin revision.
   execute format('insert into %I.realtime_events(scope,event_type)
    values (''admin'',''merchant.owner.changed'')',t.runtime_schema);
  end if;
  insert into platform_private.audit_events(actor,tenant_id,action,detail)
  values(p_actor,t.id,'MERCHANT_OWNERSHIP_TRANSFERRED',jsonb_build_object('requestId',p_request_id,
   'from',target,'to',p_actor,'fromQualificationId',q.id,'toQualificationId',receiver_id,
   'applicationId',a.id,'beforeVersion',t.version,'afterVersion',t.version+1));
  moved:=moved+1;
 end loop;

 -- Same tombstone semantics as #473, but only inside this root-only transaction.
 with changed as (
  update platform_private.applications set status='rejected',reviewed_by=p_actor,reviewed_at=changed_at,
   review_reason='管理員資格已移除',removed_at=changed_at,updated_at=changed_at,version=version+1
   where qualification_id=q.id and applicant_line_user_id=target and status='pending' and removed_at is null
   returning id
 ) select coalesce(array_agg(id order by id),'{}') into retired from changed;
 if moved<>jsonb_array_length(impact->'merchants') or cardinality(retired)<>(impact->>'pendingCount')::integer
 then raise exception 'PLATFORM_CONFLICT'; end if;
 update platform_private.admin_qualifications set status='rejected',reviewed_by=p_actor,
  reviewed_at=changed_at,removed_at=changed_at,review_reason=btrim(p_reason),version=version+1,
  access_revoked_before=greatest(changed_at,access_revoked_before),updated_at=changed_at
 where id=q.id returning * into q;
 insert into platform_private.audit_events(actor,action,detail)
 values(p_actor,'ADMIN_QUALIFICATION_REMOVED',jsonb_build_object('qualificationId',q.id,'before',before_status,
  'after','removed','version',q.version,'requestId',p_request_id,'transferredCount',moved,'removedApplicationIds',retired));
 insert into platform_private.requests(request_id,actor,operation,payload_hash,result)
 values(p_request_id,p_actor,'qualification_remove',h,platform_private.admin_qualification_json(q));
 return platform_private.admin_qualification_json(q);
end $fn$;

-- During staggered rollout cached pages can still remove an unlinked account,
-- but cannot authorize a takeover or retire a pending application.
create or replace function public.platform_remove_admin_qualification(
 p_actor text,p_qualification_id uuid,p_expected_version integer,p_reason text,p_request_id uuid
) returns jsonb language sql security invoker set search_path='' as $fn$
 select public.platform_remove_admin_qualification(p_actor,p_qualification_id,p_expected_version,p_reason,p_request_id,null::text)
$fn$;
revoke all on function public.platform_admin_qualification_removal_preview(text,uuid,integer),
 public.platform_remove_admin_qualification(text,uuid,integer,text,uuid,text),
 public.platform_remove_admin_qualification(text,uuid,integer,text,uuid) from public,anon,authenticated;
grant execute on function public.platform_admin_qualification_removal_preview(text,uuid,integer),
 public.platform_remove_admin_qualification(text,uuid,integer,text,uuid,text),
 public.platform_remove_admin_qualification(text,uuid,integer,text,uuid) to service_role;

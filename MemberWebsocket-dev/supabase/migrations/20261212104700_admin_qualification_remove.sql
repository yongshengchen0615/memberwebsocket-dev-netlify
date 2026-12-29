-- Removing a qualification is not deleting a person or revoking the
-- person's independent per-merchant grants. Keep an auditable tombstone.
alter table platform_private.admin_qualifications add column removed_at timestamptz;

create or replace function platform_private.admin_qualification_json(q platform_private.admin_qualifications)
returns jsonb language sql stable security invoker set search_path='' as $fn$
 select jsonb_build_object('id',q.id,'displayName',q.display_name,'status',q.status,
  'version',q.version,'requestedAt',q.requested_at,'updatedAt',q.updated_at,
  'reviewedAt',q.reviewed_at,'reviewReason',q.review_reason,
  'accessRevokedBefore',q.access_revoked_before,
  'removedAt',case when q.status='rejected' and q.reviewed_at=q.removed_at then q.removed_at end)
$fn$;

create or replace function public.platform_list_admin_qualifications(p_actor text) returns setof jsonb
language plpgsql stable security invoker set search_path='' as $fn$
declare root_actor boolean;
begin
 if not public.platform_is_super_admin(p_actor) then raise exception 'PLATFORM_ADMIN_REQUIRED'; end if;
 root_actor:=public.platform_is_root_super_admin(p_actor);
 return query select platform_private.admin_qualification_json(q)
  ||jsonb_build_object('applicantLineUserId',q.applicant_line_user_id,
    'canRemove',root_actor and q.applicant_line_user_id<>p_actor
      and not exists(select 1 from platform_private.super_admins s where s.line_user_id=q.applicant_line_user_id and (s.singleton is true or s.enabled is true)))
 from platform_private.admin_qualifications q order by q.requested_at,q.id;
end $fn$;

create function public.platform_remove_admin_qualification(
 p_actor text,p_qualification_id uuid,p_expected_version integer,p_reason text,p_request_id uuid
) returns jsonb language plpgsql security invoker set search_path='' as $fn$
declare q platform_private.admin_qualifications; previous platform_private.requests;
 h text; before_status text; changed_at timestamptz;
begin
 if public.platform_is_root_super_admin(p_actor) is distinct from true then raise exception 'PLATFORM_ROOT_REQUIRED'; end if;
 if p_qualification_id is null or p_request_id is null or p_expected_version is null or p_expected_version<1
    or p_reason is null or char_length(btrim(p_reason)) not between 1 and 500
 then raise exception 'PLATFORM_INVALID_INPUT'; end if;
 h:=encode(sha256(convert_to(jsonb_build_object('id',p_qualification_id,'version',p_expected_version,
  'reason',btrim(p_reason))::text,'UTF8')),'hex');
 perform pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));
 select * into previous from platform_private.requests where request_id=p_request_id;
 if found and (previous.actor<>p_actor or previous.operation<>'qualification_remove' or previous.payload_hash<>h)
 then raise exception 'PLATFORM_REQUEST_CONFLICT'; end if;
 select * into q from platform_private.admin_qualifications where id=p_qualification_id for update;
 if not found then raise exception 'PLATFORM_QUALIFICATION_NOT_FOUND'; end if;
 -- The existing root-grant change mutex also protects a review in flight.
 perform platform_private.lock_platform_reviewer(p_actor);
 if public.platform_is_root_super_admin(p_actor) is distinct from true then raise exception 'PLATFORM_ROOT_REQUIRED'; end if;
 if previous.request_id is not null then return platform_private.admin_qualification_json(q); end if;
 -- Pending Platform visits write disabled, non-singleton records. Those
 -- records must not be treated as privileged identities.
 if p_actor=q.applicant_line_user_id or exists(
  select 1 from platform_private.super_admins s where s.line_user_id=q.applicant_line_user_id and (s.singleton is true or s.enabled is true))
 then raise exception 'PLATFORM_QUALIFICATION_PROTECTED'; end if;
 if q.version<>p_expected_version then raise exception 'PLATFORM_CONFLICT'; end if;
 if q.status not in ('approved','suspended') then raise exception 'PLATFORM_QUALIFICATION_TRANSITION'; end if;
 -- Merchant submit/approve first locks this qualification FOR SHARE, so an
 -- in-flight merchant application cannot slip between this check and commit.
 if exists(select 1 from platform_private.tenants t where t.owner_line_user_id=q.applicant_line_user_id)
  or exists(select 1 from platform_private.applications a where a.qualification_id=q.id and a.status in ('approved','pending'))
 then raise exception 'PLATFORM_QUALIFICATION_MERCHANT_LINKED'; end if;

 changed_at:=clock_timestamp();
 before_status:=q.status;
 update platform_private.admin_qualifications set status='rejected',reviewed_by=p_actor,
  reviewed_at=changed_at,removed_at=changed_at,review_reason=btrim(p_reason),version=version+1,
  access_revoked_before=greatest(changed_at,access_revoked_before),updated_at=changed_at
 where id=q.id returning * into q;
 insert into platform_private.audit_events(actor,action,detail)
 values(p_actor,'ADMIN_QUALIFICATION_REMOVED',
  jsonb_build_object('qualificationId',q.id,'before',before_status,'after','removed','version',q.version));
 insert into platform_private.requests(request_id,actor,operation,payload_hash,result)
 values(p_request_id,p_actor,'qualification_remove',h,platform_private.admin_qualification_json(q));
 return platform_private.admin_qualification_json(q);
end $fn$;

revoke all on function public.platform_remove_admin_qualification(text,uuid,integer,text,uuid) from public,anon,authenticated;
grant execute on function public.platform_remove_admin_qualification(text,uuid,integer,text,uuid) to service_role;

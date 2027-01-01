-- Keep the #97 rejection, reason and immutable request history in place.
-- Removal has no path to an approved tenant, its data, or its qualification.
alter table platform_private.applications add column removed_at timestamptz,
 add constraint only_rejected_application_removed
 check (removed_at is null or (status='rejected' and tenant_id is null));

-- Retain the exact #97 guards, provisioning and portal-idle wrappers. Filter
-- every active lookup, including the locked reads used for resubmission and
-- review replay. Refuse to migrate if the expected source has drifted.
do $migration$
declare signature text; needle text; replacement text; definition text;
begin
 for signature,needle,replacement in values
  ('public.platform_my_merchant_applications(text)',
   'where a.applicant_line_user_id=p_actor order by','where a.applicant_line_user_id=p_actor and a.removed_at is null order by'),
  ('public.platform_list_applications(text)',
   'applications a order by','applications a where a.removed_at is null order by'),
  ('public.platform_get_merchant_application(text,uuid)',
   'where id=p_application_id and applicant_line_user_id=p_actor','where id=p_application_id and applicant_line_user_id=p_actor and removed_at is null'),
  ('platform_private.require_single_merchant_owner(text,boolean)',
   'applications where applicant_line_user_id=p_actor','applications where applicant_line_user_id=p_actor and removed_at is null'),
  ('public.platform_my_application_before_portal_idle(text)',
   'applications where applicant_line_user_id=p_actor','applications where applicant_line_user_id=p_actor and removed_at is null'),
  ('public.platform_my_merchant_context_before_portal_idle(text,text,timestamptz)',
   'where applicant_line_user_id=p_actor and slug=p_slug','where applicant_line_user_id=p_actor and slug=p_slug and removed_at is null'),
  ('public.platform_submit_merchant_application(text,text,text,uuid,uuid,integer)',
   'where id=p_application_id and applicant_line_user_id=p_actor for update',
   'where id=p_application_id and applicant_line_user_id=p_actor and removed_at is null for update'),
  ('public.platform_review_merchant_application(text,uuid,integer,text,text,jsonb,uuid)',
   'where id=p_application_id for update;',
   'where id=p_application_id and removed_at is null for update;
 if not found then raise exception ''PLATFORM_APPLICATION_NOT_FOUND''; end if;')
 loop
  definition:=pg_get_functiondef(signature::regprocedure);
  if cardinality(string_to_array(definition,needle)) is distinct from 2
     or position('removed_at' in definition)>0 then
   raise exception 'MERCHANT_APPLICATION_DEFINITION_DRIFT: %',signature;
  end if;
  execute replace(definition,needle,replacement);
 end loop;
end $migration$;

create function public.platform_remove_merchant_application(
 p_actor text,p_application_id uuid,p_slug text,p_expected_version integer,
 p_request_id uuid,p_as_reviewer boolean,p_issued_at timestamptz
) returns jsonb language plpgsql security invoker set search_path='' as $fn$
declare a platform_private.applications; q platform_private.admin_qualifications;
 previous platform_private.requests; h text; result jsonb;
begin
 if p_actor is null or p_actor !~ '^U[0-9a-f]{32}$' or p_as_reviewer is null
    or p_application_id is null or p_request_id is null or p_expected_version is null or p_expected_version<1
    or p_slug is null or char_length(p_slug) not between 3 and 40 or p_slug !~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*$'
 then raise exception 'PLATFORM_INVALID_INPUT'; end if;
 if p_as_reviewer and public.platform_is_super_admin(p_actor) is distinct from true
 then raise exception 'PLATFORM_ADMIN_REQUIRED'; end if;

 h:=encode(sha256(convert_to(jsonb_build_object('id',p_application_id,'slug',p_slug,
  'version',p_expected_version,'reviewer',p_as_reviewer)::text,'UTF8')),'hex');
 perform pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));
 -- Lock in the same order as submission/review. The account route never
 -- acquires reviewer powers, even when the account holds both roles.
 if not p_as_reviewer then
  select * into q from platform_private.admin_qualifications
   where applicant_line_user_id=p_actor for share;
  if not found or q.status<>'approved' then raise exception 'PLATFORM_QUALIFICATION_REQUIRED'; end if;
  if p_issued_at is null or not isfinite(p_issued_at) or p_issued_at>clock_timestamp()+interval '60 seconds'
     or p_issued_at<=q.access_revoked_before then raise exception 'TENANT_REAUTH_REQUIRED'; end if;
 end if;
 select * into a from platform_private.applications where id=p_application_id and slug=p_slug
  and (p_as_reviewer or (applicant_line_user_id=p_actor and qualification_id=q.id)) for update;
 if not found then raise exception 'PLATFORM_APPLICATION_NOT_FOUND'; end if;
 if p_as_reviewer then perform platform_private.lock_platform_reviewer(p_actor); end if;
 select * into previous from platform_private.requests where request_id=p_request_id;
 if found then
  if previous.actor<>p_actor or previous.operation<>'merchant_application_remove' or previous.payload_hash<>h
  then raise exception 'PLATFORM_REQUEST_CONFLICT'; end if;
  return previous.result;
 end if;
 if a.removed_at is not null then raise exception 'PLATFORM_APPLICATION_NOT_FOUND'; end if;
 if a.version<>p_expected_version then raise exception 'PLATFORM_CONFLICT'; end if;
 if a.status<>'rejected' or a.tenant_id is not null then raise exception 'PLATFORM_APPLICATION_NOT_REJECTED'; end if;

 update platform_private.applications set removed_at=clock_timestamp(),updated_at=clock_timestamp(),version=version+1
  where id=a.id returning * into a;
 insert into platform_private.audit_events(actor,action,detail)
  values(p_actor,'MERCHANT_APPLICATION_REMOVED',jsonb_build_object('applicationId',a.id,
   'version',a.version,'scope',case when p_as_reviewer then 'reviewer' else 'owner' end));
 result:=jsonb_build_object('id',a.id,'version',a.version,'removed',true);
 insert into platform_private.requests(request_id,actor,operation,payload_hash,result)
  values(p_request_id,p_actor,'merchant_application_remove',h,result);
 return result;
end $fn$;

revoke all on function public.platform_remove_merchant_application(text,uuid,text,integer,uuid,boolean,timestamptz) from public,anon,authenticated;
grant execute on function public.platform_remove_merchant_application(text,uuid,text,integer,uuid,boolean,timestamptz) to service_role;

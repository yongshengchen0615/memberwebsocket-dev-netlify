-- A merchant feature switch cuts off the tenant's sessions, not each staff
-- member's approval. A separate delivery boundary prevents replay on resume.
alter table platform_private.frontdesk_staff add column feature_only_legacy_cutoff timestamptz;
create table platform_private.frontdesk_feature_resumptions (
 tenant_id uuid primary key references platform_private.tenants(id) on delete cascade,
 resumed_at timestamptz not null
);
alter table platform_private.frontdesk_feature_resumptions enable row level security;
revoke all on platform_private.frontdesk_feature_resumptions from public,anon,authenticated,service_role;

-- Repair the old writer's duplicated cutoff only if the most recent staff
-- row and the exact feature-revocation request were written by the SAME
-- transaction. Do not infer this from nearby dates, or affect rows that were
-- since touched by a staff approval/identity/preferences change.
with attributed as materialized (
 select s.id,s.access_revoked_before as cutoff,s.xmin as row_xmin
 from platform_private.frontdesk_staff s
 join platform_private.tenants t on t.id=s.tenant_id
 where s.status='approved' and s.oa_verified_at is not null
   and s.xmin::text::bigint>=3
   and s.access_revoked_before >= (t.module_line#>>'{booking,frontdesk,featureRevokedBefore}')::timestamptz
   and greatest(s.oa_verified_at,s.reviewed_at)<s.access_revoked_before
   and exists (
    select 1 from platform_private.requests q
    where q.xmin=s.xmin and q.operation in ('features','features_and_entitlements')
      and q.result->>'id'=s.tenant_id::text
      and q.result#>>'{module_line,booking,frontdesk,featureRevokedBefore}'=
          t.module_line#>>'{booking,frontdesk,featureRevokedBefore}'
      and (q.result#>>'{features,frontdesk}'='false' or q.result#>>'{features,booking}'='false')
      and (q.result->>'updated_at')::timestamptz<=s.access_revoked_before
      and s.access_revoked_before<(q.result->>'updated_at')::timestamptz+interval '1 hour'
   )
), restored as (
 update platform_private.frontdesk_staff s set feature_only_legacy_cutoff=a.cutoff
 from attributed a where s.id=a.id and s.xmin=a.row_xmin and s.access_revoked_before=a.cutoff and s.status='approved'
 returning s.tenant_id
)
insert into platform_private.frontdesk_feature_resumptions
select distinct tenant_id,statement_timestamp() from restored;

create function platform_private.mark_frontdesk_feature_resume() returns trigger
language plpgsql security definer set search_path='' as $fn$
begin
 if coalesce(old.features->>'booking'='true' and old.features->>'frontdesk'='true',false)=false
  and new.features->>'booking'='true' and new.features->>'frontdesk'='true' then
  insert into platform_private.frontdesk_feature_resumptions(tenant_id,resumed_at)
  values(new.id,clock_timestamp()) on conflict(tenant_id) do update set resumed_at=excluded.resumed_at;
 end if;
 return new;
end $fn$;
create trigger mark_frontdesk_feature_resume after update of features on platform_private.tenants
for each row when (old.features is distinct from new.features)
execute function platform_private.mark_frontdesk_feature_resume();

create function platform_private.frontdesk_staff_approval_current(p_staff platform_private.frontdesk_staff)
returns boolean language sql immutable security invoker set search_path='' as $fn$
 select p_staff.status='approved' and p_staff.oa_verified_at is not null
 and (greatest(p_staff.oa_verified_at,p_staff.reviewed_at)>coalesce(p_staff.access_revoked_before,'-infinity'::timestamptz)
      or coalesce(p_staff.feature_only_legacy_cutoff=p_staff.access_revoked_before,false))
$fn$;
revoke all on function platform_private.mark_frontdesk_feature_resume(),
 platform_private.frontdesk_staff_approval_current(platform_private.frontdesk_staff)
 from public,anon,authenticated,service_role;

do $patch$
declare src text;signature text;
  writer constant text:=$sql$ if v_revoked then
   update platform_private.frontdesk_staff
     set access_revoked_before=clock_timestamp(),updated_at=clock_timestamp()
     where tenant_id=p_tenant_id and status='approved';
 end if;$sql$;
  entitlements_writer constant text:=$sql$ IF v_revoked THEN
  UPDATE platform_private.frontdesk_staff
   SET access_revoked_before=clock_timestamp(),updated_at=clock_timestamp()
   WHERE tenant_id=p_tenant_id AND status='approved';
 END IF;$sql$;
  approval constant text:=$sql$greatest(fs.oa_verified_at,fs.reviewed_at)>coalesce(fs.access_revoked_before,'-infinity'::timestamptz)$sql$;
begin
 foreach signature in array array[
  'public.platform_update_tenant_features(text,uuid,integer,jsonb,uuid,text)',
  'public.platform_update_tenant_feature_entitlements(text,uuid,integer,jsonb,jsonb,uuid,text)'
 ] loop
  select pg_get_functiondef(signature::regprocedure) into strict src;
  if position('featureRevokedBefore' in src)=0 or
    (position(writer in src)=0 and position(entitlements_writer in src)=0)
  then raise exception 'FRONTDESK_FEATURE_WRITER_CONTRACT';end if;
  execute replace(replace(src,writer,''),entitlements_writer,'');
 end loop;
 select pg_get_functiondef('public.platform_shared_frontdesk_notice_delivery(uuid,uuid,integer)'::regprocedure) into strict src;
 if position(approval in src)=0 then raise exception 'FRONTDESK_RESUME_DELIVERY_CONTRACT';end if;
 execute replace(src,approval,'platform_private.frontdesk_staff_approval_current(fs)');
end $patch$;

create or replace function platform_private.merchant_frontdesk_shared_recipients(r jsonb)
returns table(recipient text,valid_since timestamptz) language sql stable set search_path='' as $fn$
 select a.line_user_id,greatest(a.oa_verified_at,a.reviewed_at,a.updated_at,p.verified_at,
   (r->>'selectedAt')::timestamptz,(r->>'verifiedAt')::timestamptz,
   source_feature.resumed_at,(r->>'targetFeatureResumedAt')::timestamptz)
 from platform_private.frontdesk_staff a
 left join platform_private.frontdesk_notification_proofs p on p.staff_id=a.id and p.source_key=r->>'routeKey'
 left join platform_private.frontdesk_feature_resumptions source_feature on source_feature.tenant_id=a.tenant_id
 where a.tenant_id=(r->>'tenantId')::uuid and a.login_channel_id=r->>'loginChannelId'
  and a.receive_notifications and platform_private.frontdesk_staff_approval_current(a)
  and (r->>'tracked' is distinct from 'true' or p.staff_id is not null)
$fn$;

create or replace function platform_private.merchant_frontdesk_shared_active(t platform_private.tenants)
returns jsonb language sql stable security definer set search_path='' as $fn$
 select r.route||jsonb_build_object('sourceVersion',c.version,'selectedAt',b.selected_at,
                                    'targetFeatureResumedAt',target_feature.resumed_at)
 from platform_private.merchant_frontdesk_shared_choices b
 join platform_private.merchant_frontdesk_shared_source c on c.singleton and c.version=b.source_version
 join platform_private.admin_qualifications q on q.applicant_line_user_id=t.owner_line_user_id and q.status='approved'
 left join platform_private.frontdesk_feature_resumptions target_feature on target_feature.tenant_id=t.id
 cross join lateral (select platform_private.merchant_frontdesk_shared_route(c.tenant_id) as route) r
 where b.tenant_id=t.id and c.tenant_id<>t.id and t.status='active'
   and t.features->>'booking'='true' and t.features->>'frontdesk'='true'
   and coalesce(t.expires_at,'infinity')>clock_timestamp() and r.route is not null
   and exists(select 1 from platform_private.merchant_frontdesk_shared_recipients(r.route))
$fn$;
notify pgrst,'reload schema';

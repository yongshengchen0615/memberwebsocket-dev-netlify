-- TEST only. The owner may nominate one already queued original. This is
-- independent of permission to observe, confirm, dispatch or use a device.
create table platform_private.mobilerun_oa_capture (
 singleton boolean primary key default true check(singleton),
 permit uuid not null, salt uuid not null, principal bytea not null, recipient bytea not null,
 tenant_id uuid not null, job_id uuid not null, booking_id uuid not null,
 booking_version timestamptz not null, destination_id uuid not null, epoch uuid not null,
 armed_at timestamptz not null, expires_at timestamptz not null
);
alter table platform_private.mobilerun_oa_capture enable row level security;
revoke all on platform_private.mobilerun_oa_capture from public,anon,authenticated,service_role;

-- Check the actual current booking and designated recipient both before
-- computing a fingerprint and when recording the task. No chat-name match.
create function platform_private.mobilerun_oa_capture_valid(
 c platform_private.mobilerun_oa_capture,p_status text
) returns boolean language plpgsql set search_path='' as $fn$
declare shop text; ok boolean;
begin
 if c.expires_at<=clock_timestamp() then return false;end if;
 perform 1 from platform_private.super_admins s join public.admins a on a.id=s.admin_id
 where s.singleton and s.enabled and s.line_user_id=a.line_user_id
  and a.role='admin' and a.status='active'
  and sha256(convert_to(c.salt::text||a.line_user_id,'UTF8'))=c.principal
 for share of s,a nowait;
 if not found then return false;end if;
 select t.runtime_schema into shop from platform_private.tenants t
 join platform_private.mobilerun_booking_relay_jobs j on j.tenant_id=t.id
 where t.id=c.tenant_id and (t.access_revoked_before is null or t.access_revoked_before<c.armed_at)
  and j.id=c.job_id and j.booking_id=c.booking_id and j.booking_version=c.booking_version
  and j.destination_id=c.destination_id and j.route_epoch=c.epoch
  and j.event_kind='created' and j.status=p_status and j.provider_task_id is null
  and j.submission_binding is null and platform_private.mobilerun_pair_route_current(j)
 for share of j,t nowait;
 if not found then return false;end if;
 execute format($q$
  select true from %1$I.bookings b join %1$I.members m on m.id=b.member_id
  where b.id=$1 and b.status='pending' and b.updated_at=$2 and m.status='active'
   and sha256(convert_to($3::text||m.line_user_id,'UTF8'))=$4
  for share of b,m nowait
 $q$,shop) into ok using c.booking_id,c.booking_version,c.salt,c.recipient;
 return ok is true and c.expires_at>clock_timestamp();
end $fn$;
revoke all on function platform_private.mobilerun_oa_capture_valid(platform_private.mobilerun_oa_capture,text)
 from public,anon,authenticated,service_role;

create function platform_private.mobilerun_oa_arm_capture(
 p_actor text,p_tenant uuid,p_job uuid,p_booking uuid,p_recipient text
) returns uuid language plpgsql set search_path='' as $fn$
declare c platform_private.mobilerun_oa_capture;
begin
 perform pg_advisory_xact_lock(1936588913,1);
 perform platform_private.mobilerun_require_platform_root(p_actor);
 if coalesce(p_recipient,'')!~'^U[0-9a-f]{32}$' then return null;end if;
 delete from platform_private.mobilerun_oa_capture where expires_at<=clock_timestamp();
 if exists(select 1 from platform_private.mobilerun_oa_capture) then return null;end if;
 select booking_version,destination_id,route_epoch into c.booking_version,c.destination_id,c.epoch
 from platform_private.mobilerun_booking_relay_jobs
 where tenant_id=p_tenant and id=p_job and booking_id=p_booking and status='queued';
 if not found then return null;end if;
 c.singleton:=true; c.tenant_id:=p_tenant; c.job_id:=p_job; c.booking_id:=p_booking;
 c.permit:=gen_random_uuid(); c.salt:=gen_random_uuid(); c.armed_at:=clock_timestamp();
 c.expires_at:=c.armed_at+interval '2 minutes';
 c.principal:=sha256(convert_to(c.salt::text||p_actor,'UTF8'));
 c.recipient:=sha256(convert_to(c.salt::text||p_recipient,'UTF8'));
 if platform_private.mobilerun_oa_capture_valid(c,'queued') is not true then return null;end if;
 insert into platform_private.mobilerun_oa_capture select c.*;
 return c.permit;
end $fn$;
revoke all on function platform_private.mobilerun_oa_arm_capture(text,uuid,uuid,uuid,text)
 from public,anon,authenticated,service_role;

create function platform_private.mobilerun_oa_disarm_capture(p_actor text,p_permit uuid)
returns boolean language plpgsql set search_path='' as $fn$
begin
 perform pg_advisory_xact_lock(1936588913,1);
 perform platform_private.mobilerun_require_platform_root(p_actor);
 delete from platform_private.mobilerun_oa_capture
 where permit=p_permit and principal=sha256(convert_to(salt::text||p_actor,'UTF8'));
 return found;
end $fn$;
revoke all on function platform_private.mobilerun_oa_disarm_capture(text,uuid)
 from public,anon,authenticated,service_role;

create function public.mobilerun_relay_capture_permit(p_tenant uuid,p_lease uuid,p_job uuid)
returns uuid language plpgsql security definer set search_path='' as $fn$
declare c platform_private.mobilerun_oa_capture;
begin
 select * into c from platform_private.mobilerun_oa_capture
 where tenant_id=p_tenant and job_id=p_job and expires_at>clock_timestamp() for share nowait;
 if not found or not exists(select 1 from platform_private.mobilerun_booking_relay_lanes
  where tenant_id=p_tenant and lease_id=p_lease and lease_until>clock_timestamp()) then return null;end if;
 if platform_private.mobilerun_oa_capture_valid(c,'submitting') then return c.permit;end if;
 return null;
exception when others then
 -- Optional evidence must never block ordinary task tracking.
 return null;
end $fn$;
revoke all on function public.mobilerun_relay_capture_permit(uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.mobilerun_relay_capture_permit(uuid,uuid,uuid) to service_role;

-- Keep the original lease-locked record_task transition and exact JSON check.
-- Even an old worker or revoked permit can only record the ordinary task.
do $patch$
declare
 d text:=pg_get_functiondef('public.mobilerun_relay_record_submission(uuid,uuid,uuid,text,jsonb)'::regprocedure);
 marker text:='select platform_private.mobilerun_submission_binding(j,e.reply_reference,p_task,p_submission->>''messageSha256'')';
 gate text:=$body$
 if jsonb_typeof(p_submission->'capturePermit')='string'
  and p_submission->>'capturePermit'=public.mobilerun_relay_capture_permit(p_tenant,p_lease,p_job)::text then
  p_submission:=p_submission-'capturePermit';
 else
  p_submission:=null;
 end if;
 delete from platform_private.mobilerun_oa_capture where tenant_id=p_tenant and job_id=p_job;
 $body$;
begin
 if array_length(string_to_array(d,marker),1) is distinct from 2
  or position('capturePermit' in d)>0 then raise exception 'OA_CAPTURE_RECORD_DRIFT';end if;
 execute replace(d,marker,gate||marker);
 d:=pg_get_functiondef('platform_private.mobilerun_oa_prune()'::regprocedure);
 marker:='cutoff:=clock_timestamp();';
 if array_length(string_to_array(d,marker),1) is distinct from 2
  or position('mobilerun_oa_capture' in d)>0 then raise exception 'OA_CAPTURE_PRUNE_DRIFT';end if;
 execute replace(d,marker,marker||' delete from platform_private.mobilerun_oa_capture where expires_at<=cutoff;');
end $patch$;
notify pgrst,'reload schema';

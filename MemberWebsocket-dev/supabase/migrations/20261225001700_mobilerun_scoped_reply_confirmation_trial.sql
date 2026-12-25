-- TEST only. Allow one previously proven test reservation to exercise the
-- canonical worker and notification transaction without enabling any other
-- reply scan. No permit/scan is created and global capability stays off.
alter table platform_private.mobilerun_reply_scans
 add column trial_proof_id uuid references platform_private.mobilerun_native_diagnostic_permits(id),
 add column trial_expires_at timestamptz,
 add constraint mobilerun_reply_trial_expiry check ((trial_proof_id is null and trial_expires_at is null) or
 (trial_proof_id is not null and trial_expires_at>created_at and trial_expires_at<=created_at+interval '10 minutes' and cardinality(refs)=1));
create unique index mobilerun_reply_trial_once on platform_private.mobilerun_reply_scans(trial_proof_id) where trial_proof_id is not null;

-- The actual test notification is allowed only to the very same verified
-- root actor, never to another member. Lock recipient identity during the
-- canonical write, not when browsing/queuing. No personal data is returned.
create function platform_private.mobilerun_reply_trial_recipient(p platform_private.mobilerun_native_diagnostic_permits,p_lock boolean default false)
returns boolean language plpgsql set search_path='' as $$
declare bid uuid; allowed boolean;
begin
 if p.id is null or not platform_private.mobilerun_native_diagnostic_scope(p.tenant_id,p.destination_id,p.route_epoch,p.reference,p.actor) then return false;end if;
 if not exists(select 1 from platform_private.tenants t where t.id=p.tenant_id and t.runtime_schema='business_0870f970075f444dba5388374ffc2706') then return false;end if;
 if p_lock then
  perform 1 from platform_private.super_admins s join public.admins a on a.id=s.admin_id where s.line_user_id=p.actor and a.line_user_id=p.actor and s.singleton and s.enabled and a.role='admin' and a.status='active' for share of s,a nowait;
  if not found then return false;end if;
 end if;
 select c.booking_id into bid from platform_private.mobilerun_reply_candidates_scoped(p.tenant_id,p.destination_id,1,null,array[p.reference]) c where c.reference=p.reference;
 if bid is null then return false;end if;
 execute 'select true from business_0870f970075f444dba5388374ffc2706.bookings b join business_0870f970075f444dba5388374ffc2706.members m on m.id=b.member_id where b.id=$1 and m.line_user_id=$2 and not coalesce((to_jsonb(m)->>''is_test_account'')::boolean,false)'||case when p_lock then ' for share of m nowait' else '' end
  into allowed using bid,p.actor;
 return coalesce(allowed,false);
exception when undefined_table or undefined_column or invalid_schema_name or lock_not_available then return false;
end $$;
revoke all on function platform_private.mobilerun_reply_trial_recipient(platform_private.mobilerun_native_diagnostic_permits,boolean) from public,anon,authenticated,service_role;

create function platform_private.mobilerun_reply_trial_proven(p platform_private.mobilerun_native_diagnostic_permits)
returns boolean language sql set search_path='' as $$
 select coalesce(p.finished_at is not null and p.consumed_at is not null and p.dispatched_at is not null
 and p.finished_at>=clock_timestamp()-interval '24 hours' and p.finished_at<=clock_timestamp()
 and p.result->'sameCredentialAccess'='true'::jsonb and p.result->'scopeOk'='true'::jsonb
 and p.result->'rawStructureOk'='true'::jsonb and p.result->'targetUnique'='true'::jsonb
 and ((p.result->'jumpVerified'='true'::jsonb and coalesce(p.result->'directVerified','false'::jsonb)='false'::jsonb)
   or (p.result->'directVerified'='true'::jsonb and p.result->'jumpVerified'='false'::jsonb)),false)
$$;
revoke all on function platform_private.mobilerun_reply_trial_proven(platform_private.mobilerun_native_diagnostic_permits) from public,anon,authenticated,service_role;

create function platform_private.mobilerun_reply_trial_live(p_scan uuid,p_lock boolean default false)
returns boolean language plpgsql set search_path='' as $$
declare r platform_private.mobilerun_reply_scans; p platform_private.mobilerun_native_diagnostic_permits;
begin
 select * into r from platform_private.mobilerun_reply_scans where id=p_scan and trial_proof_id is not null
  and status in('queued','submitting','running') and trial_expires_at>clock_timestamp();
 if not found then return false;end if;
 select * into p from platform_private.mobilerun_native_diagnostic_permits where id=r.trial_proof_id;
 if not found or not platform_private.mobilerun_reply_trial_proven(p) or r.tenant_id<>p.tenant_id or r.destination_id<>p.destination_id
  or r.route_epoch<>p.route_epoch or r.refs is distinct from array[p.reference] then return false;end if;
 if not exists(select 1 from platform_private.mobilerun_reply_settings cfg where cfg.tenant_id=p.tenant_id and cfg.enabled and cfg.revision=r.revision) then return false;end if;
 return platform_private.mobilerun_reply_trial_recipient(p,p_lock);
end $$;
revoke all on function platform_private.mobilerun_reply_trial_live(uuid,boolean) from public,anon,authenticated,service_role;

create function platform_private.mobilerun_reply_worker_scan_allowed(p_scan uuid)
returns boolean language sql set search_path='' as $$
 select coalesce((select case when s.trial_proof_id is not null then platform_private.mobilerun_reply_trial_live(s.id) else platform_private.mobilerun_reply_verified() end from platform_private.mobilerun_reply_scans s where s.id=p_scan),false)
$$;
revoke all on function platform_private.mobilerun_reply_worker_scan_allowed(uuid) from public,anon,authenticated,service_role;
create function platform_private.mobilerun_reply_trial_tenant(p_tenant uuid)
returns boolean language sql set search_path='' as $$
 select exists(select 1 from platform_private.mobilerun_reply_scans s where s.tenant_id=p_tenant and s.trial_proof_id is not null and s.status in('queued','submitting','running') and platform_private.mobilerun_reply_trial_live(s.id))
$$;
revoke all on function platform_private.mobilerun_reply_trial_tenant(uuid) from public,anon,authenticated,service_role;

-- Explicit root test action only, after new authorization. A valid diagnostic
-- does not arm anything by itself. Prior ordinary work is never preempted.
create function public.platform_mobilerun_reply_trial_arm(p_actor text,p_proof uuid)
returns uuid language plpgsql security definer set search_path='' as $$
declare p platform_private.mobilerun_native_diagnostic_permits; rev uuid; stamp timestamptz; sid uuid;
begin
 perform platform_private.mobilerun_require_platform_root(p_actor);
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 select * into p from platform_private.mobilerun_native_diagnostic_permits where id=p_proof and actor=p_actor;
 if not found then return null;end if;
 -- An expired, never-submitted trial must not hold a room indefinitely.
 update platform_private.mobilerun_reply_scans set status='cancelled',updated_at=clock_timestamp() where trial_proof_id is not null and status='queued' and trial_expires_at<=clock_timestamp();
 if not platform_private.mobilerun_reply_trial_proven(p) or not platform_private.mobilerun_native_diagnostic_idle(null)
  or not platform_private.mobilerun_reply_trial_recipient(p,true) then return null;end if;
 if exists(select 1 from platform_private.mobilerun_reply_scans where trial_proof_id=p.id or (trial_proof_id is not null and status in('queued','submitting','running') and trial_expires_at>clock_timestamp())) then return null;end if;
 select revision into rev from platform_private.mobilerun_reply_settings where tenant_id=p.tenant_id and enabled;
 if rev is null then return null;end if;
 stamp:=clock_timestamp();
 insert into platform_private.mobilerun_reply_scans(tenant_id,destination_id,revision,route_epoch,refs,created_at,trial_proof_id,trial_expires_at)
 values(p.tenant_id,p.destination_id,rev,p.route_epoch,array[p.reference],stamp,p.id,stamp+interval '10 minutes') on conflict do nothing returning id into sid;
 return sid;
end $$;
revoke all on function public.platform_mobilerun_reply_trial_arm(text,uuid) from public,anon,authenticated,service_role;
grant execute on function public.platform_mobilerun_reply_trial_arm(text,uuid) to service_role;

-- Preserve the existing scope and scheduler contracts. A trial does not
-- run the global due/warm planner or change ordinary priority. Exact anchor
-- replacement aborts deployment if the canonical source has drifted.
do $patch$
declare d text; item record; n int;
begin
 for item in select * from (values
 ('platform_private.mobilerun_reply_scan_scope(uuid)', 'if not found then return null;end if;', 'if not found then return null;end if; if r.trial_proof_id is not null and not platform_private.mobilerun_reply_trial_live(r.id) then return null;end if;'),
 ('public.mobilerun_relay_next_tenant()', 'return platform_private.mobilerun_relay_next_tenant_normal();', 'if not platform_private.mobilerun_reply_verified() and platform_private.mobilerun_relay_ordinary_candidate() is null and not exists(select 1 from platform_private.mobilerun_booking_relay_jobs where status in(''submitting'',''running'')) then select s.tenant_id into due from platform_private.mobilerun_reply_scans s join platform_private.mobilerun_booking_relay_lanes l using(tenant_id) where s.status=''queued'' and s.trial_proof_id is not null and l.phase in(''off'',''starting'',''owned'') and not exists(select 1 from platform_private.mobilerun_booking_relay_lanes other where other.tenant_id<>s.tenant_id and other.phase<>''off'') and platform_private.mobilerun_reply_trial_live(s.id) limit 1; if due is not null then return due;end if;end if; return platform_private.mobilerun_relay_next_tenant_normal();'),
 ('public.mobilerun_relay_next_work()', 'coalesce(platform_private.mobilerun_reply_verified(),false)', '(coalesce(platform_private.mobilerun_reply_verified(),false) or platform_private.mobilerun_reply_trial_tenant(tenant))'),
 ('public.mobilerun_relay_acquire_work(uuid)', 'coalesce(platform_private.mobilerun_reply_verified(),false)', '(coalesce(platform_private.mobilerun_reply_verified(),false) or platform_private.mobilerun_reply_trial_tenant(p_tenant))'),
 ('public.mobilerun_reply_worker(uuid,uuid,text,uuid,text,text,text,uuid[])','verified:=coalesce(platform_private.mobilerun_reply_verified(),false);','verified:=coalesce(platform_private.mobilerun_reply_verified(),false) or platform_private.mobilerun_reply_trial_tenant(p_tenant);'),
 ('public.mobilerun_reply_worker(uuid,uuid,text,uuid,text,text,text,uuid[])','s.status=''queued''
   and platform_private.mobilerun_reply_scan_scope(s.id) is not null','s.status=''queued'' and platform_private.mobilerun_reply_worker_scan_allowed(s.id)
   and platform_private.mobilerun_reply_scan_scope(s.id) is not null'),
 ('public.mobilerun_reply_worker(uuid,uuid,text,uuid,text,text,text,uuid[])','if not verified then return ''false''::jsonb;end if;
  return to_jsonb(platform_private.mobilerun_reply_record_review','if not verified or not platform_private.mobilerun_reply_worker_scan_allowed(p_scan) then return ''false''::jsonb;end if;
  return to_jsonb(platform_private.mobilerun_reply_record_review'),
 ('platform_private.mobilerun_reply_claim(uuid,uuid)','where tenant_id=p_tenant and status=''queued'' and (not normal_work','where tenant_id=p_tenant and status=''queued'' and platform_private.mobilerun_reply_worker_scan_allowed(id) and (not normal_work'),
 ('platform_private.mobilerun_reply_claim(uuid,uuid)','set status=''submitting'',claim_lease=p_lease,priority_room_at_claim=normal_work,updated_at=clock_timestamp()','set status=''submitting'',claim_lease=p_lease,priority_room_at_claim=normal_work,phone_cycle=case when trial_proof_id is not null then (select phone_cycle from platform_private.mobilerun_reply_runtime where singleton) else phone_cycle end,updated_at=clock_timestamp()'),
 ('platform_private.mobilerun_reply_authorize_scope(uuid,uuid,uuid,text,text,uuid[])','where id=p_scan and tenant_id=p_tenant for update;
 if not found then return false;end if;','where id=p_scan and tenant_id=p_tenant for update;
 if not found or not platform_private.mobilerun_reply_worker_scan_allowed(p_scan) then return false;end if;'),
 ('public.mobilerun_reply_finish_verified(uuid,uuid,uuid,text,uuid[],uuid[])','if verified is distinct from true then return false;end if;', 'if not platform_private.mobilerun_reply_worker_scan_allowed(p_scan) or (verified is distinct from true and not platform_private.mobilerun_reply_trial_live(p_scan,true)) then return false;end if;'),
 ('public.mobilerun_reply_finish_verified(uuid,uuid,uuid,text,uuid[],uuid[])','perform platform_private.confirm_authorized_merchant_booking(merchant.runtime_schema,','if scan.trial_proof_id is not null and scan.trial_expires_at<=clock_timestamp() then raise exception ''RELAY_REPLY_TRIAL_EXPIRED'';end if; perform platform_private.confirm_authorized_merchant_booking(merchant.runtime_schema,'),
 ('public.mobilerun_reply_finish_verified(uuid,uuid,uuid,text,uuid[],uuid[])','remaining:=array_remove(remaining,ref);
 end loop;','remaining:=array_remove(remaining,ref);
  if scan.trial_proof_id is not null and scan.trial_expires_at<=clock_timestamp() then raise exception ''RELAY_REPLY_TRIAL_EXPIRED'';end if;
 end loop;'),
 ('public.mobilerun_reply_finish_observed(uuid,uuid,uuid,text,uuid[],uuid[],jsonb)','if capability is distinct from true then return false;end if;', 'if not platform_private.mobilerun_reply_worker_scan_allowed(p_scan) or (capability is distinct from true and not platform_private.mobilerun_reply_trial_live(p_scan,true)) then return false;end if;')
 ) x(signature,anchor,replacement) loop
  d:=pg_get_functiondef(item.signature::regprocedure);
  n:=length(d)-length(replace(d,item.anchor,''));
  if n<>length(item.anchor) then raise exception 'RELAY_TRIAL_CONTRACT_DRIFT: %',item.signature;end if;
  execute replace(d,item.anchor,item.replacement);
 end loop;
end $patch$;
notify pgrst,'reload schema';

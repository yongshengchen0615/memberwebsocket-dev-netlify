-- No raw provider output can be recorded. Finish releases ONLY the exact
-- borrowed off-lane lease; never change its phase, cycle, booking or queues.
-- No successful boolean can open the native recognition capability gate.
-- The optional directVerified flag denotes independent co-visible proof, not a jump.
-- Preserve the original five-boolean diagnostic contract for existing callers and rows.
create or replace function public.mobilerun_native_diagnostic_finish(p_permit uuid,p_lease uuid,p_result jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare p platform_private.mobilerun_native_diagnostic_permits; proof jsonb; valid boolean; k text;
 empty_result constant jsonb:='{"sameCredentialAccess":false,"scopeOk":false,"rawStructureOk":false,"targetUnique":false,"jumpVerified":false}'::jsonb;
begin
 if p_permit is null or p_lease is null then return empty_result;end if;
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 select * into p from platform_private.mobilerun_native_diagnostic_permits where id=p_permit and lease_id=p_lease
  and consumed_at is not null and finished_at is null for update;
 if not found then return empty_result;end if;
 proof:=empty_result;
 if jsonb_typeof(p_result)='object' and ((select count(*) from jsonb_object_keys(p_result))=5
  or ((select count(*) from jsonb_object_keys(p_result))=6 and jsonb_typeof(p_result->'directVerified')='boolean')) then
  valid:=true;
  for k in select jsonb_object_keys(empty_result) loop
   if jsonb_typeof(p_result->k) is distinct from 'boolean' then valid:=false;end if;
  end loop;
  if p_result ? 'directVerified' and (jsonb_typeof(p_result->'directVerified') is distinct from 'boolean'
   or (p_result->'directVerified'='true'::jsonb and p_result->'jumpVerified'='true'::jsonb)) then valid:=false;end if;
  if valid then proof:=p_result;end if;
 end if;
 -- Last check does not renew the lease: late/revoked scopes must not be
 -- reported as a successful verification even if a raw read already ran.
 if p.expires_at<=clock_timestamp() or not platform_private.mobilerun_native_diagnostic_scope(p.tenant_id,p.destination_id,p.route_epoch,p.reference,p.actor)
  or not platform_private.mobilerun_native_diagnostic_idle(p_lease)
  or not exists(select 1 from platform_private.mobilerun_booking_relay_lanes where tenant_id=p.tenant_id and phase='off'
   and lease_id=p_lease and lease_until>clock_timestamp()) then
  proof:=proof||'{"scopeOk":false,"jumpVerified":false}'::jsonb;
 end if;
 if proof->'sameCredentialAccess'<>'true'::jsonb or proof->'scopeOk'<>'true'::jsonb or proof->'rawStructureOk'<>'true'::jsonb or proof->'targetUnique'<>'true'::jsonb then
  proof:=proof||'{"jumpVerified":false}'::jsonb;
  if proof ? 'directVerified' then proof:=proof||'{"directVerified":false}'::jsonb;end if;
 end if;
 update platform_private.mobilerun_native_diagnostic_permits set finished_at=clock_timestamp(),result=proof where id=p_permit;
 perform public.mobilerun_relay_worker(p.tenant_id,'release',p_lease);
 return proof;
end $$;
revoke all on function public.mobilerun_native_diagnostic_finish(uuid,uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.mobilerun_native_diagnostic_finish(uuid,uuid,jsonb) to service_role;
notify pgrst,'reload schema';

-- Transaction callers must acquire this plan after replay and ownership checks,
-- and persist its exact assignments before returning. It is not an RPC and
-- must not be used by the read-only preview.
create function platform_private.booking_roster_lock_plan(
 p_tenant_id uuid,p_start timestamp,p_participants jsonb,p_excluded_booking uuid,
 p_snapshot_durations boolean default false,p_store_minutes integer default null
) returns uuid[]
language plpgsql volatile security invoker set search_path='' as $fn$
declare s text; staff_id uuid; slot_buffer integer; plan uuid[]; staff_ids uuid[];
begin
 select t.runtime_schema into s from platform_private.tenants t
 where t.id=p_tenant_id and t.status='active' and t.features->>'booking'='true'
   and (t.expires_at is null or t.expires_at>statement_timestamp());
 if s is null or s is distinct from ('business_'||replace(p_tenant_id::text,'-',''))
 then raise exception 'BOOKING_TECHNICIAN_UNAVAILABLE'; end if;

 -- Freeze shared settings first. Take the portal's advisory locks in one
 -- deterministic order before the volatile transaction reads occupancy.
 execute format('select coalesce((to_jsonb(cfg)->>''slot_buffer_minutes'')::integer,0)
   from %I.booking_settings cfg where id=1 for share',s) into slot_buffer;
 if slot_buffer is null then raise exception 'BOOKING_TECHNICIAN_UNAVAILABLE';end if;
 -- Fence the candidate range (bounded by the existing 1439-minute
 -- booking constraint) and buffer before taking individual staff locks.
 perform platform_private.booking_roster_lock_local_dates(p_tenant_id,p_start,p_start+interval '1439 minutes',slot_buffer);
 -- Schedule and lifecycle writers take a technician row lock before
 -- the availability lock. Lock the same rows in that order; taking the
 -- advisory lock first would deadlock on a concurrent roster change.
 execute format('select array(select k.id from %I.booking_technicians k
   where k.is_active order by k.id for share)',s) into staff_ids;
 foreach staff_id in array staff_ids loop
   perform pg_advisory_xact_lock(hashtextextended('technician:availability:'||p_tenant_id::text||':'||staff_id::text,0));
 end loop;

 -- Do not plan onto a newly inserted or activated technician whose lock
 -- was not taken by this transaction.
 plan:=platform_private.booking_roster_candidate_plan(p_tenant_id,p_start,p_participants,p_excluded_booking,slot_buffer,staff_ids,p_snapshot_durations,p_store_minutes);
 if plan is null then raise exception 'BOOKING_TECHNICIAN_UNAVAILABLE';end if;
 return plan;
end
$fn$;
revoke all on function platform_private.booking_roster_lock_plan(uuid,timestamp,jsonb,uuid,boolean,integer)
 from public,anon,authenticated,service_role;

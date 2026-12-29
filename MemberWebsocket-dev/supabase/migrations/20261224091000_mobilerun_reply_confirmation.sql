-- TEST only. Reuse the canonical pending -> confirmed transaction and its
-- existing member notice trigger. System confirmation has its own provenance;
-- it never impersonates a human administrator or dispatches an extra notice.
-- This migration does NOT enable the private native-quote capability.
DO $patch$
DECLARE d text;
 old_audit constant text := $old$     VALUES($1,'admin','BOOKING_CONFIRMED','booking',$2,'success',
       jsonb_build_object('previousStatus','pending','source','management-confirmation'))
 $sql$,p_schema) USING p_actor,p_booking::text;$old$;
 new_audit constant text := $new$     VALUES($1,$3,'BOOKING_CONFIRMED','booking',$2,'success',
       jsonb_build_object('previousStatus','pending','source',$4))
 $sql$,p_schema) USING p_actor,p_booking::text,
    CASE WHEN p_actor='system:line-quoted-reply' THEN 'system' ELSE 'admin' END,
    CASE WHEN p_actor='system:line-quoted-reply' THEN 'line-quoted-reply' ELSE 'management-confirmation' END;$new$;
BEGIN
 SELECT pg_get_functiondef('platform_private.confirm_authorized_merchant_booking(text,text,uuid,timestamptz,text,timestamptz)'::regprocedure) INTO STRICT d;
 IF length(d)-length(replace(d,old_audit,''))<>length(old_audit) THEN
   RAISE EXCEPTION 'RELAY_REPLY_CONFIRMATION_CONTRACT_CHANGED';
 END IF;
 EXECUTE replace(d,old_audit,new_audit);
END $patch$;

-- Only the leased, server-controlled worker can complete a bound scan. The
-- independently verified capability must be enabled, even after submission.
-- Success and review arrays are disjoint; status and settings are reread.
-- No original message, reply body, member contact, or AI instructions reach
-- this transaction. Candidate evidence can never substitute for authorization.
create function public.mobilerun_reply_finish_verified(
 p_tenant uuid,p_lease uuid,p_scan uuid,p_task text,p_success_refs uuid[],p_review_refs uuid[]
) returns boolean language plpgsql security definer set search_path='' as $fn$
declare
 scan platform_private.mobilerun_reply_scans;
 merchant platform_private.tenants;
 scope jsonb; scoped_refs uuid[]; observed_refs uuid[]; remaining uuid[];
 success_rows jsonb; candidate jsonb; booking jsonb; ref uuid; bid uuid;
 expected timestamptz; verified boolean; review jsonb;
begin
 if p_tenant is null or p_lease is null or p_scan is null or coalesce(p_task,'') !~ '^[A-Za-z0-9-]{1,100}$'
  or p_success_refs is null or cardinality(p_success_refs) not between 1 and 20
  or p_review_refs is null or cardinality(p_review_refs)>20 then return false;end if;
 observed_refs:=p_success_refs||p_review_refs;
 if cardinality(observed_refs)>20 or array_position(observed_refs,null) is not null
  or cardinality(observed_refs)<>(select count(distinct r) from unnest(observed_refs) r)
  then return false;end if;
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 begin
  select native_quote_verified into verified from platform_private.mobilerun_reply_runtime where singleton for share nowait;
 exception when lock_not_available then return false;
 end;
 if verified is distinct from true then return false;end if;
 perform 1 from platform_private.mobilerun_booking_relay_lanes
  where tenant_id=p_tenant and enabled and phase='owned' and lease_id=p_lease
   and lease_until>clock_timestamp() for update;
 if not found then return false;end if;
 select * into scan from platform_private.mobilerun_reply_scans
  where id=p_scan and tenant_id=p_tenant and status='running' and provider_task_id=p_task for update;
 if not found or not observed_refs<@scan.refs then return false;end if;
 begin
  select * into merchant from platform_private.tenants where id=p_tenant for share nowait;
  if not found then return false;end if;
 exception when lock_not_available then return false;
 end;
 -- Under the common lease lock, scope revalidates enabled/revision/epoch,
 -- current exact room, sent original, live contact grant, booking version,
 -- pending member booking and time. Cancelled/edited entries are not revived.
 scope:=platform_private.mobilerun_reply_scan_scope(p_scan);
 if scope is null then
  return platform_private.mobilerun_reply_record_review(p_tenant,p_lease,p_scan,p_task,'observed','{}'::uuid[]);
 end if;
 -- Route activation takes an audit table lock before the common device
 -- fence. Do not wait on that table while holding the common fence; keep
 -- the receipt active for a later authorized reconciliation.
 begin
  execute format('lock table %I.booking_audit_events in row exclusive mode nowait',merchant.runtime_schema);
 exception when lock_not_available then return false;
 end;
 select array_agg(value::uuid) into scoped_refs from jsonb_array_elements_text(scope->'references');
 select coalesce(array_agg(r order by r),'{}'::uuid[]) into remaining
  from unnest(observed_refs) r where r=any(scoped_refs);
 -- Freeze current mappings before the established review writer advances
 -- each job's checked timestamp (which can change next-page ordering).
 select coalesce(jsonb_agg(to_jsonb(c)),'[]'::jsonb) into success_rows
  from platform_private.mobilerun_reply_candidates(p_tenant,scan.destination_id,20) c
  where c.reference=any(p_success_refs) and c.reference=any(scoped_refs);
 if not platform_private.mobilerun_reply_record_review(p_tenant,p_lease,p_scan,p_task,'observed',remaining)
  then return false;end if;
 -- A validity boundary can pass between readbacks; the established review
 -- writer closes the entire stale scan as cancelled. Do not overwrite it.
 if exists(select 1 from platform_private.mobilerun_reply_scans where id=p_scan and status='cancelled')
  then return true;end if;
 for candidate in select value from jsonb_array_elements(success_rows)
 loop
  ref:=(candidate->>'reference')::uuid;
  bid:=(candidate->>'booking_id')::uuid;
  expected:=(candidate->>'booking_version')::timestamptz;
  -- A normal administrator or member may have won the row race since the
  -- snapshot. Lock and recheck before invoking the existing writer.
  -- An ordinary writer can hold the booking row then acquire the relay
  -- fence through a deferred audit. A contended row stays for review,
  -- never blocks that writer or confirms an uncertain result.
  begin
   EXECUTE format('select to_jsonb(b) from %I.bookings b where id=$1 for update nowait',merchant.runtime_schema)
     INTO booking USING bid;
  exception when lock_not_available then continue;
  end;
  if (merchant.expires_at is not null and merchant.expires_at<=clock_timestamp())
   or booking is null or booking->>'status' is distinct from 'pending'
   or booking->>'contact_source' is distinct from 'member' or booking->>'member_id' is null
   or left(booking->>'request_id',5) is distinct from 'BOOK-' or booking->>'receipt_submission_id' is not null
   or (booking->>'updated_at')::timestamptz is distinct from expected
   or (booking->>'start_at')::timestamp<=timezone('Asia/Taipei',clock_timestamp())
   or (booking->>'cancellation_requested_at' is not null and booking->>'cancellation_reviewed_at' is null)
   or not exists(select 1 from platform_private.mobilerun_booking_relay_jobs j
      where j.tenant_id=p_tenant and j.destination_id=scan.destination_id and j.route_epoch=scan.route_epoch
       and j.booking_id=bid and j.booking_version=expected and j.event_kind='created'
       and j.status='sent' and j.provider_task_id is not null
       and platform_private.mobilerun_current_contact_grant(j.tenant_id,j.destination_id,j.route_epoch,j.booking_id,j.created_at))
  then
   remaining:=array_remove(remaining,ref);
   continue;
  end if;
  if not exists(select 1 from platform_private.mobilerun_booking_relay_lanes
   where tenant_id=p_tenant and lease_id=p_lease and lease_until>clock_timestamp())
   then raise exception 'RELAY_REPLY_LEASE_EXPIRED';end if;
  -- Existing canonical status transition generates the original member
  -- confirmation notice. Preserve any administrator's existing note.
  perform platform_private.confirm_authorized_merchant_booking(merchant.runtime_schema,
   'system:line-quoted-reply',bid,expected,coalesce(booking->>'admin_note',''),null);
  remaining:=array_remove(remaining,ref);
 end loop;
 if not exists(select 1 from platform_private.mobilerun_booking_relay_lanes
  where tenant_id=p_tenant and lease_id=p_lease and lease_until>clock_timestamp())
  then raise exception 'RELAY_REPLY_LEASE_EXPIRED';end if;
 -- Keep only unresolved opaque references in the scan summary. Successful
 -- confirmations already have a durable canonical audit with system source.
 select coalesce(jsonb_agg(jsonb_build_object('reference',r,'decision','review') order by r),'[]'::jsonb)
  into review from unnest(remaining) r;
 update platform_private.mobilerun_reply_scans set status=case when cardinality(remaining)>0 then 'review' else 'done' end,
  results=review,updated_at=clock_timestamp() where id=p_scan;
 return true;
end $fn$;
revoke all on function public.mobilerun_reply_finish_verified(uuid,uuid,uuid,text,uuid[],uuid[]) from public,anon,authenticated;
grant execute on function public.mobilerun_reply_finish_verified(uuid,uuid,uuid,text,uuid[],uuid[]) to service_role;
notify pgrst,'reload schema';

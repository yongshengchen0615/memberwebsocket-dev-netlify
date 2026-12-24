-- TEST only. A terminal observation is not proof of a real LINE quote.
-- Until the independent quote-source adapter is verified, even semantic success
-- is only a candidate for review. No booking update or notification occurs here.
create function platform_private.mobilerun_reply_record_review(
 p_tenant uuid,p_lease uuid,p_scan uuid,p_task text,p_outcome text,p_review_refs uuid[]
) returns boolean language plpgsql set search_path='' as $fn$
declare scan platform_private.mobilerun_reply_scans; current_scope jsonb; scoped_refs uuid[]; review jsonb; stamp timestamptz;
begin
 if p_tenant is null or p_lease is null or p_scan is null or coalesce(p_task,'') !~ '^[A-Za-z0-9-]{1,100}$'
  or p_outcome is null or p_outcome not in ('observed','uncertain')
  or p_review_refs is null or cardinality(p_review_refs)>20
  or array_position(p_review_refs,null) is not null
  or cardinality(p_review_refs)<>(select count(distinct r) from unnest(p_review_refs) r)
  or (p_outcome='uncertain' and cardinality(p_review_refs)>0) then return false;end if;
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 perform 1 from platform_private.mobilerun_booking_relay_lanes
 where tenant_id=p_tenant and phase='owned' and lease_id=p_lease and lease_until>clock_timestamp() for update;
 if not found then return false;end if;
 select * into scan from platform_private.mobilerun_reply_scans
 where id=p_scan and tenant_id=p_tenant and status='running' and provider_task_id=p_task for update;
 if not found or not p_review_refs<@scan.refs then return false;end if;
 current_scope:=platform_private.mobilerun_reply_scan_scope(p_scan);
 if current_scope is null then
  update platform_private.mobilerun_reply_scans set status='cancelled',results=null,updated_at=clock_timestamp()
  where id=p_scan;
  return true;
 end if;
 select array_agg(value::uuid) into scoped_refs from jsonb_array_elements_text(current_scope->'references');
 if scoped_refs is null or not p_review_refs<@scoped_refs then return false;end if;
 -- Only opaque in-scope references are stored; not provider output, text,
 -- screenshot, member information or inferred identity. No "success" persisted.
 select coalesce(jsonb_agg(jsonb_build_object('reference',r,'decision','review') order by r),'[]'::jsonb)
 into review from unnest(p_review_refs) r;
 if not exists(select 1 from platform_private.mobilerun_booking_relay_lanes
 where tenant_id=p_tenant and lease_id=p_lease and lease_until>clock_timestamp()) then return false;end if;
 stamp:=clock_timestamp();
 update platform_private.mobilerun_reply_scans set
  status=case when p_outcome='uncertain' or cardinality(p_review_refs)>0 then 'review' else 'done' end,
  results=review,updated_at=stamp where id=p_scan;
 update platform_private.mobilerun_booking_relay_jobs j set reply_last_checked_at=stamp
 from platform_private.mobilerun_dispatch_events e
 where j.tenant_id=p_tenant and j.destination_id=scan.destination_id and j.route_epoch=scan.route_epoch
  and j.event_kind='created' and j.status='sent'
  and e.tenant_id=j.tenant_id and e.booking_id=j.booking_id and e.event_kind='created'
  and e.reply_reference=any(scoped_refs);
 return true;
end $fn$;
revoke all on function platform_private.mobilerun_reply_record_review(uuid,uuid,uuid,text,text,uuid[])
 from public,anon,authenticated,service_role;

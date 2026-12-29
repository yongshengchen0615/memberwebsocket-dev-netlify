-- Authorized date-scoped presentation for the shared per-person booking editor.
-- Keep existing mutation functions, scope, eligibility and auditing unchanged.
create function public.platform_root_native_booking_edit_list(p_slug text,p_session_hash text,p_date date)
returns jsonb language plpgsql volatile security definer set search_path='' as $fn$
declare ws jsonb; result jsonb;
begin
 if p_date is null or not isfinite(p_date) then raise exception 'INVALID_DATE'; end if;
 ws:=platform_private.root_booking_tech_access(p_slug,p_session_hash);
 execute format($q$
 with eligible as materialized (
   select b.id,b.booking_date,b.start_time,b.end_time,b.updated_at,b.status,b.party_size,
    coalesce(nullif(trim(m.display_name),''),'會員') as display_name
   from %1$I.bookings b join %1$I.members m on m.id=b.member_id
   where b.booking_date=$1 and b.status in ('pending','confirmed')
     and b.receipt_submission_id is null and b.party_size between 1 and 10
     and (b.cancellation_requested_at is null or b.cancellation_reviewed_at is not null)
     and (select count(*) from %1$I.booking_participants p where p.booking_id=b.id)=b.party_size
   order by b.start_time,b.id limit 250
 ), participant_rows as (
   select b.id,b.party_size,p.position,p.gender,coalesce(p.technician_id::text,'') technician_id,
    coalesce(t.name,'現場安排') technician_name,
    coalesce((select jsonb_agg(jsonb_build_object('serviceId',x.service_id,
      'serviceTitle',x.service_title,'quantity',x.quantity) order by x.service_id)
      from %1$I.booking_participant_items x where x.participant_id=p.id
      and x.service_id<>'00000000-0000-4000-8000-000000000010'),'[]'::jsonb) items
   from eligible b join %1$I.booking_participants p on p.booking_id=b.id
   left join %1$I.booking_technicians t on t.id=p.technician_id
 ), groups as (
   select id,party_size,jsonb_agg(jsonb_build_object('position',position,'gender',gender,
     'technicianId',technician_id,'technicianName',technician_name,'items',items) order by position) participants,
     count(*)=1 and bool_and(position=1 and jsonb_array_length(items)>0) can_edit_items
   from participant_rows group by id,party_size
 )
 select jsonb_build_object(
   'bookings',coalesce((select jsonb_agg(jsonb_build_object('bookingId',b.id,
    'bookingDate',b.booking_date,'startTime',left(b.start_time::text,5),'endTime',left(b.end_time::text,5),
    'updatedAt',b.updated_at,'status',b.status,'partySize',b.party_size,'memberDisplayName',b.display_name,
    'editCapabilities',jsonb_build_object('technician',true,'items',g.can_edit_items)) order by b.start_time,b.id)
    from eligible b join groups g using(id)),'[]'::jsonb),
   'groups',coalesce((select jsonb_object_agg(id,jsonb_build_object('partySize',party_size,'participants',participants))
    from groups),'{}'::jsonb),
   'primaryTechnicianId',(select primary_technician_id from %1$I.booking_settings where id=1),
   'settings',coalesce((select jsonb_build_object('requirePrimaryTechnician',require_primary_technician)
    from %1$I.booking_settings where id=1),'{}'::jsonb))
 $q$,ws->>'schema') into result using p_date;
 if (ws->>'sessionExpiresAt')::timestamptz<=clock_timestamp() then raise exception 'WORKBENCH_SESSION_INVALID'; end if;
 return result;
end $fn$;
revoke all on function public.platform_root_native_booking_edit_list(text,text,date) from public,anon,authenticated;
grant execute on function public.platform_root_native_booking_edit_list(text,text,date) to service_role;
notify pgrst,'reload schema';

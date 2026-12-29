-- Both actions keep the established tenant, LINE proof, current pairing and
-- assigned-primary checks. A frontdesk-origin placeholder has no member_id;
-- member bookings subsequently confirmed by a desk keep their member_id.
do $workspace$
declare
 d text;
 old_fragments text[]:=array[
  $old$not in ('booking.list','booking.preview','booking.complete')$old$,
  $old$b.cancellation_requested_at,b.cancellation_reviewed_at,
     coalesce(platform_private.frontdesk_conflict_identity$old$,
  $old$'canComplete',$2='confirmed' and (b.cancellation_requested_at is null or b.cancellation_reviewed_at is not null) and b.end_at<=timezone('Asia/Taipei',statement_timestamp())
      and exists(select 1 from %1$I.booking_settings cfg where cfg.id=1 and cfg.primary_technician_id=$5),$old$,
  $old$select id,status,end_at,updated_at,party_size,cancellation_requested_at,cancellation_reviewed_at from %I.bookings$old$,
  $old$case when p_action='booking.complete' then ' for update' else ' for share' end$old$,
  $old$ perform platform_private.assert_technician_booking_settlement_features(s,bid,t.features);$old$
 ];
 new_fragments text[]:=array[
  $new$not in ('booking.list','booking.preview','booking.complete','booking.no_show')$new$,
  $new$b.cancellation_requested_at,b.cancellation_reviewed_at,b.member_id,b.receipt_submission_id,b.request_id,
     coalesce(platform_private.frontdesk_conflict_identity$new$,
  $new$'canComplete',b.member_id is not null and $2='confirmed'
      and (b.cancellation_requested_at is null or b.cancellation_reviewed_at is not null)
      and b.end_at<=timezone('Asia/Taipei',statement_timestamp())
      and exists(select 1 from %1$I.booking_settings cfg where cfg.id=1 and cfg.primary_technician_id=$5),
    'canNoShow',b.member_id is not null and b.receipt_submission_id is null and b.request_id not like 'receipt-register:%%'
      and $2='confirmed' and (b.cancellation_requested_at is null or b.cancellation_reviewed_at is not null)
      and b.end_at+make_interval(mins=>coalesce((select case when c.enabled then c.grace_minutes else 0 end
       from %1$I.booking_no_show_policy c where c.id),0))<timezone('Asia/Taipei',statement_timestamp())
      and exists(select 1 from %1$I.booking_settings cfg where cfg.id=1 and cfg.primary_technician_id=$5),$new$,
  $new$select id,status,end_at,updated_at,party_size,cancellation_requested_at,cancellation_reviewed_at,member_id,receipt_submission_id,request_id from %I.bookings$new$,
  $new$case when p_action in ('booking.complete','booking.no_show') then ' for update' else ' for share' end$new$,
  $new$ if b.member_id is null then raise exception 'TECHNICIAN_BOOKING_NOT_AVAILABLE';end if;
 if p_action='booking.no_show' then
  if b.receipt_submission_id is not null or b.request_id like 'receipt-register:%' then
   raise exception 'BOOKING_NO_SHOW_NOT_ALLOWED';
  end if;
  -- The same AFTER UPDATE trigger used by administration validates the
  -- configured grace period and counts/restricts at most once. No settlement
  -- or notice dispatch is triggered by this technician action.
  execute format('update %I.bookings set status=''no_show'',no_show_at=clock_timestamp(),no_show_by=$2 where id=$1',s)
   using bid,p_actor;
  insert into platform_private.audit_events(actor,tenant_id,action,detail)
  values(p_actor,t.id,'TECHNICIAN_BOOKING_NO_SHOW',
   jsonb_build_object('bookingId',bid,'technicianId',app.technician_id,'previousStatus','confirmed','nextStatus','no_show'));
  return jsonb_build_object('bookingId',bid,'noShow',true);
 end if;
 perform platform_private.assert_technician_booking_settlement_features(s,bid,t.features);$new$
 ];
 i integer;
begin
 select pg_get_functiondef('public.platform_technician_booking_workspace(uuid,text,text,timestamptz,text,jsonb)'::regprocedure) into strict d;
 for i in 1..cardinality(old_fragments) loop
  if length(d)-length(replace(d,old_fragments[i],''))<>length(old_fragments[i])
  then raise exception 'TECHNICIAN_BOOKING_OUTCOME_CONTRACT_CHANGED: %',i;end if;
  d:=replace(d,old_fragments[i],new_fragments[i]);
 end loop;
 execute d;
end $workspace$;
notify pgrst,'reload schema';

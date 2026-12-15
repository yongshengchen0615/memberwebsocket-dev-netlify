-- Historical pairing remains visible only within the existing actor/tenant
-- policy. Without confirmed visibility keep the original rejection, not the
-- paired appointment. Exclude restricted historical modifications before cap.
do $frontdesk_booking_view_history$
declare
 local_rpc regprocedure:='public.platform_frontdesk_request(uuid,text,text,timestamptz,text,jsonb)'::regprocedure;
 source_rpc regprocedure:='platform_private.execute_source_frontdesk_booking(uuid,uuid,text,text,timestamptz,text,jsonb)'::regprocedure;
 f regprocedure; d text; projection text;
 old_sql constant text[]:=array[
  'where paired.actor_role=e.actor_role',
  'and ($3::uuid is null or target_id=$3::text)',
  '$history$,t.runtime_schema) into v using t.runtime_schema,p_actor,bid;'
 ];
 fragment text[]; i integer;
begin
 foreach f in array array[local_rpc, source_rpc] loop
  projection:=case when f=local_rpc then
    'jsonb_build_object(''allowConfirmedBookings'',s.allow_confirmed_bookings,''allowModificationReview'',s.allow_modification_review)'
    else 'platform_private.frontdesk_reviewer_booking_views(p_source,p_actor,p_channel_id)' end;
  fragment:=array[
   $a$where ($4::jsonb->>'allowConfirmedBookings')::boolean is true
         and paired.actor_role=e.actor_role$a$,
   $a$and ($3::uuid is null or target_id=$3::text)
       and (metadata->>'reviewKind' is distinct from 'modification'
            or ($4::jsonb->>'allowModificationReview')::boolean is true)$a$,
   '$history$,t.runtime_schema) into v using t.runtime_schema,p_actor,bid,'||projection||';'
  ];
  select pg_get_functiondef(f) into strict d;
  for i in 1..cardinality(old_sql) loop
   if length(d)-length(replace(d,old_sql[i],''))<>length(old_sql[i]) then
    raise exception 'FRONTDESK_HISTORY_VIEW_SCOPE_DRIFT: % (%)',f,i;
   end if;
   d:=replace(d,old_sql[i],fragment[i]);
  end loop;
  execute d;
 end loop;
end $frontdesk_booking_view_history$;
notify pgrst,'reload schema';

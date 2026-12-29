-- Check pending-change scope at the mutation's existing booking lock and
-- before returning any idempotent result associated with that review.
do $frontdesk_booking_view_confirm$
declare
 local_rpc regprocedure:='public.platform_frontdesk_request(uuid,text,text,timestamptz,text,jsonb)'::regprocedure;
 source_rpc regprocedure:='platform_private.execute_source_frontdesk_booking(uuid,uuid,text,text,timestamptz,text,jsonb)'::regprocedure;
 f regprocedure; d text; allowed text; a text; b text; i integer;
 snapshot constant text:=$a$v_review_kind:=platform_private.frontdesk_review_kind(t.runtime_schema,bid,'pending');$a$;
 replay constant text:=$a$return r.result||'{"alreadyApplied":true}';$a$;
begin
 foreach f in array array[local_rpc,source_rpc] loop
  allowed:=case when f=local_rpc then 's.allow_modification_review'
    else '(platform_private.frontdesk_reviewer_booking_views(p_source,p_actor,p_channel_id)->>''allowModificationReview'')::boolean' end;
  select pg_get_functiondef(f) into strict d;
  for i in 1..2 loop
   if i=1 then
    a:=snapshot;
    b:=a||E'\n  if v_review_kind=''modification'' and not ('||allowed||E')\n   then raise exception ''FRONTDESK_BOOKING_VIEW_FORBIDDEN'';end if;';
   else
    a:=replay;
    b:='if r.result#>>''{booking,reviewKind}''=''modification'' and not ('||allowed||
      E')\n   then raise exception ''FRONTDESK_BOOKING_VIEW_FORBIDDEN'';end if;\n  '||a;
   end if;
   if length(d)-length(replace(d,a,''))<>length(a) then
    raise exception 'FRONTDESK_BOOKING_VIEW_CONFIRM_DRIFT: % (%)',f,i;
   end if;
   d:=replace(d,a,b);
  end loop;
  execute d;
 end loop;
end $frontdesk_booking_view_confirm$;
notify pgrst,'reload schema';

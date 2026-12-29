-- Keep the authorized row cap. Only for overflow, expose whether a pending
-- confirmation exists in the same tenant and (if present) booking scope.
do $frontdesk_alert_overflow$
declare
 f regprocedure := 'public.platform_frontdesk_alert_snapshot(text,uuid,text,text,text,timestamptz,uuid)'::regprocedure;
 d text;
 old constant text := $s$jsonb_build_object('complete',false,'rows','[]'::jsonb)$s$;
 fresh constant text := $s$jsonb_build_object('complete',false,'rows','[]'::jsonb,
    'hasPendingConfirmation',exists(
      select 1 from %1$I.bookings b
      where b.status='pending'
        and (b.cancellation_requested_at is null or b.cancellation_reviewed_at is not null)
        and ($1::uuid is null or b.id=$1)
        and (case when $3::boolean then platform_private.frontdesk_review_kind($2,b.id,'pending')='new' else true end)
    ))$s$;
begin
 select pg_get_functiondef(f) into strict d;
 if length(d)-length(replace(d,old,''))<>length(old) then
  raise exception 'FRONTDESK_ALERT_OVERFLOW_SCOPE_DRIFT';
 end if;
 execute replace(d,old,fresh);
end $frontdesk_alert_overflow$;
notify pgrst,'reload schema';

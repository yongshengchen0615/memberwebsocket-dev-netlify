-- TEST only. The claim is serialized under the existing shared device lock.
-- Match exact room names only to *suppress* another discovery preview, never
-- to grant access or share a result. Even a lost receipt consumes the attempt.
-- A pre-submit deferral has no task and remains queued, so it costs nothing.
do $patch$
declare
 d text;
 old_return constant text := $old$return scope||jsonb_build_object('id',scan.id,'dispatchLease',p_lease,'priorityRoom',normal_work);$old$;
 new_return constant text := $new$return scope||jsonb_build_object('id',scan.id,'dispatchLease',p_lease,'priorityRoom',normal_work,
   'allowCapture',scan.phone_cycle is not null and exists(
     select 1 from platform_private.mobilerun_reply_runtime runtime
     where runtime.singleton and runtime.phone_cycle=scan.phone_cycle
   ) and not exists(
     select 1 from platform_private.mobilerun_reply_scans prior
     join platform_private.mobilerun_destination_bindings dest on dest.id=prior.destination_id
     where prior.phone_cycle=scan.phone_cycle and prior.id<>scan.id and prior.status<>'queued'
       and dest.chat_name=(scope->>'chat')
   ));$new$;
begin
 select pg_get_functiondef('platform_private.mobilerun_reply_claim(uuid,uuid)'::regprocedure) into strict d;
 if length(d)-length(replace(d,old_return,''))<>length(old_return) then
  raise exception 'RELAY_REPLY_CAPTURE_CLAIM_DRIFT';
 end if;
 execute replace(d,old_return,new_return);
end $patch$;

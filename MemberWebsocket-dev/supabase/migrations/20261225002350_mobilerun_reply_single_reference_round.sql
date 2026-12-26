-- TEST: every eligible booking has its own bounded native verification.
-- Multiple positive observations in one provider task cannot share the
-- independent UI proof. Keep one pending scan per room, reuse the warm cycle,
-- and let the existing planner continue with the next untouched reference.
-- Keep the existing 20-reference batch budget as a per-room per-cycle cap;
-- later references remain eligible for the next scheduled round.
-- No changes to original scan history, provider outcome, confirmation,
-- current access checks, quota, ordinary transfers, cancellation or notices.
do $patch$
declare d text;
 old_due constant text := 'mobilerun_reply_candidates(cfg.tenant_id,d.destination_id,20) c';
 new_due constant text := 'mobilerun_reply_candidates(cfg.tenant_id,d.destination_id,1) c';
 old_warm constant text := 'select array_agg(c.reference) into ids from platform_private.mobilerun_reply_candidates_scoped(cfg.tenant_id,d.destination_id,20,cyc,null) c;';
 new_warm constant text := $new$
   if (select count(distinct refs.reference) from platform_private.mobilerun_reply_scans prior
       cross join lateral unnest(prior.refs) as refs(reference)
       where prior.phone_cycle=cyc and prior.tenant_id=cfg.tenant_id and prior.destination_id=d.destination_id
         and prior.route_epoch=d.route_epoch)>=20 then continue;end if;
   select array_agg(c.reference) into ids from platform_private.mobilerun_reply_candidates_scoped(cfg.tenant_id,d.destination_id,1,cyc,null) c;$new$;
begin
 select pg_get_functiondef('platform_private.mobilerun_reply_plan_due()'::regprocedure) into strict d;
 if length(d)-length(replace(d,old_due,''))<>length(old_due) then raise exception 'RELAY_REPLY_DUE_SINGLE_REFERENCE_DRIFT';end if;
 execute replace(d,old_due,new_due);
 select pg_get_functiondef('platform_private.mobilerun_reply_plan_warm()'::regprocedure) into strict d;
 if length(d)-length(replace(d,old_warm,''))<>length(old_warm) then raise exception 'RELAY_REPLY_WARM_SINGLE_REFERENCE_DRIFT';end if;
 execute replace(d,old_warm,new_warm);
end $patch$;

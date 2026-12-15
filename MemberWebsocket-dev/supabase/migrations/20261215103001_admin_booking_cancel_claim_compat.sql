-- An older worker can still run after a SQL-first deploy or after rollback.
-- Do not let a legacy claim consume attempts, skip, or dead-letter new jobs.
create function platform_private.install_admin_cancel_claim_compat(tid uuid)
returns void language plpgsql security definer set search_path='' as $fn$
declare
 s text; d text; signature text;
 due_guard constant text:=$g$where status in ('pending','sending')$g$;
 -- Anchor the claim predicate at the beginning of its SQL line. The
 -- frontdesk revocation UPDATE also has this predicate inline; leave it intact.
 aliases_guard constant text:=E'\n    '||$g$and q.status in ('pending','sending')$g$;
 lifecycle_anchor constant text:=$g$and not (q.channel = 'technician' and q.event_key ~ '^technician-v2:cancelled:[0-9]{1,18}:[a-f0-9]{32}$')$g$;
begin
 select t.runtime_schema into s from platform_private.tenants t where t.id=tid;
 if s is null or s is distinct from ('business_'||replace(tid::text,'-','')) then
  raise exception 'ADMIN_CANCEL_CLAIM_TENANT_DRIFT';
 end if;
 if to_regprocedure(format('%I.claim_booking_notifications_v3(integer)',s)) is not null then return;end if;
 select pg_get_functiondef(format('%I.claim_booking_notifications_core(integer,boolean)',s)::regprocedure) into strict d;
 signature:=format('FUNCTION %I.claim_booking_notifications_core(p_limit integer, p_admin_edits boolean)',s);
 if (length(d)-length(replace(d,signature,'')))<>length(signature)
    or (length(d)-length(replace(d,due_guard,'')))<>2*length(due_guard)
    or (length(d)-length(replace(d,aliases_guard,'')))<>1*length(aliases_guard)
    or (length(d)-length(replace(d,lifecycle_anchor,'')))<>length(lifecycle_anchor)
 then raise exception 'ADMIN_CANCEL_CLAIM_CONTRACT_DRIFT';end if;
 d:=replace(d,signature,format('FUNCTION %I.claim_booking_notifications_core_v3(p_limit integer,p_admin_edits boolean,p_admin_cancellations boolean)',s));
 d:=replace(d,due_guard,due_guard||$g$
  and (p_admin_cancellations or not (channel='technician' and event_key ~ '^admin-cancel:technician:[0-9]{1,18}:[a-f0-9]{32}$'))$g$);
 d:=replace(d,aliases_guard,aliases_guard||$g$
  and (p_admin_cancellations or not (q.channel='technician' and q.event_key ~ '^admin-cancel:technician:[0-9]{1,18}:[a-f0-9]{32}$'))$g$);
 d:=replace(d,lifecycle_anchor,lifecycle_anchor||$g$
  and not (q.channel='technician' and q.event_key ~ '^admin-cancel:technician:[0-9]{1,18}:[a-f0-9]{32}$')$g$);
 execute d;
 execute format('revoke all on function %I.claim_booking_notifications_core_v3(integer,boolean,boolean)
  from public,anon,authenticated,service_role',s);
 execute format($old$
  create or replace function %1$I.claim_booking_notifications_core(p_limit integer,p_admin_edits boolean)
   returns setof %1$I.notice_outbox language sql security definer set search_path='' as $body$
    select * from %1$I.claim_booking_notifications_core_v3(p_limit,p_admin_edits,false)
   $body$
 $old$,s);
 execute format($new$
  create function %1$I.claim_booking_notifications_v3(p_limit integer default 20)
   returns setof %1$I.notice_outbox language sql security definer set search_path='' as $body$
    select * from %1$I.claim_booking_notifications_core_v3(p_limit,true,true)
   $body$
 $new$,s);
 execute format('revoke all on function %I.claim_booking_notifications_v3(integer) from public,anon,authenticated',s);
 execute format('grant execute on function %I.claim_booking_notifications_v3(integer) to service_role',s);
end $fn$;
revoke all on function platform_private.install_admin_cancel_claim_compat(uuid) from public,anon,authenticated,service_role;

do $install$
declare tid uuid;
begin
 for tid in select id from platform_private.tenants where runtime_schema is not null loop
  perform platform_private.install_admin_cancel_claim_compat(tid);
 end loop;
end $install$;

alter function public.platform_provision_business(uuid) rename to platform_provision_before_admin_tech_cancel;
revoke all on function public.platform_provision_before_admin_tech_cancel(uuid) from public,anon,authenticated,service_role;
create function public.platform_provision_business(p_tenant_id uuid)
returns void language plpgsql security definer set search_path='' as $fn$
begin
 perform public.platform_provision_before_admin_tech_cancel(p_tenant_id);
 perform platform_private.install_admin_cancel_claim_compat(p_tenant_id);
end $fn$;
revoke all on function public.platform_provision_business(uuid) from public,anon,authenticated;
grant execute on function public.platform_provision_business(uuid) to service_role;
notify pgrst,'reload schema';

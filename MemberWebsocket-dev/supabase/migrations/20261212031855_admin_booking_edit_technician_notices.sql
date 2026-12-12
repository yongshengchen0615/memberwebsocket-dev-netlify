-- Snapshot management edits in the original tenant transaction. This does not
-- change member/frontdesk fanout or the management confirmation path.
create function platform_private.admin_technician_edit_snapshot(s text,bid uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $fn$
declare rows jsonb;
begin
 if coalesce(s,'') !~ '^business_[0-9a-f]{32}$' or not exists(
   select 1 from platform_private.tenants t where t.runtime_schema=s and t.status='active'
    and t.features->>'booking'='true' and t.features->>'technician' is distinct from 'false'
    and (t.expires_at is null or t.expires_at>clock_timestamp())
 ) then return null;end if;
 execute format($read$
  with booking as materialized (
   select b.id,b.start_at,b.end_at,b.technician_id,b.party_size
    from %1$I.bookings b where b.id=$1 and b.status='confirmed'
     and b.start_at>timezone('Asia/Taipei',clock_timestamp())
     and not exists(select 1 from %1$I.members m where m.is_test_account and m.id in(b.member_id,b.service_recipient_member_id))
  ), people as (
   select p.id,p.position,p.technician_id,coalesce(r.start_at,b.start_at) start_at,
    coalesce(r.end_at,b.end_at) end_at,b.id booking_id from booking b
    join %1$I.booking_participants p on p.booking_id=b.id
    left join %1$I.booking_participant_reservations r on r.participant_id=p.id
     and r.is_active and r.technician_id=p.technician_id
   union all
   select b.id,1,b.technician_id,b.start_at,b.end_at,b.id from booking b
    where b.party_size=1 and not exists(select 1 from %1$I.booking_participants p where p.booking_id=b.id)
  )
  select jsonb_agg(jsonb_build_object(
   'participantId',p.id,'position',p.position,'assigned',p.technician_id,
   'startAt',to_char(p.start_at,'YYYY-MM-DD HH24:MI'),'endAt',to_char(p.end_at,'YYYY-MM-DD HH24:MI'),
   'items',coalesce(i.items,'[]'::jsonb)) order by p.position)
  from people p left join lateral (
   select jsonb_agg(jsonb_build_object('serviceId',x.service_id,'title',left(x.service_title,100),
    'quantity',x.quantity,'unitDurationMinutes',x.unit_duration_minutes) order by x.service_id) items
   from (
    select service_id,service_title,quantity,unit_duration_minutes
    from %1$I.booking_participant_items i where i.participant_id=p.id and p.id<>p.booking_id
    union all
    select service_id,service_title,quantity,unit_duration_minutes
    from %1$I.booking_items i where i.booking_id=p.booking_id and p.id=p.booking_id
   ) x where x.service_id<>'00000000-0000-4000-8000-000000000010'
  ) i on true
 $read$,s) into rows using bid;
 return rows;
end $fn$;

create function platform_private.admin_technician_edit_cards(tid uuid,bid uuid,aid bigint)
returns table(recipient text,event_key text,messaging_channel_id text,revision integer,card jsonb)
language plpgsql stable security definer set search_path='' as $fn$
declare s text;
begin
 select t.runtime_schema into s from platform_private.tenants t
  join platform_private.admin_qualifications q on q.applicant_line_user_id=t.owner_line_user_id and q.status='approved'
  where t.id=tid and t.status='active' and t.features->>'booking'='true'
   and t.features->>'technician' is distinct from 'false'
   and (t.expires_at is null or t.expires_at>clock_timestamp());
 if s is distinct from ('business_'||replace(tid::text,'-','')) then return;end if;
 return query execute format($read$
  with event as materialized (
   select e.metadata,b.start_at,b.end_at,b.id,
    platform_private.admin_technician_edit_snapshot(%1$L,b.id) current_rows
   from %1$I.booking_audit_events e join %1$I.bookings b on b.id::text=e.target_id
   where e.id=$3 and b.id=$2 and e.target_type='booking' and e.actor_role='admin'
    and e.action='ADMIN_TECHNICIAN_BOOKING_EDITED' and e.result='success'
  ), affected as (
   select a.technician_id,
     jsonb_agg(jsonb_build_object('position',a.participant_position,'change',a.change_kind,
     'items',coalesce((select jsonb_agg(x->>'title'||case when (x->>'quantity')::int>1 then ' ×'||(x->>'quantity') else '' end)
        from jsonb_array_elements(a.items) x),'[]'::jsonb)) order by a.participant_position,a.change_kind) changes
   from event e cross join lateral platform_private.frontdesk_edit_affected(e.metadata->'before',e.metadata->'after') a
   -- An unrelated participant or internal edit never invalidates this job.
   -- A later edit for this position must not resurrect an old snapshot (A→B→A).
   where exists(select 1 from jsonb_array_elements(e.current_rows) now_row
    join lateral jsonb_array_elements(e.metadata->'after') after_row on after_row=now_row
    where (after_row->>'position')::int=a.participant_position)
   and not exists(select 1 from %1$I.booking_audit_events newer
    cross join lateral platform_private.frontdesk_edit_affected(newer.metadata->'before',newer.metadata->'after') changed
    where newer.target_id=e.id::text and newer.target_type='booking' and newer.id>$3 and newer.result='success'
     and newer.action in ('ADMIN_TECHNICIAN_BOOKING_EDITED','FRONTDESK_BOOKING_EDITED')
     and changed.participant_position=a.participant_position)
   group by a.technician_id
  )
  select ap.line_user_id,'admin-edit:technician:'||$3::text||':'||
    md5(concat_ws(':',a.technician_id,ap.id,ap.version,r.config->>'revision',r.messaging_channel_id)),
   r.messaging_channel_id,(r.config->>'revision')::int,
   jsonb_build_object('kind','admin-edited','startAt',to_char(e.start_at,'YYYY-MM-DD HH24:MI'),
    'endAt',to_char(e.end_at,'YYYY-MM-DD HH24:MI'),'changes',a.changes,
    'bookingName',left(nullif(platform_private.frontdesk_booking_json(%1$L,e.id)->>'name',''),70),
    'before',coalesce(platform_private.frontdesk_edit_personal_notice(e.metadata->'before',a.technician_id),'[]'::jsonb),
    'after',coalesce(platform_private.frontdesk_edit_personal_notice(e.metadata->'after',a.technician_id),'[]'::jsonb))
  from event e cross join affected a join %1$I.booking_technicians k on k.id=a.technician_id and k.is_active
   join platform_private.technician_applications ap on ap.tenant_id=$1 and ap.technician_id=k.id and ap.status='approved'
   join platform_private.technician_routes r on r.tenant_id=ap.tenant_id and r.config->>'enabled'='true' and r.envelope is not null
  where ap.line_user_id ~ '^U[0-9a-f]{32}$' and ap.login_channel_id=r.config->>'loginChannelId'
   and ap.proof_channel_id=r.messaging_channel_id and to_jsonb(ap.proof_revision)=r.config->'identityRevision'
 $read$,s) using tid,bid,aid;
end $fn$;

-- These two service-role hooks are called only by the tenant RPC that already
-- validated the writer and locked the edited booking revision. Neither browser
-- role obtains a new write path; the route still validates active admin grants.
create function platform_private.admin_technician_edit_capture(row_type regtype,bid uuid)
returns jsonb language sql stable security definer set search_path='' as $fn$
 select platform_private.admin_technician_edit_snapshot(n.nspname,bid)
 from pg_catalog.pg_type ty join pg_catalog.pg_namespace n on n.oid=ty.typnamespace
 where ty.oid=row_type and ty.typname='bookings'
$fn$;

create function platform_private.admin_technician_edit_enqueue(row_type regtype,bid uuid,actor text,before_rows jsonb)
returns void language plpgsql security definer set search_path='' as $fn$
declare s text;tid uuid;after_rows jsonb;aid bigint;authorized boolean;
begin
 if before_rows is null or actor is null or actor !~ '^U[0-9a-f]{32}$' then return;end if;
 select t.runtime_schema,t.id into s,tid from pg_catalog.pg_type ty
  join pg_catalog.pg_namespace n on n.oid=ty.typnamespace
  join platform_private.tenants t on t.runtime_schema=n.nspname
  where ty.oid=row_type and ty.typname='bookings';
 if s is distinct from ('business_'||replace(tid::text,'-','')) or tid is null then return;end if;
 execute format('select exists(select 1 from %I.admins where line_user_id=$1 and status=''active'' and role=''admin'')',s)
 into authorized using actor;
 if not authorized then return;end if;
 after_rows:=platform_private.admin_technician_edit_snapshot(s,bid);
 if after_rows is null or not exists(
   select 1 from platform_private.frontdesk_edit_affected(before_rows,after_rows)
 ) then return;end if;
 execute format('insert into %I.booking_audit_events
  (actor_line_user_id,actor_role,action,target_type,target_id,result,metadata)
  values($1,''admin'',''ADMIN_TECHNICIAN_BOOKING_EDITED'',''booking'',$2::text,''success'',
   jsonb_build_object(''before'',$3,''after'',$4)) returning id',s)
 into aid using actor,bid,before_rows,after_rows;
 execute format('insert into %I.notice_outbox(booking_id,event_key,channel,recipient,message_text)
  select $2,p.event_key,''technician'',p.recipient,''管理端修改預約''
   from platform_private.admin_technician_edit_cards($1,$2,$3) p
  on conflict(event_key,channel,recipient) do nothing',s) using tid,bid,aid;
end $fn$;
revoke all on function platform_private.admin_technician_edit_snapshot(text,uuid),
 platform_private.admin_technician_edit_cards(uuid,uuid,bigint),
 platform_private.admin_technician_edit_capture(regtype,uuid),
 platform_private.admin_technician_edit_enqueue(regtype,uuid,text,jsonb) from public,anon,authenticated,service_role;
grant execute on function platform_private.admin_technician_edit_capture(regtype,uuid),
 platform_private.admin_technician_edit_enqueue(regtype,uuid,text,jsonb) to service_role;

-- Preserve the established SQL bodies, original prices/validation/actor logic,
-- RPC signatures, pgrst headers and privileges; mount precisely around the
-- accepted version for existing and newly provisioned schemas.
create function platform_private.patch_admin_technician_edit_sql(src text,n text)
returns text language plpgsql immutable set search_path='' as $fn$
declare b text:=case when n='admin_update_booking_items_request' then 'v_booking' else 'b' end;
 marker text; tail text;
begin
 marker:=substring(src from ('(?i)if\s+'||b||'\.status\s+not\s+in\s*\(''pending''\s*,\s*''confirmed''\)\s+then\s+raise exception ''BOOKING_NOT_EDITABLE'';\s+end if;'));
 tail:=substring(src from ('(?i)\n[ \t]+return '||b||';\s+(?:exception|end)'));
 if marker is null or tail is null or
  (length(src)-length(replace(src,marker,'')))<>length(marker) or
  (length(src)-length(replace(src,tail,'')))<>length(tail) or
  src!~*'\ndeclare\s' then raise exception 'ADMIN_TECHNICIAN_EDIT_CONTRACT_DRIFT: %',n;end if;
 src:=regexp_replace(src,E'\n(declare)\\s',E'\n\\1\n  admin_tech_before jsonb;\n','i');
 src:=replace(src,marker,marker||E'\n  admin_tech_before := platform_private.admin_technician_edit_capture(pg_typeof('||b||'),p_booking_id);');
 return replace(src,tail,E'\n  perform platform_private.admin_technician_edit_enqueue(pg_typeof('||b||'),p_booking_id,p_actor,admin_tech_before);'||tail);
end $fn$;

-- Both workers share the existing claim implementation. The old RPC does
-- not select new-version jobs or run their retry-expiry update. In particular
-- an older binary cannot consume five leases before any LINE delivery call.
create function platform_private.install_admin_tech_claim_compat(s text)
returns void language plpgsql security definer set search_path='' as $fn$
declare src text; signature text; guard constant text:=$g$where status in ('pending','sending')$g$;
begin
 if coalesce(s,'') !~ '^business_[0-9a-f]{32}$' or not exists(
   select 1 from platform_private.tenants t where t.runtime_schema=s
 ) then raise exception 'ADMIN_TECHNICIAN_CLAIM_TENANT_DRIFT';end if;
 if to_regprocedure(format('%I.claim_booking_notifications_core(integer,boolean)',s)) is not null then return;end if;
 select pg_get_functiondef(format('%I.claim_booking_notifications(integer)',s)::regprocedure) into strict src;
 signature:=format('FUNCTION %I.claim_booking_notifications(p_limit integer DEFAULT 20)',s);
 if (length(src)-length(replace(src,signature,'')))<>length(signature)
  or (length(src)-length(replace(src,guard,'')))<>2*length(guard)
 then raise exception 'ADMIN_TECHNICIAN_CLAIM_CONTRACT_DRIFT';end if;
 src:=replace(src,signature,format('FUNCTION %I.claim_booking_notifications_core(p_limit integer,p_admin_edits boolean)',s));
 src:=replace(src,guard,guard||$g$
    and (p_admin_edits or not (channel='technician' and event_key ~ '^admin-edit:technician:[0-9]{1,18}:[a-f0-9]{32}$'))$g$);
 execute src;
 execute format('revoke all on function %I.claim_booking_notifications_core(integer,boolean)
   from public,anon,authenticated,service_role',s);
 execute format($old$
  create or replace function %1$I.claim_booking_notifications(p_limit integer default 20)
   returns setof %1$I.notice_outbox language sql security definer set search_path='' as $b$
    select * from %1$I.claim_booking_notifications_core(p_limit,false)
   $b$
 $old$,s);
 execute format($new$
  create function %1$I.claim_booking_notifications_v2(p_limit integer default 20)
   returns setof %1$I.notice_outbox language sql security definer set search_path='' as $b$
    select * from %1$I.claim_booking_notifications_core(p_limit,true)
   $b$
 $new$,s);
 execute format('revoke all on function %I.claim_booking_notifications_v2(integer) from public,anon,authenticated',s);
 execute format('grant execute on function %I.claim_booking_notifications_v2(integer) to service_role',s);
end $fn$;
revoke all on function platform_private.install_admin_tech_claim_compat(text) from public,anon,authenticated,service_role;

-- Install after the existing hardened provisioner checks its unchanged
-- tenant-only template. Cross-schema calls remain confined to this installer.
create function platform_private.install_admin_technician_edit_hooks(tid uuid)
returns void language plpgsql security definer set search_path='' as $fn$
declare s text; n text; src text; oid regprocedure;
 names constant text[]:=array['admin_update_booking_items_request','admin_update_booking_participant_items_request','admin_update_booking_participant_technicians_request'];
begin
 select runtime_schema into s from platform_private.tenants where id=tid;
 if s is distinct from ('business_'||replace(tid::text,'-','')) or s is null
  then raise exception 'ADMIN_TECHNICIAN_EDIT_TENANT_DRIFT';end if;
 perform platform_private.install_admin_tech_claim_compat(s);
 foreach n in array names loop
  oid:=to_regprocedure(format('%I.%I(uuid,timestamptz,text,jsonb)',s,n));
  if oid is null then raise exception 'ADMIN_TECHNICIAN_EDIT_TENANT_DRIFT: %',n;end if;
  src:=pg_get_functiondef(oid);
  if position('platform_private.admin_technician_edit_enqueue(' in src)=0 then
   execute platform_private.patch_admin_technician_edit_sql(src,n);
  end if;
 end loop;
end $fn$;
revoke all on function platform_private.install_admin_technician_edit_hooks(uuid) from public,anon,authenticated,service_role;
do $install$
declare id uuid;
begin
 for id in select t.id from platform_private.tenants t where t.runtime_schema is not null loop
  perform platform_private.install_admin_technician_edit_hooks(id);
 end loop;
end $install$;

alter function public.platform_provision_business(uuid) rename to platform_provision_before_admin_tech_edit;
revoke all on function public.platform_provision_before_admin_tech_edit(uuid) from public,anon,authenticated,service_role;
create function public.platform_provision_business(p_tenant_id uuid)
returns void language plpgsql security definer set search_path='' as $fn$
begin
 perform public.platform_provision_before_admin_tech_edit(p_tenant_id);
 perform platform_private.install_admin_technician_edit_hooks(p_tenant_id);
end $fn$;
revoke all on function public.platform_provision_business(uuid) from public,anon,authenticated;
grant execute on function public.platform_provision_business(uuid) to service_role;

-- An old worker may still run during the SQL-first deployment or rollback.
-- Leave new jobs in their existing retryable lease, without an invalid card or
-- mistakenly sending it under a frontdesk label. Only the new worker asks the
-- versioned admin-edit reader; the original path still handles all other jobs.
do $delivery$
declare src text;marker constant text:=$gate$ elsif coalesce(job_key,'') ~ '^technician-v2:(confirmed|cancelled):[0-9]{1,18}:[a-f0-9]{32}$' then$gate$;
begin
 src:=pg_get_functiondef('public.platform_technician_booking_delivery(uuid,uuid,integer)'::regprocedure);
 if (length(src)-length(replace(src,marker,'')))<>length(marker)
  then raise exception 'ADMIN_TECHNICIAN_EDIT_DELIVERY_DRIFT';end if;
 execute replace(src,marker,$new$ elsif coalesce(job_key,'') ~ '^admin-edit:technician:[0-9]{1,18}:[a-f0-9]{32}$' then
  return jsonb_build_object('leaseExpired',true);
$new$||marker);
end $delivery$;

create function public.platform_admin_technician_edit_delivery(p_tenant_id uuid,p_id uuid,p_attempt integer)
returns jsonb language plpgsql security definer set search_path='' as $fn$
declare s text; j record; recipient record; credentials jsonb;
begin
 select t.runtime_schema into s from platform_private.tenants t where t.id=p_tenant_id;
 if s is distinct from ('business_'||replace(p_tenant_id::text,'-','')) or s is null then return null;end if;
 execute format('select o.booking_id,o.event_key,o.recipient,o.next_attempt_at
   from %I.notice_outbox o where o.id=$1 and o.channel=''technician'' and o.status=''sending'' and o.attempt_count=$2',s)
 into j using p_id,p_attempt;
 if j.booking_id is null or coalesce(j.event_key,'') !~ '^admin-edit:technician:[0-9]{1,18}:[a-f0-9]{32}$' then return null;end if;
 if j.next_attempt_at is null or j.next_attempt_at<=clock_timestamp() then return jsonb_build_object('leaseExpired',true);end if;
 select x.* into recipient from platform_private.admin_technician_edit_cards(p_tenant_id,j.booking_id,split_part(j.event_key,':',3)::bigint) x
  where x.event_key=j.event_key and x.recipient=j.recipient;
 if not found then return null;end if;
 credentials:=public.platform_technician_credentials(p_tenant_id,recipient.messaging_channel_id,recipient.revision);
 if credentials->'envelope' is null then return null;end if;
 if j.next_attempt_at<=clock_timestamp() then return jsonb_build_object('leaseExpired',true);end if;
 return jsonb_build_object('recipientId',recipient.recipient,'card',recipient.card,
  'envelope',credentials->'envelope','leaseUntil',j.next_attempt_at);
end $fn$;
revoke all on function public.platform_admin_technician_edit_delivery(uuid,uuid,integer) from public,anon,authenticated;
grant execute on function public.platform_admin_technician_edit_delivery(uuid,uuid,integer) to service_role;
revoke all on function platform_private.patch_admin_technician_edit_sql(text,text) from public,anon,authenticated,service_role;
notify pgrst,'reload schema';

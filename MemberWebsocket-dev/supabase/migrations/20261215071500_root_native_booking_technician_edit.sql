-- The snapshot comparison and the recipient/outbox rules are shared. The
-- ordinary hook still checks the tenant administrator; the root RPC instead
-- holds a selected-merchant workbench lock. Neither path grants SQL callers
-- direct access to an already-authorized notification writer.
create function platform_private.enqueue_authorized_admin_technician_edit(
 s text,tid uuid,bid uuid,actor text,before_rows jsonb
) returns void language plpgsql set search_path='' as $fn$
declare after_rows jsonb; aid bigint;
begin
 if before_rows is null or actor is null or actor !~ '^U[0-9a-f]{32}$'
  or tid is null or s is distinct from ('business_'||replace(tid::text,'-','')) then return; end if;
 after_rows:=platform_private.admin_technician_edit_snapshot(s,bid);
 if after_rows is null or not exists(
   select 1 from platform_private.frontdesk_edit_affected(before_rows,after_rows)
 ) then return; end if;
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
revoke all on function platform_private.enqueue_authorized_admin_technician_edit(text,uuid,uuid,text,jsonb)
 from public,anon,authenticated,service_role;

create or replace function platform_private.admin_technician_edit_enqueue(row_type regtype,bid uuid,actor text,before_rows jsonb)
returns void language plpgsql security definer set search_path='' as $fn$
declare s text; tid uuid; authorized boolean;
begin
 if before_rows is null or actor is null or actor !~ '^U[0-9a-f]{32}$' then return; end if;
 select t.runtime_schema,t.id into s,tid from pg_catalog.pg_type ty
  join pg_catalog.pg_namespace n on n.oid=ty.typnamespace
  join platform_private.tenants t on t.runtime_schema=n.nspname
  where ty.oid=row_type and ty.typname='bookings';
 if s is distinct from ('business_'||replace(tid::text,'-','')) or tid is null then return; end if;
 execute format('select exists(select 1 from %I.admins where line_user_id=$1 and status=''active'' and role=''admin'')',s)
 into authorized using actor;
 if not authorized then return; end if;
 perform platform_private.enqueue_authorized_admin_technician_edit(s,tid,bid,actor,before_rows);
end $fn$;

-- Preserve the merchant operator guard. Install a private sibling of the current
-- canonical transaction, reachable only through the scoped root workbench.
create function platform_private.install_root_booking_tech(tid uuid)
returns void language plpgsql security definer set search_path='' as $fn$
declare s text; src text; name text; sibling text; guard text;
 capture constant text:='admin_tech_before := platform_private.admin_technician_edit_capture(pg_typeof(b),p_booking_id);';
 enqueue constant text:='perform platform_private.admin_technician_edit_enqueue(pg_typeof(b),p_booking_id,p_actor,admin_tech_before);';
begin
 select runtime_schema into strict s from platform_private.tenants where id=tid;
 if s is distinct from ('business_'||replace(tid::text,'-','')) then raise exception 'ROOT_TECH_SCHEMA_DRIFT'; end if;
 name:=format('%I.admin_update_booking_participant_technicians_request',s);
 sibling:=format('%I.root_booking_tech_command',s);
 src:=pg_get_functiondef((name||'(uuid,timestamptz,text,jsonb)')::regprocedure);
 guard:=format($guard$  if not exists (
    select 1
    from %I.admins
    where line_user_id = p_actor
      and role = 'admin'
      and status = 'active'
  ) then
    raise exception 'ADMIN_REQUIRED';
  end if;$guard$,s);
 if length(src)-length(replace(src,name||'(',''))<>length(name)+1
   or length(src)-length(replace(src,guard,''))<>length(guard)
   or strpos(src,'validate_stored_booking_eligibility(')=0
   or length(src)-length(replace(src,capture,''))<>length(capture)
   or length(src)-length(replace(src,enqueue,''))<>length(enqueue) then
  raise exception 'ROOT_TECH_COMMAND_DRIFT';
 end if;
 -- The outer root RPC owns notification capture/enqueue; do not run the
 -- ordinary hook a second time when root also has a merchant admin grant.
 execute replace(replace(replace(replace(src,name||'(',sibling||'('),guard,''),capture,''),enqueue,'');
 execute 'revoke all on function '||sibling||'(uuid,timestamptz,text,jsonb) from public,anon,authenticated,service_role';
end $fn$;
revoke all on function platform_private.install_root_booking_tech(uuid) from public,anon,authenticated,service_role;

do $install$ declare tid uuid; begin
 for tid in select id from platform_private.tenants where runtime_schema is not null loop
  perform platform_private.install_root_booking_tech(tid);
 end loop;
end $install$;
alter function public.platform_provision_business(uuid) rename to platform_provision_before_root_booking_tech;
revoke all on function public.platform_provision_before_root_booking_tech(uuid) from public,anon,authenticated,service_role;
create function public.platform_provision_business(p_tenant_id uuid)
returns void language plpgsql security definer set search_path='' as $fn$
begin
 perform public.platform_provision_before_root_booking_tech(p_tenant_id);
 perform platform_private.install_root_booking_tech(p_tenant_id);
end $fn$;
revoke all on function public.platform_provision_business(uuid) from public,anon,authenticated;
grant execute on function public.platform_provision_business(uuid) to service_role;

create function platform_private.root_booking_tech_access(p_slug text,p_session_hash text)
returns jsonb language plpgsql volatile set search_path='' as $fn$
declare ws jsonb; t platform_private.tenants;
begin
 ws:=public.platform_root_merchant_workbench_session(p_slug,'admin',p_session_hash);
 select * into strict t from platform_private.tenants where id=(ws->>'tenantId')::uuid;
 ws:=platform_private.lock_root_native_workbench_session_target(p_slug,'admin',p_session_hash,t.id,t.runtime_schema);
 select * into strict t from platform_private.tenants where id=t.id;
 if t.features->'booking' is distinct from 'true'::jsonb then raise exception 'PLATFORM_FEATURE_DISABLED'; end if;
 return ws||jsonb_build_object('schema',t.runtime_schema);
end $fn$;
revoke all on function platform_private.root_booking_tech_access(text,text) from public,anon,authenticated,service_role;

create function public.platform_root_native_booking_technicians_update(
 p_slug text,p_session_hash text,p_booking uuid,p_expected timestamptz,p_participants jsonb
) returns jsonb language plpgsql volatile security definer set search_path='' as $fn$
declare ws jsonb; s text; eligible boolean; result jsonb; before_rows jsonb;
begin
 if p_booking is null or p_expected is null or not isfinite(p_expected) then raise exception 'BOOKING_CONFLICT'; end if;
 if jsonb_typeof(p_participants) is distinct from 'array' then raise exception 'INVALID_BOOKING_PARTICIPANTS'; end if;
 if jsonb_array_length(p_participants) not between 1 and 10 then raise exception 'INVALID_BOOKING_PARTICIPANTS'; end if;
 ws:=platform_private.root_booking_tech_access(p_slug,p_session_hash);
 s:=ws->>'schema';
 execute format('select member_id is not null and receipt_submission_id is null from %I.bookings where id=$1 for update',s)
 into eligible using p_booking;
 if (ws->>'sessionExpiresAt')::timestamptz<=clock_timestamp() then raise exception 'WORKBENCH_SESSION_INVALID'; end if;
 if eligible is distinct from true then raise exception 'BOOKING_NOT_FOUND'; end if;
 before_rows:=platform_private.admin_technician_edit_snapshot(s,p_booking);
 execute format('select jsonb_build_object(''bookingId'',r.id,''updatedAt'',r.updated_at) from %I.root_booking_tech_command($1,$2,$3,$4) r',s)
 into strict result using p_booking,p_expected,ws->>'actor',p_participants;
 if (ws->>'sessionExpiresAt')::timestamptz<=clock_timestamp() then raise exception 'WORKBENCH_SESSION_INVALID'; end if;
 perform platform_private.enqueue_authorized_admin_technician_edit(s,(ws->>'tenantId')::uuid,p_booking,ws->>'actor',before_rows);
 if (ws->>'sessionExpiresAt')::timestamptz<=clock_timestamp() then raise exception 'WORKBENCH_SESSION_INVALID'; end if;
 return result;
end $fn$;

create function public.platform_root_native_booking_technicians_list(p_slug text,p_session_hash text,p_date date)
returns jsonb language plpgsql volatile security definer set search_path='' as $fn$
declare ws jsonb; result jsonb;
begin
 if p_date is null or not isfinite(p_date) then raise exception 'INVALID_DATE'; end if;
 ws:=platform_private.root_booking_tech_access(p_slug,p_session_hash);
 execute format($q$
  select jsonb_build_object(
   'bookings',coalesce((select jsonb_agg(r.item order by r.start_time,r.id) from (
    select b.id,b.start_time,jsonb_build_object('bookingId',b.id,'updatedAt',b.updated_at,'startTime',left(b.start_time::text,5),
     'status',b.status,'memberDisplayName',coalesce(nullif(trim(m.display_name),''),'會員'),
     'participants',p.items) item
    from %1$I.bookings b join %1$I.members m on m.id=b.member_id
    cross join lateral (select count(*) n,jsonb_agg(jsonb_build_object('position',x.position,'technicianId',coalesce(x.technician_id::text,''))
      order by x.position) items from %1$I.booking_participants x where x.booking_id=b.id) p
    where b.booking_date=$1 and b.status in ('pending','confirmed') and b.receipt_submission_id is null
      and (b.cancellation_requested_at is null or b.cancellation_reviewed_at is not null)
      and p.n=b.party_size and p.n between 1 and 10
    order by b.start_time,b.id limit 250) r),'[]'::jsonb),
   'technicians',coalesce((select jsonb_agg(jsonb_build_object('technicianId',id,'name',name,'isActive',is_active) order by sort_order,id)
     from %1$I.booking_technicians),'[]'::jsonb))
 $q$,ws->>'schema') into result using p_date;
 if (ws->>'sessionExpiresAt')::timestamptz<=clock_timestamp() then raise exception 'WORKBENCH_SESSION_INVALID'; end if;
 return result;
end $fn$;
revoke all on function public.platform_root_native_booking_technicians_update(text,text,uuid,timestamptz,jsonb),
 public.platform_root_native_booking_technicians_list(text,text,date) from public,anon,authenticated;
grant execute on function public.platform_root_native_booking_technicians_update(text,text,uuid,timestamptz,jsonb),
 public.platform_root_native_booking_technicians_list(text,text,date) to service_role;
notify pgrst,'reload schema';

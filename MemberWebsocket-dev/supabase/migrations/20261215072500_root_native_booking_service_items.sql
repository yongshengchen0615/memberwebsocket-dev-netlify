-- Scope this entry to modern one-person bookings. The ordinary operator's
-- canonical transaction, validations, privilege, pricing and notices remain.
create function platform_private.install_root_booking_service_items(tid uuid)
returns void language plpgsql security definer set search_path='' as $fn$
declare s text; src text; name text; sibling text; guard text;
 capture constant text:='admin_tech_before := platform_private.admin_technician_edit_capture(pg_typeof(b),p_booking_id);';
 enqueue constant text:='perform platform_private.admin_technician_edit_enqueue(pg_typeof(b),p_booking_id,p_actor,admin_tech_before);';
begin
 select runtime_schema into strict s from platform_private.tenants where id=tid;
 if s is distinct from ('business_'||replace(tid::text,'-','')) then raise exception 'ROOT_SERVICE_ITEMS_SCHEMA_DRIFT'; end if;
 name:=format('%I.admin_update_booking_participant_items_request',s);
 sibling:=format('%I.root_booking_service_items_command',s);
 src:=pg_get_functiondef((name||'(uuid,timestamptz,text,jsonb)')::regprocedure);
 guard:=format($guard$  if not exists (
    select 1 from %I.admins as a
    where a.line_user_id = p_actor and a.role = 'admin' and a.status = 'active'
  ) then raise exception 'ADMIN_REQUIRED'; end if;$guard$,s);
 if length(src)-length(replace(src,name||'(',''))<>length(name)+1
   or length(src)-length(replace(src,guard,''))<>length(guard)
   or strpos(src,'validate_stored_booking_eligibility(')=0
   or length(src)-length(replace(src,capture,''))<>length(capture)
   or length(src)-length(replace(src,enqueue,''))<>length(enqueue) then
  raise exception 'ROOT_SERVICE_ITEMS_COMMAND_DRIFT';
 end if;
 execute replace(replace(replace(replace(src,name||'(',sibling||'('),guard,''),capture,''),enqueue,'');
 execute 'revoke all on function '||sibling||'(uuid,timestamptz,text,jsonb) from public,anon,authenticated,service_role';
end $fn$;
revoke all on function platform_private.install_root_booking_service_items(uuid) from public,anon,authenticated,service_role;

do $install$ declare tid uuid; begin
 for tid in select id from platform_private.tenants where runtime_schema is not null loop
  perform platform_private.install_root_booking_service_items(tid);
 end loop;
end $install$;
alter function public.platform_provision_business(uuid) rename to platform_provision_before_root_service_items;
revoke all on function public.platform_provision_before_root_service_items(uuid) from public,anon,authenticated,service_role;
create function public.platform_provision_business(p_tenant_id uuid)
returns void language plpgsql security definer set search_path='' as $fn$
begin
 perform public.platform_provision_before_root_service_items(p_tenant_id);
 perform platform_private.install_root_booking_service_items(p_tenant_id);
end $fn$;
revoke all on function public.platform_provision_business(uuid) from public,anon,authenticated;
grant execute on function public.platform_provision_business(uuid) to service_role;

create function public.platform_root_native_booking_service_items_update(
 p_slug text,p_session_hash text,p_booking uuid,p_expected timestamptz,p_participants jsonb
) returns jsonb language plpgsql volatile security definer set search_path='' as $fn$
declare ws jsonb; s text; eligible boolean; result jsonb; before_rows jsonb;
begin
 if p_booking is null or p_expected is null or not isfinite(p_expected) then raise exception 'BOOKING_CONFLICT'; end if;
 if jsonb_typeof(p_participants) is distinct from 'array' then raise exception 'INVALID_BOOKING_PARTICIPANTS'; end if;
 if jsonb_array_length(p_participants)<>1 or p_participants->0->>'position' is distinct from '1'
   then raise exception 'INVALID_BOOKING_PARTICIPANTS'; end if;
 ws:=platform_private.root_booking_tech_access(p_slug,p_session_hash);
 s:=ws->>'schema';
 execute format('select b.member_id is not null and b.receipt_submission_id is null and b.party_size=1
    and exists(select 1 from %1$I.booking_participants p where p.booking_id=b.id and p.position=1)
    from %1$I.bookings b where b.id=$1 for update',s)
 into eligible using p_booking;
 if (ws->>'sessionExpiresAt')::timestamptz<=clock_timestamp() then raise exception 'WORKBENCH_SESSION_INVALID'; end if;
 if eligible is distinct from true then raise exception 'BOOKING_NOT_FOUND'; end if;
 before_rows:=platform_private.admin_technician_edit_snapshot(s,p_booking);
 execute format('select jsonb_build_object(''bookingId'',r.id,''updatedAt'',r.updated_at,''endTime'',left(r.end_time::text,5))
    from %I.root_booking_service_items_command($1,$2,$3,$4) r',s)
 into strict result using p_booking,p_expected,ws->>'actor',p_participants;
 if (ws->>'sessionExpiresAt')::timestamptz<=clock_timestamp() then raise exception 'WORKBENCH_SESSION_INVALID'; end if;
 perform platform_private.enqueue_authorized_admin_technician_edit(s,(ws->>'tenantId')::uuid,p_booking,ws->>'actor',before_rows);
 if (ws->>'sessionExpiresAt')::timestamptz<=clock_timestamp() then raise exception 'WORKBENCH_SESSION_INVALID'; end if;
 return result;
end $fn$;

create function public.platform_root_native_booking_service_items_list(p_slug text,p_session_hash text,p_date date)
returns jsonb language plpgsql volatile security definer set search_path='' as $fn$
declare ws jsonb; result jsonb;
begin
 if p_date is null or not isfinite(p_date) then raise exception 'INVALID_DATE'; end if;
 ws:=platform_private.root_booking_tech_access(p_slug,p_session_hash);
 execute format($q$
 select jsonb_build_object(
 'bookings',coalesce((select jsonb_agg(r.item order by r.start_time,r.id) from (
   select b.id,b.start_time,jsonb_build_object('bookingId',b.id,'updatedAt',b.updated_at,
    'startTime',left(b.start_time::text,5),'endTime',left(b.end_time::text,5),'status',b.status,
    'memberDisplayName',coalesce(nullif(trim(m.display_name),''),'會員'),'items',i.items) item
   from %1$I.bookings b join %1$I.members m on m.id=b.member_id
   join %1$I.booking_participants p on p.booking_id=b.id and p.position=1
   cross join lateral (select jsonb_agg(jsonb_build_object('serviceId',x.service_id,'quantity',x.quantity)
     order by x.service_id) items from %1$I.booking_participant_items x
     where x.participant_id=p.id and x.service_id<>'00000000-0000-4000-8000-000000000010') i
   where b.booking_date=$1 and b.status in ('pending','confirmed') and b.receipt_submission_id is null and b.party_size=1
    and (b.cancellation_requested_at is null or b.cancellation_reviewed_at is not null) and i.items is not null
   order by b.start_time,b.id limit 250) r),'[]'::jsonb),
 'services',coalesce((select jsonb_agg(jsonb_build_object('serviceId',id,'title',title,'isActive',is_active,
   'durationMinutes',duration_minutes,'priceAmount',price_amount) order by title,id)
   from %1$I.booking_services where deleted_at is null and id<>'00000000-0000-4000-8000-000000000010'),'[]'::jsonb))
 $q$,ws->>'schema') into result using p_date;
 if (ws->>'sessionExpiresAt')::timestamptz<=clock_timestamp() then raise exception 'WORKBENCH_SESSION_INVALID'; end if;
 return result;
end $fn$;
revoke all on function public.platform_root_native_booking_service_items_update(text,text,uuid,timestamptz,jsonb),
 public.platform_root_native_booking_service_items_list(text,text,date) from public,anon,authenticated;
grant execute on function public.platform_root_native_booking_service_items_update(text,text,uuid,timestamptz,jsonb),
 public.platform_root_native_booking_service_items_list(text,text,date) to service_role;
notify pgrst,'reload schema';

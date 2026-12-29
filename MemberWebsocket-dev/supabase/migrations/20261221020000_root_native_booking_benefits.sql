-- Generate a private, scoped variant of the final installed canonical writer.
-- Pending hidden selections stay physically unchanged, including stale ones.
create function platform_private.install_root_booking_benefits(s text) returns void
language plpgsql set search_path='' as $install$
declare src text; q text:=format('%I.',s); anchor text;
begin
 if s !~ '^business_[0-9a-f]{32}$' then raise exception 'BUSINESS_FORBIDDEN'; end if;
 select pg_get_functiondef(format('%I.reconcile_booking_ticket_services(uuid)',s)::regprocedure) into strict src;
 anchor:=q||'reconcile_booking_ticket_services(p_booking_id uuid)';
 if length(src)-length(replace(src,anchor,''))<>length(anchor) then raise exception 'ROOT_BENEFIT_SIGNATURE_CONTRACT'; end if;
 src:=replace(src,anchor,q||'root_reconcile_booking_ticket_services(p_booking_id uuid,p_preserved uuid[])');
 anchor:='where s.booking_id=p_booking_id and s.status=''pending''';
 if length(src)-length(replace(src,anchor,''))<>length(anchor) then raise exception 'ROOT_BENEFIT_RECONCILE_CONTRACT'; end if;
 src:=replace(src,anchor,anchor||' and not (s.id=any(p_preserved))');
 anchor:='where s.booking_id=p_booking_id and s.benefit_kind=''calendar'' and s.status=''pending''';
 if length(src)-length(replace(src,anchor,''))<>length(anchor) then raise exception 'ROOT_BENEFIT_RECONCILE_CONTRACT'; end if;
 src:=replace(src,anchor,anchor||' and not (s.id=any(p_preserved))');
 execute src;
 select pg_get_functiondef(format('%I.replace_booking_benefit_selections_request(uuid,uuid,jsonb)',s)::regprocedure) into strict src;
 anchor:=q||'replace_booking_benefit_selections_request(p_booking_id uuid, p_member_id uuid, p_selections jsonb)';
 if length(src)-length(replace(src,anchor,''))<>length(anchor) then raise exception 'ROOT_BENEFIT_SIGNATURE_CONTRACT'; end if;
 src:=replace(src,anchor,q||'root_replace_booking_benefit_selections(p_booking_id uuid,p_member_id uuid,p_selections jsonb,p_preserved uuid[])');
 anchor:=q||'reconcile_booking_ticket_services(p_booking_id);';
 if length(src)-length(replace(src,anchor,''))<>length(anchor) then raise exception 'ROOT_BENEFIT_WRITER_CONTRACT'; end if;
 src:=replace(src,anchor,q||'root_reconcile_booking_ticket_services(p_booking_id,p_preserved);');
 anchor:='where booking_id=p_booking_id and status=''pending'';';
 if length(src)-length(replace(src,anchor,''))<>length(anchor) then raise exception 'ROOT_BENEFIT_WRITER_CONTRACT'; end if;
 src:=replace(src,anchor,'where booking_id=p_booking_id and status=''pending'' and not (id=any(p_preserved));');
 execute src;
 execute format('revoke all on function %1$I.root_replace_booking_benefit_selections(uuid,uuid,jsonb,uuid[]),%1$I.root_reconcile_booking_ticket_services(uuid,uuid[]) from public,anon,authenticated,service_role',s);
end $install$;
revoke all on function platform_private.install_root_booking_benefits(text) from public,anon,authenticated,service_role;

do $upgrade$
declare s text;
begin
 for s in select runtime_schema from platform_private.tenants where runtime_schema is not null order by runtime_schema loop
  perform platform_private.install_root_booking_benefits(s);
 end loop;
end $upgrade$;

alter function public.platform_provision_business(uuid) rename to platform_provision_before_root_booking_benefits;
revoke all on function public.platform_provision_before_root_booking_benefits(uuid) from public,anon,authenticated,service_role;
create function public.platform_provision_business(p_tenant_id uuid)
returns void language plpgsql security definer set search_path='' as $provision$
declare s text;
begin
 perform public.platform_provision_before_root_booking_benefits(p_tenant_id);
 select runtime_schema into strict s from platform_private.tenants where id=p_tenant_id;
 perform platform_private.install_root_booking_benefits(s);
end $provision$;
revoke all on function public.platform_provision_business(uuid) from public,anon,authenticated;
grant execute on function public.platform_provision_business(uuid) to service_role;

create function public.platform_root_native_booking_benefits_update(
 p_slug text,p_session_hash text,p_booking uuid,p_expected timestamptz,p_selections jsonb,p_expected_config_version integer)
returns jsonb language plpgsql volatile security definer set search_path='' as $root$
declare a jsonb; t platform_private.tenants; b record; n bigint; v_updated timestamptz;
 allow_points boolean; allow_events boolean; kept uuid[]; item jsonb;
 previous jsonb; current_selected jsonb;
begin
 if p_booking is null or p_expected is null or not isfinite(p_expected) or
    coalesce(p_expected_config_version,0)<1 or jsonb_typeof(p_selections) is distinct from 'array'
 then raise exception 'PLATFORM_INVALID_INPUT'; end if;
 if jsonb_array_length(p_selections)>20 or exists(
   select from jsonb_array_elements(p_selections) i where jsonb_typeof(i)<>'object'
    or coalesce(i->>'kind','') not in ('points','event') or jsonb_typeof(i->'id') is distinct from 'string'
    or coalesce(length(i->>'id'),0) not between 1 and 160 or i->>'id'<>btrim(i->>'id')
 ) then raise exception 'INVALID_BOOKING_BENEFITS'; end if;
 a:=public.platform_root_merchant_workbench_session(p_slug,'admin',p_session_hash);
 select * into strict t from platform_private.tenants where id=(a->>'tenantId')::uuid;
 if t.runtime_schema is distinct from ('business_'||replace(t.id::text,'-',''))
 then raise exception 'BUSINESS_FORBIDDEN'; end if;
 perform platform_private.booking_price_authority_lock();
 a:=platform_private.lock_root_native_workbench_session_target(p_slug,'admin',p_session_hash,t.id,t.runtime_schema);
 select * into strict t from platform_private.tenants where id=t.id;
 if t.version<>p_expected_config_version then raise exception 'BOOKING_CONFLICT'; end if;
 allow_points:=coalesce(t.features->'points'='true'::jsonb,false);
 allow_events:=coalesce(t.features->'events'='true'::jsonb,false);
 if a->'settingsOnly'='true'::jsonb or t.features->'booking' is distinct from 'true'::jsonb
    or not (allow_points or allow_events)
 then raise exception 'PLATFORM_FEATURE_DISABLED'; end if;
 execute format('select id,member_id,status,updated_at,request_id,receipt_submission_id,cancellation_requested_at,cancellation_reviewed_at
   from %I.bookings where id=$1 for update',t.runtime_schema) into b using p_booking;
 get diagnostics n=row_count;
 if (a->>'sessionExpiresAt')::timestamptz<=clock_timestamp() then raise exception 'WORKBENCH_SESSION_INVALID'; end if;
 if n<>1 then raise exception 'BOOKING_NOT_FOUND'; end if;
 if b.updated_at is distinct from p_expected then raise exception 'BOOKING_CONFLICT'; end if;
 if b.member_id is null or left(b.request_id,6)='PHONE-' or b.receipt_submission_id is not null or b.request_id like 'receipt-register:%%'
   or b.status not in ('pending','confirmed') then raise exception 'BOOKING_NOT_EDITABLE'; end if;
 if b.cancellation_requested_at is not null and b.cancellation_reviewed_at is null then raise exception 'BOOKING_CANCELLATION_PENDING'; end if;

 for item in select value from jsonb_array_elements(p_selections) loop
   if (item->>'kind'='points' and not allow_points) or (item->>'kind'='event' and not allow_events)
     then raise exception 'PLATFORM_FEATURE_DISABLED'; end if;
 end loop;
 execute format($rows$
   select coalesce(array_agg(s.id) filter (where hidden),'{}'::uuid[]),
     coalesce(jsonb_agg(jsonb_build_object('kind',s.benefit_kind,'id',s.benefit_ref,'title',s.title_snapshot)
       order by s.selected_at,s.id) filter (where not hidden),'[]'::jsonb)
   from %1$I.booking_benefit_selections s
   -- An optional issuance switch does not withdraw an already claimed ticket.
   cross join lateral (select case s.benefit_kind when 'points' then not $2
     when 'event' then not $3 else true end hidden) h
   where s.booking_id=$1 and s.status='pending'
 $rows$,t.runtime_schema) into kept,previous using p_booking,allow_points,allow_events;
 execute format('select %I.assert_general_booking_event_amount($1,$2,$3)',t.runtime_schema)
   using p_booking,b.member_id,p_selections;
 execute format('select %I.root_replace_booking_benefit_selections($1,$2,$3,$4)',t.runtime_schema)
   using p_booking,b.member_id,p_selections,kept;
 -- Recheck the price threshold after the canonical writer has locked the
 -- selected claim/offer rows; a simultaneous offer edit cannot widen it.
 execute format('select %I.assert_general_booking_event_amount($1,$2,$3)',t.runtime_schema)
   using p_booking,b.member_id,p_selections;
 execute format('update %I.bookings set updated_at=clock_timestamp() where id=$1 returning updated_at',t.runtime_schema)
   into v_updated using p_booking;
 execute format($audit$
   select coalesce(jsonb_agg(jsonb_build_object('kind',benefit_kind,'id',benefit_ref,'title',title_snapshot)
     order by selected_at,id),'[]'::jsonb) from %I.booking_benefit_selections
   where booking_id=$1 and status='pending' and not (id=any($2))
 $audit$,t.runtime_schema) into current_selected using p_booking,kept;
 execute format($audit$
   insert into %I.booking_audit_events(actor_line_user_id,actor_role,action,target_type,target_id,result,metadata)
   values($1,'system','BOOKING_BENEFITS_UPDATED','booking',$2,'success',
     jsonb_build_object('authority','platform-root','previousSelections',$3,'selections',$4,'status',$5))
 $audit$,t.runtime_schema) using a->>'actor',p_booking::text,previous,current_selected,b.status;
 insert into platform_private.audit_events(actor,tenant_id,action,detail)
   values(a->>'actor',t.id,'ROOT_BOOKING_BENEFITS_UPDATED',jsonb_build_object('bookingId',p_booking));
 return jsonb_build_object('bookingId',p_booking,'updatedAt',v_updated);
end $root$;
revoke all on function public.platform_root_native_booking_benefits_update(text,text,uuid,timestamptz,jsonb,integer) from public,anon,authenticated;
grant execute on function public.platform_root_native_booking_benefits_update(text,text,uuid,timestamptz,jsonb,integer) to service_role;
notify pgrst,'reload schema';

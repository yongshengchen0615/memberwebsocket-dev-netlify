-- Share the current tenant SQL, including any later-installed price,
-- group, ticket/location and notification logic. Privileged cores are never
-- callable by the Edge role; legacy RPCs retain their own active-admin guard.
create function platform_private.install_root_snapshot_register(s text)
returns void language plpgsql security definer set search_path='' as $install$
declare
 sig constant text:='text,timestamptz,text,uuid,date,time,jsonb,jsonb,text';
 n text; d text; guard text; qualified text; core text; next_call text;
begin
 if s is null or s !~ '^business_[a-f0-9]{32}$'
 then raise exception 'SNAPSHOT_REGISTER_INSTALL_CONTRACT'; end if;
 foreach n in array array['register_accessible_receipt_with_benefits_request','register_snapshot_receipt_v2'] loop
   qualified:=format('%I.%I',s,n);
   core:=format('%I.%I',s,'private_'||n);
   if to_regprocedure(core||'('||sig||')') is not null then continue; end if;
   select pg_get_functiondef((qualified||'('||sig||')')::regprocedure) into strict d;
   if n='register_snapshot_receipt_v2' then
     guard:=format(' if not exists(select 1 from %I.admins where line_user_id=p_actor and role=''admin'' and status=''active'') then raise exception ''ADMIN_REQUIRED''; end if;',s);
     next_call:=format('return %I.register_accessible_receipt_with_benefits_request(',s);
     if length(d)-length(replace(d,next_call,''))<>length(next_call) then
       raise exception 'SNAPSHOT_REGISTER_INSTALL_CONTRACT'; end if;
     d:=replace(d,next_call,format('return %I.private_register_accessible_receipt_with_benefits_request(',s));
   else
     guard:=format(E'  perform 1 from %I.admins where line_user_id = p_actor and role = ''admin'' and status = ''active'';\n  if not found then raise exception ''ADMIN_REQUIRED''; end if;',s);
   end if;
   if length(d)-length(replace(d,guard,''))<>length(guard) or
      strpos(d,'CREATE OR REPLACE FUNCTION '||qualified||'(')<>1
   then raise exception 'SNAPSHOT_REGISTER_INSTALL_CONTRACT'; end if;
   execute replace(replace(d,'CREATE OR REPLACE FUNCTION '||qualified||'(','CREATE FUNCTION '||core||'('),guard,'');
   execute format('revoke all on function %s(%s) from public,anon,authenticated,service_role',core,sig);
   execute format($wrapper$
     create or replace function %s(p_receipt_id text,p_expected_receipt_updated_at timestamptz,p_actor text,
       p_booking_id uuid,p_booking_date date,p_start_time time,p_items jsonb,p_benefits jsonb,p_admin_note text)
     returns jsonb language plpgsql volatile security definer set search_path='' as $merchant$
     begin
       perform 1 from %I.admins where line_user_id=p_actor and role='admin' and status='active';
       if not found then raise exception 'ADMIN_REQUIRED'; end if;
       return %s(p_receipt_id,p_expected_receipt_updated_at,p_actor,
         p_booking_id,p_booking_date,p_start_time,p_items,p_benefits,p_admin_note);
     end $merchant$
   $wrapper$,qualified,s,core);
   execute format('revoke all on function %s(%s) from public,anon,authenticated',qualified,sig);
   execute format('grant execute on function %s(%s) to service_role',qualified,sig);
 end loop;
end $install$;
revoke all on function platform_private.install_root_snapshot_register(text) from public,anon,authenticated,service_role;

do $upgrade$
declare s text;
begin
 for s in select runtime_schema from platform_private.tenants where runtime_schema is not null order by runtime_schema loop
   perform platform_private.install_root_snapshot_register(s);
 end loop;
end $upgrade$;

alter function public.platform_provision_business(uuid) rename to platform_provision_before_root_snapshot_register;
revoke all on function public.platform_provision_before_root_snapshot_register(uuid) from public,anon,authenticated,service_role;
create function public.platform_provision_business(p_tenant_id uuid)
returns void language plpgsql security definer set search_path='' as $provision$
declare s text;
begin
 perform public.platform_provision_before_root_snapshot_register(p_tenant_id);
 select runtime_schema into strict s from platform_private.tenants where id=p_tenant_id;
 perform platform_private.install_root_snapshot_register(s);
end $provision$;
revoke all on function public.platform_provision_business(uuid) from public,anon,authenticated;
grant execute on function public.platform_provision_business(uuid) to service_role;

create function public.platform_root_native_snapshot_register(
 p_slug text,p_session_hash text,p_receipt_id text,p_expected timestamptz,
 p_date date,p_time time,p_items jsonb,p_benefits jsonb,p_note text
) returns jsonb language plpgsql volatile security definer set search_path='' as $fn$
declare access jsonb; t platform_private.tenants; m uuid; r record; result jsonb; s text;
begin
 if p_receipt_id is null or p_receipt_id !~* '^BR-[a-f0-9]{32}$'
    or p_expected is null or not isfinite(p_expected) or p_date is null or not isfinite(p_date)
    or p_time is null or extract(second from p_time)<>0
    or jsonb_typeof(p_items) is distinct from 'array'
    or jsonb_typeof(p_benefits) is distinct from 'array' or length(coalesce(p_note,''))>500
 then raise exception 'PLATFORM_INVALID_INPUT'; end if;
 if jsonb_array_length(p_items) not between 1 and 10 or jsonb_array_length(p_benefits)>20
 then raise exception 'PLATFORM_INVALID_INPUT'; end if;
 access:=public.platform_root_merchant_workbench_session(p_slug,'admin',p_session_hash);
 select * into strict t from platform_private.tenants where id=(access->>'tenantId')::uuid;
 s:=t.runtime_schema;
 perform pg_advisory_xact_lock(hashtextextended('booking-prices:'||s,0));
 access:=platform_private.lock_root_native_workbench_session_target(p_slug,'admin',p_session_hash,t.id,s);
 select * into strict t from platform_private.tenants where id=t.id;
 if (access->'settingsOnly')='true'::jsonb or t.features->'booking' is distinct from 'true'::jsonb
    or t.features->'points' is distinct from 'true'::jsonb or t.features->'membership' is distinct from 'true'::jsonb
    or exists(select 1 from jsonb_array_elements(p_benefits) as x(value)
       where x.value->>'kind'='event' and t.features->'events' is distinct from 'true'::jsonb)
 then raise exception 'PLATFORM_FEATURE_DISABLED'; end if;
 if to_regprocedure(format('%I.booking_price_context_time()',s)) is not null then
   execute format('select %I.booking_price_context_time()',s);
 end if;
 execute format('select member_id from %I.booking_receipts where receipt_id=$1 and submission_mode=''accessible''',s)
   into m using p_receipt_id;
 if m is null then raise exception 'RECEIPT_NOT_FOUND'; end if;
 execute format('select 1 from %I.members where id=$1 for update',s) using m;
 execute format('select member_id,status,updated_at from %I.booking_receipts where receipt_id=$1
   and submission_mode=''accessible'' for update',s) into r using p_receipt_id;
 if (access->>'sessionExpiresAt')::timestamptz<=clock_timestamp()
 then raise exception 'WORKBENCH_SESSION_INVALID'; end if;
 if r.member_id is distinct from m then raise exception 'RECEIPT_NOT_FOUND'; end if;
 if r.status not in ('awaiting_review','bound') then raise exception 'RECEIPT_NOT_PENDING'; end if;
 if r.status='awaiting_review' and r.updated_at is distinct from p_expected then raise exception 'BOOKING_CONFLICT'; end if;
 execute format('select %I.private_register_snapshot_receipt_v2($1,$2,$3,null,$4,$5,$6,$7,$8)',s)
   into result using p_receipt_id,p_expected,access->>'actor',p_date,p_time,p_items,p_benefits,coalesce(p_note,'');
 if jsonb_typeof(result) is distinct from 'object' or result->>'receiptId' is distinct from p_receipt_id
    or nullif(result->>'bookingId','') is null
 then raise exception 'SNAPSHOT_REGISTER_RESULT_CONTRACT'; end if;
 if (t.features->'calendar' is distinct from 'true'::jsonb
    and jsonb_array_length(coalesce(result#>'{settlement,calendarBonusDetails}','[]'::jsonb))>0)
 then raise exception 'PLATFORM_FEATURE_DISABLED'; end if;
 return result;
end $fn$;
revoke all on function public.platform_root_native_snapshot_register(text,text,text,timestamptz,date,time,jsonb,jsonb,text)
 from public,anon,authenticated;
grant execute on function public.platform_root_native_snapshot_register(text,text,text,timestamptz,date,time,jsonb,jsonb,text)
 to service_role;
notify pgrst,'reload schema';

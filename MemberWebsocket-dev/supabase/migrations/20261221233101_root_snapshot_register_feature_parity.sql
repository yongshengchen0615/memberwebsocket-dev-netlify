-- Permit neutral snapshot registration with any snapshot module, preserving disabled settlement effects.
create or replace function public.platform_root_native_snapshot_register(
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
    or not (t.features->'points' is not distinct from 'true'::jsonb
      or t.features->'events' is not distinct from 'true'::jsonb
      or t.features->'calendar' is not distinct from 'true'::jsonb)
    or exists(select 1 from jsonb_array_elements(p_benefits) as x(value)
       where case x.value->>'kind'
         when 'points' then t.features->'points' is distinct from 'true'::jsonb
         when 'event' then t.features->'events' is distinct from 'true'::jsonb
         else false end)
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
 -- The same canonical transaction owns receipts, booking and ledger writes.
 -- A disabled effect anywhere in the settlement rolls back the whole action.
 if (t.features->'membership' is distinct from 'true'::jsonb
      and coalesce((result#>>'{settlement,serviceMinutes}')::integer,0)>0)
    or (t.features->'points' is distinct from 'true'::jsonb
      and jsonb_array_length(coalesce(result#>'{settlement,rewards}','[]'::jsonb))>0)
    or ((t.features->'calendar' is distinct from 'true'::jsonb or t.features->'points' is distinct from 'true'::jsonb)
      and jsonb_array_length(coalesce(result#>'{settlement,calendarBonusDetails}','[]'::jsonb))>0)
    or exists(select 1 from jsonb_array_elements(coalesce(result#>'{settlement,redemptions}','[]'::jsonb)) as redeemed(value)
      where case redeemed.value->>'kind'
        when 'points' then t.features->'points' is distinct from 'true'::jsonb
        when 'event' then t.features->'events' is distinct from 'true'::jsonb
        when 'calendar' then t.features->'calendar' is distinct from 'true'::jsonb
        else false end)
 then raise exception 'PLATFORM_FEATURE_DISABLED'; end if;
 if (access->>'sessionExpiresAt')::timestamptz<=clock_timestamp()
 then raise exception 'WORKBENCH_SESSION_INVALID'; end if;
 return result;
end $fn$;
revoke all on function public.platform_root_native_snapshot_register(text,text,text,timestamptz,date,time,jsonb,jsonb,text)
 from public,anon,authenticated;
grant execute on function public.platform_root_native_snapshot_register(text,text,text,timestamptz,date,time,jsonb,jsonb,text)
 to service_role;
notify pgrst,'reload schema';

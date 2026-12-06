-- Read-only display identity for proven conflict replacements. Leave the live
-- confirmation/bundle guards, the original member, and the outbox unchanged.
create function platform_private.frontdesk_conflict_identity(
 p_schema text,p_booking_id uuid,p_date date,p_request text,p_member uuid,p_recipient uuid,p_note text
) returns text language plpgsql stable security definer set search_path='' as $identity$
declare matched boolean;
begin
 -- Cheap early exit for ordinary member and non-phone rows.
 if p_member is not null or p_recipient is not null or p_date is null or p_booking_id is null
  or coalesce(p_request,'') !~ '^PHONE-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  or p_schema is null or p_schema !~ '^business_[0-9a-f]{32}$'
  or not exists(select 1 from platform_private.tenants t where t.runtime_schema=p_schema)
 then return null;end if;

 -- The notes, current status, assigned technicians and service items can
 -- change later. The trusted audit pair remains the source of identity. Older
 -- item-based pairs predate duration metadata, so they also need the exact
 -- writer-generated original link, not a generic surname or note.
 execute format($verify$
  select count(distinct original.id)=1
  from %1$I.booking_audit_events made
  join %1$I.booking_audit_events rejected on rejected.created_at=made.created_at
   and rejected.actor_line_user_id=made.actor_line_user_id and rejected.actor_role=made.actor_role
   and rejected.target_type='booking' and rejected.action='BOOKING_REJECTED' and rejected.result='success'
   and rejected.metadata->>'rejectionReason'='unrecorded_phone_booking'
  join %1$I.bookings original on original.id=case
   when rejected.target_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
   then rejected.target_id::uuid end
   and original.id<>$1 and original.booking_date=$2 and original.status='rejected'
   and original.rejection_reason='unrecorded_phone_booking'
   and original.rejected_by=rejected.actor_line_user_id and original.rejected_at is not null
  where made.target_id=$1::text and made.target_type='booking' and made.result='success'
   and made.action='BOOKING_PHONE_CREATED' and made.actor_role in ('frontdesk','admin')
   and made.metadata->>'source'='phone'
   and (jsonb_typeof(made.metadata->'durationMinutes')='number'
        or $3='原預約 '||original.id::text||' 拒絕後的現場／電話預約')
 $verify$,p_schema) into matched using p_booking_id,p_date,p_note;
 return case when matched then '櫃檯人員預約' end;
end $identity$;
revoke all on function platform_private.frontdesk_conflict_identity(text,uuid,date,text,uuid,uuid,text)
 from public,anon,authenticated,service_role;
grant execute on function platform_private.frontdesk_conflict_identity(text,uuid,date,text,uuid,uuid,text) to service_role;

-- All desk list, history and detail projections use this existing serializer.
do $desk$
declare
 d text;
 name_old constant text := $old$'name',coalesce(nullif(b.contact_surname,''),nullif(m.surname,''),'會員') ||
     case coalesce(nullif(b.contact_salutation,''),nullif(m.salutation,''),'')
       when 'mr' then '先生' when 'ms' then '小姐' else '' end,$old$;
 name_new constant text := $new$'name',coalesce(identity.display_name,
     coalesce(nullif(b.contact_surname,''),nullif(m.surname,''),'會員') ||
     case coalesce(nullif(b.contact_salutation,''),nullif(m.salutation,''),'')
       when 'mr' then '先生' when 'ms' then '小姐' else '' end),$new$;
 phone_old constant text := $old$'phone',coalesce(nullif(b.contact_phone,''),m.phone,''),$old$;
 phone_new constant text := $new$'phone',case when identity.display_name is null then coalesce(nullif(b.contact_phone,''),m.phone,'') else '' end,$new$;
 from_old constant text := $old$from %1$I.bookings b$old$;
 from_new constant text := $new$from %1$I.bookings b
 cross join lateral (select platform_private.frontdesk_conflict_identity(%1$L,b.id,b.booking_date,
   b.request_id,b.member_id,b.service_recipient_member_id,b.admin_note) display_name offset 0) identity$new$;
begin
 select pg_get_functiondef('platform_private.frontdesk_booking_json(text,uuid)'::regprocedure) into strict d;
 if length(d)-length(replace(d,name_old,''))<>length(name_old)
 or length(d)-length(replace(d,phone_old,''))<>length(phone_old)
 or length(d)-length(replace(d,from_old,''))<>length(from_old)
 then raise exception 'FRONTDESK_CONFLICT_IDENTITY_PROJECTION_CONTRACT_CHANGED';end if;
 execute replace(replace(replace(d,name_old,name_new),phone_old,phone_new),from_old,from_new);
end $desk$;

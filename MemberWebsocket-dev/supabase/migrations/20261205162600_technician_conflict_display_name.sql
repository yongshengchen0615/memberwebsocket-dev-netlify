-- Keep the established technician list and notification audiences untouched.
-- Use the same conflict identity as the desk before resolving a member name.
do $workspace$
declare
 d text;
 a constant text:=$old$coalesce(nullif(btrim(b.contact_surname),'')||case b.contact_salutation when 'mr' then '先生' when 'ms' then '小姐' else '' end,'會員') booking_name$old$;
 r constant text:=$new$coalesce(platform_private.frontdesk_conflict_identity(%1$L,b.id,b.booking_date,
      b.request_id,b.member_id,b.service_recipient_member_id,b.admin_note),
      nullif(btrim(b.contact_surname),'')||case b.contact_salutation when 'mr' then '先生' when 'ms' then '小姐' else '' end,'會員') booking_name$new$;
begin
 select pg_get_functiondef('public.platform_technician_booking_workspace(uuid,text,text,timestamptz,text,jsonb)'::regprocedure) into strict d;
 if length(d)-length(replace(d,a,''))<>length(a) then raise exception 'TECHNICIAN_CONFLICT_WORKSPACE_CONTRACT_CHANGED';end if;
 execute replace(d,a,r);
end $workspace$;

do $notice$
declare
 d text;
 a constant text:=$old$case
       when contact.surname is not null$old$;
 r constant text:=$new$case
       when identity.display_name is not null then identity.display_name
       when contact.surname is not null$new$;
 lookup_old constant text:=$old$cross join lateral (select nullif(btrim(b.contact_surname),'') surname,$old$;
 lookup_new constant text:=$new$cross join lateral (select platform_private.frontdesk_conflict_identity(%1$L,b.id,b.booking_date,
      b.request_id,b.member_id,b.service_recipient_member_id,b.admin_note) display_name offset 0) identity
    cross join lateral (select nullif(btrim(b.contact_surname),'') surname,$new$;
begin
 select pg_get_functiondef('platform_private.technician_booking_card_projection(uuid,uuid,text,text)'::regprocedure) into strict d;
 if length(d)-length(replace(d,a,''))<>length(a)
 or length(d)-length(replace(d,lookup_old,''))<>length(lookup_old)
 then raise exception 'TECHNICIAN_CONFLICT_NOTICE_CONTRACT_CHANGED';end if;
 execute replace(replace(d,a,r),lookup_old,lookup_new);
end $notice$;

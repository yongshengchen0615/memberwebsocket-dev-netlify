-- Use the same settled edit audit for every rich copy of the notice. The
-- source/borrowed OA still has its independent delivery-time review gate.
-- Capture the existing female on-site requirement in the same transaction
-- that takes each participant snapshot; live-catalog enrichment cannot apply a
-- changed service or technician to the wrong side of the comparison.
do $assignment$
declare src text;
 old_part constant text:=$q$'gender',p.gender,'items',coalesce(i.items,'[]'::jsonb)$q$;
 new_part constant text:=$q$'gender',p.gender,
   'femaleOnsite',p.gender='female' and p.technician_id is null and exists(
    select 1 from %1$I.booking_participant_items si
    join %1$I.booking_services sv on sv.id=si.service_id
    where si.participant_id=p.id and sv.female_requires_female_technician
     and sv.id<>'00000000-0000-4000-8000-000000000010'
   ),'items',coalesce(i.items,'[]'::jsonb)$q$;
begin
 select pg_get_functiondef('platform_private.frontdesk_edit_sources(text,uuid)'::regprocedure) into strict src;
 if (length(src)-length(replace(src,old_part,'')))<>length(old_part) then
  raise exception 'FRONTDESK_EDIT_NOTICE_ASSIGNMENT_CONTRACT';end if;
 execute replace(src,old_part,new_part);
end $assignment$;

create function platform_private.frontdesk_edit_notice_comparison(s text,bid uuid,aid bigint)
returns text language plpgsql security invoker set search_path='' as $fmt$
declare payload text; contact jsonb;
begin
 if coalesce(s,'') !~ '^business_[0-9a-f]{32}$' or aid is null then return null;end if;
 contact:=platform_private.frontdesk_booking_json(s,bid);
 if contact is null then return null;end if;
 execute format($sql$
 with edit_audit as (
   select metadata from %1$I.booking_audit_events
   where id=$2 and target_id=$1::text and target_type='booking'
     and action='FRONTDESK_BOOKING_EDITED' and actor_role='frontdesk' and result='success'
 ), sides as (
   select v.phase,v.label,metadata->v.key people from edit_audit
   cross join (values (1,'原預約','before'),(2,'修改後預約','after')) v(phase,label,key)
 ), summaries as (
   select phase,'【'||label||'】'||E'\n日期：'||left(people#>>'{0,startAt}',10)
     ||E'\n時段：'||substring(people#>>'{0,startAt}' from 12 for 5)
     ||E'\n預約人數：'||jsonb_array_length(people)||' 位'||E'\n'
     ||coalesce(parts.body,'') as block
   from sides
   left join lateral (
    select string_agg(
      '第'||(p->>'position')||'位預約'||E'\n'
      ||case p->>'gender' when 'male' then E'性別：男性\n' when 'female' then E'性別：女性\n' else '' end
      ||'預約項目：'||coalesce(case when char_length(it.titles)>48 then left(it.titles,47)||'…' else it.titles end,'—')||E'\n'
      ||'預約技師：'||case when p->'femaleOnsite'='true'::jsonb then '現場安排女技師'
        else coalesce(nullif(left(regexp_replace(k.name,'[[:cntrl:]]',' ','g'),24),''),'現場安排') end,
      E'\n' order by (p->>'position')::int) body
    from jsonb_array_elements(people) p
    left join %1$I.booking_technicians k on k.id=(p->>'assigned')::uuid
    left join lateral (
     select string_agg(regexp_replace(i->>'title','[[:cntrl:]]',' ','g')
       ||case when (i->>'quantity')::int>1 then ' ×'||(i->>'quantity') else '' end,
       '、' order by i->>'serviceId') titles
     from jsonb_array_elements(p->'items') i
    ) it on true
   ) parts on true
   where jsonb_array_length(people) between 1 and 10 and people#>>'{0,startAt}' is not null
 )
 select '【櫃檯修改預約】'||E'\n預約人：'||left(regexp_replace(coalesce($3->>'name','會員'),'[[:cntrl:]]',' ','g'),70)
   ||case when nullif($3->>'phone','') is not null
     then E'\n電話：'||left(regexp_replace($3->>'phone','[[:cntrl:]]',' ','g'),30) else '' end
   ||E'\n'||string_agg(block,E'\n' order by phase)
 from summaries having count(*)=2
 $sql$,s) into payload using bid,aid,contact;
 return payload;
end $fmt$;
revoke all on function platform_private.frontdesk_edit_notice_comparison(text,uuid,bigint)
 from public,anon,authenticated,service_role;

do $patch$
declare src text;
 old_line constant text:='payload:=platform_private.frontdesk_edit_notice_message(s,bid);';
 new_line constant text:='payload:=coalesce(platform_private.frontdesk_edit_notice_comparison(s,bid,aid),platform_private.frontdesk_edit_notice_message(s,bid));';
begin
 select pg_get_functiondef('platform_private.enqueue_frontdesk_booking_edit(uuid,uuid,bigint)'::regprocedure) into strict src;
 if (length(src)-length(replace(src,old_line,'')))<>length(old_line) then
  raise exception 'FRONTDESK_EDIT_NOTICE_COMPARISON_CONTRACT';end if;
 execute replace(src,old_line,new_line);
end $patch$;

create or replace function platform_private.shared_frontdesk_review_message(s text,bid uuid,ek text)
returns text language plpgsql stable security invoker set search_path='' as $fn$
declare msg text;
begin
 if coalesce(s,'') !~ '^business_[0-9a-f]{32}$' then return null;end if;
 -- Read the immutable per-event local snapshot rather than the live booking,
 -- which may have been edited again while delivery was pending.
 execute format('select j.message_text from %I.notice_outbox j
   where j.booking_id=$1 and j.event_key=$2 and j.channel in (''frontdesk'',''admin'')
   order by (j.channel=''frontdesk'') desc,j.id limit 1',s) into msg using bid,ek;
 return msg;
end $fn$;

-- Technician comparisons are derived only from their own persisted assignment
-- on each side. Keep old removal delivery and its existing lease untouched.
create function platform_private.frontdesk_edit_personal_notice(people jsonb,k uuid)
returns jsonb language sql immutable security invoker set search_path='' as $p$
 select jsonb_agg(jsonb_build_object(
  'position',(p->>'position')::int,'startAt',replace(left(p->>'startAt',16),'T',' '),
  'items',coalesce((select jsonb_agg(i->>'title'||
   case when (i->>'quantity')::int>1 then ' ×'||(i->>'quantity') else '' end)
   from jsonb_array_elements(p->'items') i),'[]'::jsonb)) order by (p->>'position')::int)
 from jsonb_array_elements(people) p where p->>'assigned'=k::text
$p$;
revoke all on function platform_private.frontdesk_edit_personal_notice(jsonb,uuid)
 from public,anon,authenticated,service_role;

do $tech$
declare src text;
 old_card constant text:=$q$'bookingName',left(a.booking_name,70),'changes',a.changes)
  from audience a join$q$;
 new_card constant text:=$q$'bookingName',left(a.booking_name,70),'changes',a.changes)
   ||case when e.is_current and e.metadata#>>'{before,0,startAt}' is not null
     then jsonb_build_object(
       'before',coalesce(platform_private.frontdesk_edit_personal_notice(e.metadata->'before',a.technician_id),'[]'::jsonb),
       'after',coalesce(platform_private.frontdesk_edit_personal_notice(e.metadata->'after',a.technician_id),'[]'::jsonb))
     else '{}'::jsonb end
  from event e cross join audience a join$q$;
begin
 select pg_get_functiondef('platform_private.frontdesk_edit_technician_cards(uuid,uuid,bigint)'::regprocedure) into strict src;
 if (length(src)-length(replace(src,old_card,'')))<>length(old_card) then
  raise exception 'FRONTDESK_EDIT_TECHNICIAN_COMPARISON_CONTRACT';end if;
 execute replace(src,old_card,new_card);
end $tech$;

-- Save the exact two sides of a member edit in its existing durable audit.
-- Only the original member write entry points may produce this snapshot.
create or replace function platform_private.member_booking_edit_side(s text,bid uuid)
returns jsonb language plpgsql stable security invoker set search_path='' as $side$
declare v jsonb;
begin
 if s is distinct from 'public' and coalesce(s,'') !~ '^business_[0-9a-f]{32}$' then return null;end if;
 execute format($sql$
  select jsonb_build_object('startAt',b.start_at,'endAt',b.end_at,'note',left(b.member_note,500),
    'participants',coalesce(
     (select jsonb_agg(jsonb_build_object('position',p."position",'gender',p.gender,
         'technician',case when p.technician_id is not null then coalesce(nullif(left(k.name,64),''),'已指定技師')
            when p.gender='female' and pi.female_onsite then '現場安排女技師' else '現場安排' end,
         'note',left(p.member_note,500),'items',coalesce(pi.entries,'[]'::jsonb)) order by p."position")
      from %1$I.booking_participants p
      left join %1$I.booking_technicians k on k.id=p.technician_id
      left join lateral (
       select jsonb_agg(jsonb_build_object('title',left(i.service_title,150),'quantity',i.quantity,
                'unitDurationMinutes',i.unit_duration_minutes) order by i.service_id) entries,
              bool_or(sv.female_requires_female_technician) female_onsite
       from %1$I.booking_participant_items i left join %1$I.booking_services sv on sv.id=i.service_id
       where i.participant_id=p.id and i.service_id<>'00000000-0000-4000-8000-000000000010'::uuid
      ) pi on true where p.booking_id=b.id),
     jsonb_build_array(jsonb_build_object('position',1,
       'technician',case when b.technician_id is not null then coalesce(nullif(left(bk.name,64),''),'已指定技師')
          else '未指定技師' end,
       'items',coalesce((select jsonb_agg(jsonb_build_object('title',left(i.service_title,150),'quantity',i.quantity,
          'unitDurationMinutes',i.unit_duration_minutes) order by i.service_id)
          from %1$I.booking_items i where i.booking_id=b.id and i.service_id<>'00000000-0000-4000-8000-000000000010'::uuid),'[]'::jsonb)))))
  from %1$I.bookings b left join %1$I.booking_technicians bk on bk.id=b.technician_id
  where b.id=$1
 $sql$,s) into v using bid;
 return v;
end $side$;

create or replace function platform_private.member_booking_edit_previous(s text,bid uuid,owner_id uuid,expected_stamp timestamptz,req text)
returns jsonb language plpgsql security invoker set search_path='' as $before$
declare locked_id uuid; audit_floor bigint;
begin
 if s is distinct from 'public' and coalesce(s,'') !~ '^business_[0-9a-f]{32}$' then return null;end if;
 -- Match the original writer's owner and row lock; do not start an
 -- external/independent transaction, or change its replay/error handling.
 execute format('select id from %I.bookings where id=$1 and member_id=$2
   and updated_at=$3 and request_id is distinct from $4 for update',s)
 into locked_id using bid,owner_id,expected_stamp,req;
 if locked_id is null then return null;end if;
 execute format('select id from %I.booking_audit_events where target_type=''booking'' and target_id=$1::text
   and action=''BOOKING_UPDATED'' and actor_role=''member'' and result=''success'' order by id desc limit 1',s)
 into audit_floor using bid;
 return jsonb_build_object('auditFloor',coalesce(audit_floor,0),
   'before',platform_private.member_booking_edit_side(s,bid));
end $before$;

create or replace function platform_private.member_booking_edit_store(s text,bid uuid,actor text,previous jsonb)
returns void language plpgsql security invoker set search_path='' as $after$
declare snapshot jsonb;written bigint;
begin
 if previous is null or (s is distinct from 'public' and coalesce(s,'') !~ '^business_[0-9a-f]{32}$') then return;end if;
 snapshot:=jsonb_build_object('before',previous->'before','after',platform_private.member_booking_edit_side(s,bid));
 if jsonb_typeof(snapshot->'before') is distinct from 'object' or jsonb_typeof(snapshot->'after') is distinct from 'object'
 then raise exception 'MEMBER_BOOKING_EDIT_SNAPSHOT_MISSING';end if;
 execute format($sql$
  update %1$I.booking_audit_events e set metadata=coalesce(e.metadata,'{}'::jsonb)
   ||jsonb_build_object('memberEditComparisonV1',$4::jsonb)
  where e.id=(select id from %1$I.booking_audit_events where target_type='booking'
    and target_id=$1::text and actor_line_user_id=$2 and action='BOOKING_UPDATED'
    and actor_role='member' and result='success' and id>$3
    order by id desc limit 1)
   and not (coalesce(e.metadata,'{}'::jsonb) ? 'memberEditComparisonV1')
  returning e.id
 $sql$,s) into written using bid,actor,(previous->>'auditFloor')::bigint,snapshot;
 if written is null then raise exception 'MEMBER_BOOKING_EDIT_AUDIT_MISSING';end if;
end $after$;

create or replace function platform_private.install_member_booking_edit_comparison(s text)
returns void language plpgsql security invoker set search_path='' as $install$
declare signature text; f regprocedure; src text; call_begin text; suffix constant text:='  return v_booking;';
begin
 if s is distinct from 'public' and coalesce(s,'') !~ '^business_[0-9a-f]{32}$' then raise exception 'MEMBER_EDIT_SCHEMA_INVALID';end if;
 foreach signature in array array[
  'update_booking_bundle_with_benefits_reminder(uuid,timestamptz,text,text,uuid,date,time,jsonb,text,jsonb,boolean,time)',
  'update_group_booking_with_benefits_reminder_v2(uuid,timestamptz,text,text,uuid,date,time,jsonb,text,text,text,text,text,jsonb,boolean,time)'
 ] loop
  f:=to_regprocedure(format('%I.%s',s,signature));
  if f is null then raise exception 'MEMBER_EDIT_WRAPPER_MISSING: %.%',s,signature;end if;
  src:=pg_get_functiondef(f);
  if position('platform_private.member_booking_edit_previous(' in src)>0 then continue;end if;
  call_begin:='  v_booking := ';
  if (length(src)-length(replace(src,E'declare\n','')))<>length(E'declare\n')
    or (length(src)-length(replace(src,call_begin,'')))<>length(call_begin)
    or (length(src)-length(replace(src,suffix,'')))<>length(suffix)
  then raise exception 'MEMBER_EDIT_WRAPPER_DRIFT: %.%',s,signature;end if;
  -- Scope follows the existing provisioning rewrite of public.<relation>,
  -- including when a tenant inherits an already instrumented public adapter.
  src:=replace(src,E'declare\n',E'declare\n  v_edit_before jsonb;\n');
  src:=replace(src,call_begin,format(
   '  v_edit_before := platform_private.member_booking_edit_previous(split_part(%L,''.'',1),p_booking_id,p_member_id,p_expected_updated_at,p_request_id);%s%s',
    s||'.bookings',E'\n',call_begin));
  src:=replace(src,suffix,format('  perform platform_private.member_booking_edit_store(split_part(%L,''.'',1),p_booking_id,p_actor,v_edit_before);%s%s',s||'.bookings',E'\n',suffix));
  execute src;
 end loop;
end $install$;

revoke all on function platform_private.member_booking_edit_side(text,uuid),
 platform_private.member_booking_edit_previous(text,uuid,uuid,timestamptz,text),
 platform_private.member_booking_edit_store(text,uuid,text,jsonb),
 platform_private.install_member_booking_edit_comparison(text) from public,anon,authenticated,service_role;

create or replace function platform_private.member_booking_edit_comparison(s text,bid uuid,aid bigint)
returns jsonb language plpgsql stable security invoker set search_path='' as $comparison$
declare prior jsonb; found_id bigint; complete boolean;
begin
 if coalesce(s,'') !~ '^business_[0-9a-f]{32}$' then return null;end if;
 execute format($sql$
  select e.id,e.metadata->'memberEditComparisonV1'
  from %I.booking_audit_events e
  where e.target_type='booking' and e.target_id=$1::text and e.action='BOOKING_UPDATED'
    and e.actor_role='member' and e.result='success' and ($2 is null or e.id=$2)
  order by e.id desc limit 1
 $sql$,s) into found_id,prior using bid,aid;
 if found_id is null then return null;end if;
 complete:=coalesce(jsonb_typeof(prior->'before')='object' and jsonb_typeof(prior->'after')='object',false);
 return jsonb_build_object('available',complete)
  ||case when complete then jsonb_build_object('before',prior->'before','after',prior->'after') else '{}'::jsonb end;
end $comparison$;

create or replace function platform_private.member_booking_edit_event_id(s text,bid uuid,ek text)
returns bigint language plpgsql stable security invoker set search_path='' as $event$
declare suffix text; matched bigint;
begin
 if coalesce(s,'') !~ '^business_[0-9a-f]{32}$' then return null;end if;
 suffix:=substring(ek from ('^'||bid::text||':modified:([0-9]{1,18})$'));
 if suffix is null then return null;end if;
 -- The key structure is shared with manager edits. Verify the audited actor,
 -- action, tenant and booking before classifying any job as a member edit.
 execute format('select id from %I.booking_audit_events
  where id=$2 and target_type=''booking'' and target_id=$1::text
    and action=''BOOKING_UPDATED'' and actor_role=''member'' and result=''success''',s)
 into matched using bid,suffix::bigint;
 return matched;
end $event$;

create or replace function platform_private.member_booking_edit_line(s text,bid uuid,ek text)
returns text language plpgsql stable security invoker set search_path='' as $line$
declare event_id text; v jsonb; msg text;
begin
 -- Never fall back to the most recent (or live) booking for a queued event.
 event_id:=substring(ek from ('^'||bid::text||':modified:([0-9]{1,18})$'));
 if event_id is null then return null;end if;
 v:=platform_private.member_booking_edit_comparison(s,bid,event_id::bigint);
 if v->'available' is distinct from 'true'::jsonb then return null;end if;
 select '【修改預約】'||E'\n'||string_agg(
  '【'|| label ||'】'||E'\n日期：'||left(side->>'startAt',10)
   ||E'\n時段：'||substring(side->>'startAt' from 12 for 5)||'–'
   ||case when left(side->>'endAt',10)<>left(side->>'startAt',10) then left(side->>'endAt',10)||' ' else '' end
   ||substring(side->>'endAt' from 12 for 5)
   ||E'\n預約人數：'||jsonb_array_length(side->'participants')||' 位'
   ||case when nullif(btrim(side->>'note'),'') is not null
     then E'\n會員備註：'||left(regexp_replace(side->>'note','[[:cntrl:]]',' ','g'),140) else '' end
   ||E'\n'||q.people,E'\n' order by phase)
 into msg
 from (values(1,'原預約',v->'before'),(2,'修改後預約',v->'after')) phases(phase,label,side)
 cross join lateral (select string_agg(
     '第'||(p->>'position')||'位預約'
     ||case p->>'gender' when 'male' then E'\n性別：男性' when 'female' then E'\n性別：女性' else '' end
     ||E'\n預約項目：'||coalesce(nullif(left(items.titles,90),''),'—')
     ||E'\n預約技師：'||regexp_replace(p->>'technician','[[:cntrl:]]',' ','g')
     ||case when nullif(btrim(p->>'note'),'') is not null and p->>'note' is distinct from side->>'note'
        then E'\n個別備註：'||left(regexp_replace(p->>'note','[[:cntrl:]]',' ','g'),100) else '' end,
     E'\n' order by ord) people
  from jsonb_array_elements(side->'participants') with ordinality a(p,ord)
  left join lateral (select string_agg(regexp_replace(i->>'title','[[:cntrl:]]',' ','g')
        ||case when (i->>'quantity')::integer>1 then ' ×'||(i->>'quantity') else '' end,
        '、' order by iord) titles
     from jsonb_array_elements(p->'items') with ordinality j(i,iord)) items on true
 ) q;
 return msg;
end $line$;

revoke all on function platform_private.member_booking_edit_comparison(text,uuid,bigint),
 platform_private.member_booking_edit_event_id(text,uuid,text),platform_private.member_booking_edit_line(text,uuid,text) from public,anon,authenticated,service_role;
-- The same service role already executes the authorized parent projections;
-- the private schema is not a PostgREST surface.
grant execute on function platform_private.member_booking_edit_comparison(text,uuid,bigint),
 platform_private.member_booking_edit_event_id(text,uuid,text),platform_private.member_booking_edit_line(text,uuid,text) to service_role;

do $rollout$
declare t record;
begin
 -- The public schema is retained by the established migration chain.
 perform platform_private.install_member_booking_edit_comparison('public');
 for t in select runtime_schema from platform_private.tenants where runtime_schema is not null loop
  perform platform_private.install_member_booking_edit_comparison(t.runtime_schema);
 end loop;
 if to_regprocedure('public.platform_provision_business_before_member_edit_comparison(uuid)') is null then
  alter function public.platform_provision_business(uuid) rename to platform_provision_business_before_member_edit_comparison;
 end if;
end $rollout$;
revoke all on function public.platform_provision_business_before_member_edit_comparison(uuid) from public,anon,authenticated,service_role;

create or replace function public.platform_provision_business(p_tenant_id uuid)
returns void language plpgsql security definer set search_path='' as $provision$
declare s text;
begin
 perform public.platform_provision_business_before_member_edit_comparison(p_tenant_id);
 select runtime_schema into strict s from platform_private.tenants where id=p_tenant_id;
 perform platform_private.install_member_booking_edit_comparison(s);
end $provision$;
revoke all on function public.platform_provision_business(uuid) from public,anon,authenticated;
grant execute on function public.platform_provision_business(uuid) to service_role;
do $projection$
declare src text; anchor constant text:=' return v;'; shared_anchor constant text:=' -- Read the immutable per-event local snapshot';
begin
 select pg_get_functiondef('platform_private.frontdesk_booking_json(text,uuid)'::regprocedure) into strict src;
 if position('platform_private.member_booking_edit_comparison(' in src)=0 then
  if (length(src)-length(replace(src,anchor,'')))<>length(anchor)
   then raise exception 'MEMBER_EDIT_FRONTDESK_PROJECTION_DRIFT';end if;
  execute replace(src,anchor,$add$
 if v is not null then
  v:=v||coalesce((select jsonb_build_object('memberEditComparison',c)
    from (select platform_private.member_booking_edit_comparison(p_schema,p_id,null) c) edit
    where c is not null),'{}'::jsonb);
 end if;
 return v;$add$);
 end if;
 select pg_get_functiondef('platform_private.shared_frontdesk_review_message(text,uuid,text)'::regprocedure) into strict src;
 if position('platform_private.member_booking_edit_line(' in src)=0 then
  if position(shared_anchor in src)=0 then raise exception 'MEMBER_EDIT_SHARED_NOTICE_DRIFT';end if;
  execute replace(src,shared_anchor,$add$
 if platform_private.member_booking_edit_event_id(s,bid,ek) is not null then
   return coalesce(platform_private.member_booking_edit_line(s,bid,ek),
     '【修改預約】'||E'\n這筆改單未保留原預約資料，請到櫃檯查看。');
 end if;
$add$||shared_anchor);
 end if;
 if to_regprocedure('public.platform_frontdesk_claim_before_member_edit_comparison(uuid,text,uuid,integer)') is null then
  alter function public.platform_frontdesk_notification_claim_route(uuid,text,uuid,integer)
   rename to platform_frontdesk_claim_before_member_edit_comparison;
 end if;
end $projection$;
revoke all on function public.platform_frontdesk_claim_before_member_edit_comparison(uuid,text,uuid,integer)
 from public,anon,authenticated,service_role;

create or replace function public.platform_frontdesk_notification_claim_route(p_tenant_id uuid,p_actor text,p_id uuid,p_attempt integer)
returns jsonb language plpgsql security definer set search_path='' as $claim$
declare routed jsonb; schema_name text; bid uuid; event_key text; msg text;
begin
 routed:=public.platform_frontdesk_claim_before_member_edit_comparison(p_tenant_id,p_actor,p_id,p_attempt);
 if routed->>'allowed' is distinct from 'true'
    or coalesce(routed->>'mode','custom')<>'custom' then return routed;end if;
 select t.runtime_schema into schema_name from platform_private.tenants t where t.id=p_tenant_id;
 if schema_name is distinct from 'business_'||replace(p_tenant_id::text,'-','') then return routed;end if;
 execute format($sql$
   select j.booking_id,j.event_key from %I.notice_outbox j
   where j.id=$1 and j.attempt_count=$2 and j.recipient=$3 and j.channel='frontdesk'
      and j.status='sending' and j.next_attempt_at>clock_timestamp()
 $sql$,schema_name) into bid,event_key using p_id,p_attempt,p_actor;
 if platform_private.member_booking_edit_event_id(schema_name,bid,event_key) is null then return routed;end if;
 routed:=routed||jsonb_build_object('memberBookingEditEvent',true);
 if routed->>'permissionMode' is distinct from 'review' then return routed;end if;
 msg:=platform_private.member_booking_edit_line(schema_name,bid,event_key);
 if msg is null then return routed;end if;
 return routed||jsonb_build_object('memberBookingEditMessage',msg);
end $claim$;
revoke all on function public.platform_frontdesk_notification_claim_route(uuid,text,uuid,integer)
 from public,anon,authenticated;
grant execute on function public.platform_frontdesk_notification_claim_route(uuid,text,uuid,integer) to service_role;

notify pgrst,'reload schema';

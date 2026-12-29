-- Direct management cancellation: retain the ordinary grant path and share the
-- actual transaction. Root has its own bound authorization and audit provenance.
create function platform_private.cancel_authorized_booking(
 p_tenant uuid,p_schema text,p_actor text,p_booking uuid,p_expected timestamptz,p_note text,
 p_root boolean,p_expires timestamptz
) returns uuid language plpgsql volatile set search_path='' as $fn$
declare b record; updated record; authorized boolean; cancelled_time timestamptz; assignments jsonb; audit_id bigint;
begin
 execute format('select id,status,updated_at,cancellation_requested_at,cancellation_reviewed_at,
                        technician_id,party_size,start_at,end_at,receipt_submission_id,request_id
                 from %I.bookings where id=$1 for update',p_schema) into b using p_booking;
 if p_root and p_expires<=clock_timestamp() then raise exception 'WORKBENCH_SESSION_INVALID'; end if;
 if b.id is null or (p_root and (b.receipt_submission_id is not null or b.request_id like 'receipt-register:%'))
 then raise exception 'BOOKING_NOT_FOUND'; end if;
 if b.updated_at is distinct from p_expected then raise exception 'BOOKING_CONFLICT'; end if;
 if b.cancellation_requested_at is not null and b.cancellation_reviewed_at is null
 then raise exception 'BOOKING_CANCELLATION_PENDING'; end if;
 if b.status not in ('pending','confirmed') then raise exception 'INVALID_BOOKING_TRANSITION'; end if;
 -- Snapshot only the occupied slots before the cancellation deactivates
 -- reservation rows. Never infer assignments from former inactive slots.
 execute format($slots$
   select jsonb_agg(jsonb_build_object('technician',r.technician_id,'participant',r.participant_id,
     'start',r.start_at,'end',r.end_at) order by r.technician_id,r.participant_id,r.start_at)
   from %I.booking_participant_reservations r
   where r.booking_id=$1 and r.is_active and r.technician_id is not null
     and r.start_at is not null and r.end_at>r.start_at
 $slots$,p_schema) into assignments using p_booking;
 if assignments is null and b.party_size=1 and b.technician_id is not null
    and b.start_at is not null and b.end_at>b.start_at then
   execute format('select exists(select 1 from %I.booking_participant_reservations where booking_id=$1)',p_schema)
     into authorized using p_booking;
   if not authorized then assignments:=jsonb_build_array(jsonb_build_object('technician',b.technician_id,'participant',null,
     'start',b.start_at,'end',b.end_at)); end if;
 end if;
 cancelled_time:=clock_timestamp();
 execute format('update %I.bookings set status=''cancelled'',admin_note=$2,cancelled_by=$3,cancelled_at=$4
                 where id=$1 returning id,updated_at,cancelled_at',p_schema)
   into updated using p_booking,coalesce(p_note,''),p_actor,cancelled_time;
 if updated.id is distinct from p_booking or updated.cancelled_at is distinct from cancelled_time
 then raise exception 'BOOKING_CONFLICT'; end if;
 execute format($audit$
   insert into %I.booking_audit_events(actor_line_user_id,actor_role,action,target_type,target_id,result,metadata)
   values($1,$7,'BOOKING_CANCELLED','booking',$2,'success',
      jsonb_build_object('previousStatus',$3,'source',$8,'cancelledAt',$4,
                         'bookingUpdatedAt',$5,'assignments',coalesce($6,'[]'::jsonb)))
   returning id
 $audit$,p_schema) into audit_id using p_actor,p_booking::text,b.status,updated.cancelled_at,updated.updated_at,assignments,
 case when p_root then 'system' else 'admin' end,
 case when p_root then 'root-management-cancellation' else 'management-cancellation' end;
 if p_root then
   insert into platform_private.audit_events(actor,tenant_id,action,detail)
   values(p_actor,p_tenant,'ROOT_BOOKING_CANCELLED',jsonb_build_object(
      'bookingId',p_booking,'bookingAuditId',audit_id,'cancelledAt',updated.cancelled_at));
 end if;
 execute format($queue$
   insert into %I.notice_outbox(booking_id,event_key,channel,recipient,message_text)
    select $2,c.event_key,'technician',c.recipient,'管理端取消預約'
    from platform_private.admin_technician_cancel_projection($1,$2,$3) c
   on conflict(event_key,channel,recipient) do nothing
 $queue$,p_schema) using p_tenant,p_booking,audit_id;
 return p_booking;
end $fn$;
revoke all on function platform_private.cancel_authorized_booking(uuid,text,text,uuid,timestamptz,text,boolean,timestamptz)
 from public,anon,authenticated,service_role;

-- Keep the worker proof lookup bounded by tenant and business audit row.
create index root_booking_cancel_proof_idx on platform_private.audit_events
 (tenant_id, (detail->>'bookingAuditId')) where action='ROOT_BOOKING_CANCELLED';

create or replace function platform_private.admin_technician_cancel_projection(p_tenant uuid,p_booking uuid,p_audit bigint)
returns table(event_key text,recipient text,messaging_channel_id text,revision integer,card jsonb)
language plpgsql stable security definer set search_path='' as $fn$
declare s text;
begin
 select t.runtime_schema into s from platform_private.tenants t
 join platform_private.admin_qualifications q on q.applicant_line_user_id=t.owner_line_user_id and q.status='approved'
 where t.id=p_tenant and t.status='active'
   and t.features->>'booking'='true' and t.features->>'technician' is distinct from 'false'
   and (t.expires_at is null or t.expires_at>clock_timestamp());
 if s is null or s is distinct from ('business_'||replace(p_tenant::text,'-','')) then return;end if;
 return query execute format($read$
  with event as materialized (
   select b.id,b.party_size,b.cancelled_at,e.metadata->'assignments' assignments,
          e.actor_role='system' as root_cancel
   from %1$I.booking_audit_events e
   join %1$I.bookings b on b.id::text=e.target_id and b.id=$2
   where e.id=$3 and e.target_type='booking' and e.action='BOOKING_CANCELLED'
     and e.result='success' and e.actor_line_user_id=b.cancelled_by
     and ((e.actor_role='admin' and e.metadata->>'source'='management-cancellation')
       or (e.actor_role='system' and e.metadata->>'source'='root-management-cancellation'
           and exists (select 1 from platform_private.audit_events a
             where a.tenant_id=$1 and a.action='ROOT_BOOKING_CANCELLED'
               and a.detail->>'bookingAuditId'=e.id::text and a.actor=e.actor_line_user_id
               and a.detail @> jsonb_build_object('bookingId',b.id,'bookingAuditId',e.id)
               and (a.detail->>'cancelledAt')::timestamptz=b.cancelled_at)))
     and b.status='cancelled' and b.cancelled_at=(e.metadata->>'cancelledAt')::timestamptz
     and not exists(select 1 from %1$I.members m where m.is_test_account and m.id in(b.member_id,b.service_recipient_member_id))
  ), targets as (
   select e.id,e.party_size,e.cancelled_at,e.root_cancel,a.technician,a.participant,slot.start_at,slot.end_at
   from event e cross join lateral jsonb_to_recordset(e.assignments)
     as a(technician uuid,participant uuid,"start" timestamp,"end" timestamp)
   cross join lateral (select a."start" start_at,a."end" end_at) slot
   where slot.start_at>timezone('Asia/Taipei',clock_timestamp()) and slot.end_at>slot.start_at
  )
  select 'admin-cancel:technician:'||$3::text||':'||
    md5(concat_ws(':',x.technician,x.participant,x.start_at,x.end_at,
      case when x.root_cancel then to_char(x.cancelled_at at time zone 'UTC','YYYY-MM-DD HH24:MI:SS.US')
           else x.cancelled_at::text end,
      ap.id,ap.version,r.config->>'revision',r.messaging_channel_id)),
    ap.line_user_id,r.messaging_channel_id,(r.config->>'revision')::int,
    jsonb_build_object('kind','admin-cancelled','startAt',to_char(x.start_at,'YYYY-MM-DD HH24:MI'),
       'endAt',to_char(x.end_at,'YYYY-MM-DD HH24:MI'),'items',coalesce(items.names,'[]'::jsonb))
  from targets x join %1$I.booking_technicians k on k.id=x.technician and k.is_active
  join platform_private.technician_applications ap on ap.tenant_id=$1 and ap.technician_id=k.id and ap.status='approved'
  join platform_private.technician_routes r on r.tenant_id=ap.tenant_id and r.config->>'enabled'='true' and r.envelope is not null
  left join lateral (
   select jsonb_agg(y.name order by y.created_at,y.id) names
   from (
    select left(i.service_title,100)||case when i.quantity>1 then ' ×'||i.quantity else '' end name,i.created_at,i.id
    from %1$I.booking_participant_items i join %1$I.booking_participants p on p.id=i.participant_id and p.booking_id=x.id
    where (p.id=x.participant or (x.participant is null and x.party_size=1 and p.position=1))
      and i.service_id is distinct from '00000000-0000-4000-8000-000000000010'::uuid
    union all
    select left(i.service_title,100)||case when i.quantity>1 then ' ×'||i.quantity else '' end,i.created_at,i.id
    from %1$I.booking_items i where x.party_size=1 and i.booking_id=x.id
      and i.service_id is distinct from '00000000-0000-4000-8000-000000000010'::uuid
      and not exists(select 1 from %1$I.booking_participant_items pi join %1$I.booking_participants bp on bp.id=pi.participant_id
        where bp.booking_id=x.id and bp.position=1
          and pi.service_id is distinct from '00000000-0000-4000-8000-000000000010'::uuid)
   ) y
  ) items on true
  where ap.line_user_id ~ '^U[0-9a-f]{32}$' and ap.login_channel_id=r.config->>'loginChannelId'
   and ap.proof_channel_id=r.messaging_channel_id and to_jsonb(ap.proof_revision)=r.config->'identityRevision'
 $read$,s) using p_tenant,p_booking,p_audit;
end $fn$;
revoke all on function platform_private.admin_technician_cancel_projection(uuid,uuid,bigint)
 from public,anon,authenticated,service_role;

-- A genuine management cancellation is an explicit command. A status UPDATE
-- is not provenance: the same LINE user may also cancel as a member.
create or replace function public.platform_admin_cancel_booking(
 p_tenant_id uuid,p_actor text,p_issued_at timestamptz,p_booking uuid,p_expected timestamptz,p_note text,p_grant_version integer
) returns uuid language plpgsql volatile security definer set search_path='' as $fn$
declare t platform_private.tenants; authorized boolean; effective jsonb;
begin
 if coalesce(p_actor,'') !~ '^U[0-9a-f]{32}$' or p_issued_at is null or not isfinite(p_issued_at)
    or p_issued_at>clock_timestamp()+interval '60 seconds'
 then raise exception 'ADMIN_REQUIRED'; end if;
 if p_booking is null or p_expected is null or not isfinite(p_expected) or length(coalesce(p_note,''))>500
 then raise exception 'BOOKING_CONFLICT'; end if;
 select * into t from platform_private.tenants where id=p_tenant_id for update;
 if t.id is null or t.status<>'active' or t.features->>'booking' is distinct from 'true'
    or t.runtime_schema is distinct from ('business_'||replace(t.id::text,'-',''))
    or (t.expires_at is not null and t.expires_at<=clock_timestamp())
    or p_issued_at<=coalesce(t.access_revoked_before,'-infinity')
 then raise exception 'BUSINESS_FORBIDDEN'; end if;
 if t.owner_line_user_id=p_actor then
   t:=platform_private.require_merchant_access(p_actor,t.id,p_issued_at);
   -- The tenant lock also serializes the owner and operator grant writers.
   -- NULL is authorized only for a genuine legacy owner with no grant row.
   if p_grant_version is distinct from (
     select g.version from platform_private.merchant_owner_permissions g
     where g.tenant_id=t.id and g.owner_line_user_id=p_actor
   ) then raise exception 'BUSINESS_FORBIDDEN'; end if;
   if not coalesce(platform_private.merchant_owner_permission_allows(p_actor,t.id,array['booking'],array['booking.edit']),false)
   then raise exception 'BUSINESS_FORBIDDEN'; end if;
 else
   effective:=public.platform_operator_authorization(p_actor,t.id,p_issued_at);
   if p_grant_version is null or effective->'_grantVersion' is distinct from to_jsonb(p_grant_version)
      or effective->'booking' is distinct from 'true'::jsonb
   then raise exception 'BUSINESS_FORBIDDEN'; end if;
   perform platform_private.require_operator_action(p_actor,t.id,p_issued_at,'booking.edit');
 end if;
 execute format('select true from %I.admins where line_user_id=$1 and status=''active'' and role=''admin'' for share',t.runtime_schema)
   into authorized using p_actor;
 if not coalesce(authorized,false) then raise exception 'ADMIN_REQUIRED'; end if;
 return platform_private.cancel_authorized_booking(t.id,t.runtime_schema,p_actor,p_booking,p_expected,p_note,false,null);
end $fn$;

create function public.platform_root_native_booking_cancel(
 p_slug text,p_session_hash text,p_booking uuid,p_expected timestamptz,p_note text
) returns jsonb language plpgsql volatile security definer set search_path='' as $fn$
declare access jsonb; t platform_private.tenants; cancelled_id uuid;
begin
 if p_booking is null or p_expected is null or not isfinite(p_expected) or length(coalesce(p_note,''))>500
 then raise exception 'BOOKING_CONFLICT'; end if;
 access:=public.platform_root_merchant_workbench_session(p_slug,'admin',p_session_hash);
 select * into strict t from platform_private.tenants where id=(access->>'tenantId')::uuid;
 if t.runtime_schema is distinct from ('business_'||replace(t.id::text,'-',''))
 then raise exception 'BUSINESS_FORBIDDEN'; end if;
 access:=platform_private.lock_root_native_workbench_session_target(p_slug,'admin',p_session_hash,t.id,t.runtime_schema);
 select * into strict t from platform_private.tenants where id=t.id;
 if (access->'settingsOnly')='true'::jsonb or t.features->'booking' is distinct from 'true'::jsonb
 then raise exception 'PLATFORM_FEATURE_DISABLED'; end if;
 cancelled_id:=platform_private.cancel_authorized_booking(t.id,t.runtime_schema,access->>'actor',p_booking,p_expected,p_note,true,
   (access->>'sessionExpiresAt')::timestamptz);
 return jsonb_build_object('booking',jsonb_build_object('bookingId',cancelled_id,'status','cancelled'));
end $fn$;
revoke all on function public.platform_root_native_booking_cancel(text,text,uuid,timestamptz,text) from public,anon,authenticated;
grant execute on function public.platform_root_native_booking_cancel(text,text,uuid,timestamptz,text) to service_role;

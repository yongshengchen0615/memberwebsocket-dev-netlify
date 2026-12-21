-- The only shared disabled-member writer. Entrypoints authorize their own
-- identity and verify the locked booking and member before invoking it.
create function platform_private.settle_disabled_member_booking(
 s text,bid uuid,expected timestamptz,actor text,note text,p_root boolean
) returns jsonb language plpgsql set search_path='' as $fn$
declare member uuid; already_settled boolean; affected integer;
begin
 execute format($state$
   select b.member_id from %1$I.bookings b join %1$I.members m on m.id=b.member_id
    where b.id=$1 and b.status='confirmed' and b.updated_at=$2
      and (b.cancellation_requested_at is null or b.cancellation_reviewed_at is not null)
      and m.status='disabled' and m.membership_status='active'
      and coalesce(b.service_recipient_member_id,b.member_id)=b.member_id
    for update of b,m
 $state$,s) into member using bid,expected;
 if member is null then raise exception 'BOOKING_DISABLED_MEMBER_STATE_CHANGED'; end if;
 execute format('select exists(select 1 from %I.booking_completion_settlements where booking_id=$1)',s)
   into already_settled using bid;
 if already_settled then raise exception 'BOOKING_COMPLETION_ALREADY_SETTLED'; end if;
 -- Use the same transactional reward-free state transitions as the existing
 -- merchant path; never re-enable an account or undo redeemed value.
 execute format($release$
   update %I.booking_benefit_selections
      set status='cancelled',result=jsonb_build_object('cancellationReason','member_account_disabled')
    where booking_id=$1 and status='pending'
 $release$,s) using bid;
 execute format($insert$
   insert into %I.booking_completion_settlements
    (booking_id,member_id,service_minutes,reward_details,completed_by,correction_context)
   values($1,$2,0,'[]',$3,jsonb_build_object('primaryTechnicianId',null,'rules','[]'::jsonb,'memberRewardsSkipped',true))
 $insert$,s) using bid,member,actor;
 execute format($complete$
   update %I.bookings set status='completed',completed_by=$2,completed_at=now(),admin_note=left(coalesce($3,''),500)
    where id=$1 and status='confirmed' and updated_at=$4
 $complete$,s) using bid,actor,note,expected;
 get diagnostics affected = row_count;
 if affected<>1 then raise exception 'BOOKING_CONFLICT'; end if;
 execute format($audit$
   insert into %1$I.audit_logs(audit_id,actor_line_user_id,actor_role,action,target_type,target_id,result,detail)
   values(%1$I.new_public_id('AUD'),$1,$3,'admin.booking.complete.disabled_member',
     'booking',$2,'success',jsonb_build_object('memberRewardsSkipped',true))
 $audit$,s) using actor,bid::text,case when p_root then 'platform-root' else 'admin' end;
 return jsonb_build_object('bookingId',bid,'serviceRecipientMemberId',member,'serviceMinutes',0,
   'rewards','[]'::jsonb,'redemptions','[]'::jsonb,'memberRewardsSkipped',true);
end $fn$;
revoke all on function platform_private.settle_disabled_member_booking(text,uuid,timestamptz,text,text,boolean)
 from public,anon,authenticated,service_role;

-- Preserve the old merchant authorization and explicit confirmation gate.
-- Change only the reward-free write underneath them, in tenant schemas.
create function platform_private.install_shared_disabled_member_settlement(s text)
returns void language plpgsql security definer set search_path='' as $install$
declare d text; first_at integer; last_at integer; replacement text; anchor constant text:=$marker$  end if;
  if v_member.id is null or v_member.membership_status is distinct from 'active'$marker$;
begin
 select pg_get_functiondef(format('%I.complete_booking_with_benefits_request(uuid,timestamptz,text,text)',s)::regprocedure)
 into strict d;
 replacement:=format('    return platform_private.settle_disabled_member_booking(%L,p_booking_id,p_expected_updated_at,p_actor,p_admin_note,false);',s);
 if length(d)-length(replace(d,replacement,''))=length(replacement) then return; end if;
 first_at:=strpos(d,'    -- A pending selection reserves value but has not spent it.');
 last_at:=strpos(d,anchor);
 if first_at=0 or last_at<=first_at
 then raise exception 'BOOKING_DISABLED_SETTLEMENT_INSTALL_CONTRACT'; end if;
 execute substr(d,1,first_at-1)||replacement||chr(10)||substr(d,last_at);
end $install$;
revoke all on function platform_private.install_shared_disabled_member_settlement(text)
 from public,anon,authenticated,service_role;

do $upgrade$
declare s text;
begin
 for s in select runtime_schema from platform_private.tenants where runtime_schema is not null order by runtime_schema loop
  perform platform_private.install_shared_disabled_member_settlement(s);
 end loop;
end $upgrade$;

alter function public.platform_provision_business(uuid) rename to platform_provision_before_shared_disabled_member_settlement;
revoke all on function public.platform_provision_before_shared_disabled_member_settlement(uuid)
 from public,anon,authenticated,service_role;
create function public.platform_provision_business(p_tenant_id uuid)
returns void language plpgsql security definer set search_path='' as $provision$
declare s text;
begin
 perform public.platform_provision_before_shared_disabled_member_settlement(p_tenant_id);
 select runtime_schema into strict s from platform_private.tenants where id=p_tenant_id;
 perform platform_private.install_shared_disabled_member_settlement(s);
end $provision$;
revoke all on function public.platform_provision_business(uuid) from public,anon,authenticated;
grant execute on function public.platform_provision_business(uuid) to service_role;

-- A native workbench settlement uses the root that owns the live handoff.
-- No caller-supplied actor, member, tenancy, ledger payload, or notification.
create function public.platform_root_native_booking_complete(
 p_slug text,p_session_hash text,p_booking uuid,p_expected timestamptz,p_note text,p_confirm_disabled boolean
) returns jsonb language plpgsql volatile security definer set search_path='' as $fn$
declare
 access jsonb; t platform_private.tenants; s text; a text; b record; member record; receipt record; is_disabled boolean;
 result jsonb; confirmation jsonb; receipt_id text:=''; has_receipt boolean; corrected_actor integer;
begin
 if p_booking is null or p_expected is null or not isfinite(p_expected)
    or length(coalesce(p_note,''))>500 or p_confirm_disabled is null
 then raise exception 'PLATFORM_INVALID_INPUT'; end if;
 access:=public.platform_root_merchant_workbench_session(p_slug,'admin',p_session_hash);
 select * into strict t from platform_private.tenants where id=(access->>'tenantId')::uuid;
 if t.runtime_schema is distinct from ('business_'||replace(t.id::text,'-',''))
 then raise exception 'BUSINESS_FORBIDDEN'; end if;
 perform pg_advisory_xact_lock(hashtextextended('booking-prices:'||t.runtime_schema,0));
 access:=platform_private.lock_root_native_workbench_session_target(p_slug,'admin',p_session_hash,t.id,t.runtime_schema);
 select * into strict t from platform_private.tenants where id=t.id;
 if (access->'settingsOnly')='true'::jsonb or t.features->'booking' is distinct from 'true'::jsonb
 then raise exception 'PLATFORM_FEATURE_DISABLED'; end if;
 s:=t.runtime_schema; a:=access->>'actor';
 -- Preserve pricing -> booking locking order used by the canonical writer.
 if to_regprocedure(format('%I.booking_price_context_time()',s)) is not null then
  execute format('select %I.booking_price_context_time()',s);
 end if;
 execute format('select member_id,status,updated_at,cancellation_requested_at,cancellation_reviewed_at,
   receipt_submission_id,request_id,service_recipient_member_id from %I.bookings where id=$1 for update',s) into b using p_booking;
 if (access->>'sessionExpiresAt')::timestamptz<=clock_timestamp()
 then raise exception 'WORKBENCH_SESSION_INVALID'; end if;
 -- The ordinary booking UI has no completion action for telephone
 -- registrations or standalone snapshot submissions.
 if b.member_id is null or b.receipt_submission_id is not null or left(b.request_id,6)='PHONE-'
 then raise exception 'BOOKING_NOT_FOUND'; end if;
 if b.status is distinct from 'confirmed' or b.updated_at is distinct from p_expected
 then raise exception 'BOOKING_CONFLICT'; end if;
 if b.cancellation_requested_at is not null and b.cancellation_reviewed_at is null
 then raise exception 'BOOKING_CANCELLATION_PENDING'; end if;
 execute format('select status,membership_status from %I.members where id=$1 for update',s)
   into member using b.member_id;
 is_disabled:=member.status is not distinct from 'disabled' and member.membership_status is not distinct from 'active'
   and coalesce(b.service_recipient_member_id,b.member_id)=b.member_id;
 if p_confirm_disabled and not is_disabled then raise exception 'BOOKING_DISABLED_MEMBER_STATE_CHANGED'; end if;
 if is_disabled and not p_confirm_disabled then raise exception 'BOOKING_DISABLED_MEMBER_CONFIRM_REQUIRED'; end if;
 if not is_disabled then
  perform platform_private.assert_technician_booking_settlement_features(s,p_booking,t.features);
 end if;
 execute format('select id,receipt_id,object_path from %I.booking_receipts where booking_id=$1
    and status=''awaiting_review'' order by created_at desc limit 1 for update',s) into receipt using p_booking;
 has_receipt:=receipt.id is not null;
 if is_disabled then
  result:=platform_private.settle_disabled_member_booking(s,p_booking,p_expected,a,p_note,true);
  if has_receipt then
   execute format('update %I.booking_receipts set status=''bound'',bound_at=now(),failure_reason='''',updated_at=now()
       where id=$1 and status=''awaiting_review''',s) using receipt.id;
   execute format($audit$
     insert into %1$I.audit_logs(audit_id,actor_line_user_id,actor_role,action,target_type,target_id,result,detail)
     values(%1$I.new_public_id('AUD'),$1,'platform-root','admin.booking.receipt.confirm','booking',$2,'success',
       jsonb_build_object('receiptId',$3::text,'objectPath',$4::text,'previousReceiptStatus','awaiting_review','nextReceiptStatus','bound'))
   $audit$,s) using a,p_booking::text,receipt.receipt_id,receipt.object_path;
   receipt_id:=receipt.receipt_id;
  end if;
 elsif has_receipt then
  execute format('select %I.admin_confirm_booking_receipt_request($1,$2,$3,$4)',s)
    into confirmation using p_booking,p_expected,a,coalesce(p_note,'');
  result:=confirmation->'settlement';
  receipt_id:=coalesce(confirmation->>'receiptId','');
  -- Canonical ordinary receipt confirmation still records ordinary admins.
  -- Reattribute only this root transaction's exact newly bound receipt audit.
  execute format($audit$
    update %I.audit_logs set actor_role='platform-root'
    where actor_line_user_id=$1 and actor_role='admin' and action='admin.booking.receipt.confirm'
      and target_type='booking' and target_id=$2 and result='success'
      and detail->>'receiptId'=$3 and created_at=transaction_timestamp()
  $audit$,s) using a,p_booking::text,receipt_id;
  get diagnostics corrected_actor=row_count;
  if corrected_actor<>1 then raise exception 'BOOKING_SETTLEMENT_CONTRACT'; end if;
 else
  execute format('select %I.complete_booking_with_benefits_request($1,$2,$3,$4)',s)
    into result using p_booking,p_expected,a,coalesce(p_note,'');
 end if;
 if jsonb_typeof(result) is distinct from 'object' or result->>'bookingId' is distinct from p_booking::text
 then raise exception 'BOOKING_SETTLEMENT_CONTRACT'; end if;
 -- The outer transaction rolls back unexpected effects (including the
 -- ordinary booking outbox) if a newly loaded rule requires a disabled grant.
 if (t.features->'membership' is distinct from 'true'::jsonb and coalesce((result->>'serviceMinutes')::integer,0)>0)
  or (t.features->'points' is distinct from 'true'::jsonb and jsonb_array_length(coalesce(result->'rewards','[]'::jsonb))>0)
  or ((t.features->'calendar' is distinct from 'true'::jsonb or t.features->'points' is distinct from 'true'::jsonb)
    and jsonb_array_length(coalesce(result->'calendarBonusDetails','[]'::jsonb))>0)
  or exists(select 1 from jsonb_array_elements(coalesce(result->'redemptions','[]'::jsonb)) r
    where case r->>'kind' when 'points' then t.features->'points' is distinct from 'true'::jsonb
      when 'event' then t.features->'events' is distinct from 'true'::jsonb
      when 'calendar' then t.features->'calendar' is distinct from 'true'::jsonb else false end)
 then raise exception 'FEATURE_DISABLED'; end if;
 if (access->>'sessionExpiresAt')::timestamptz<=clock_timestamp()
 then raise exception 'WORKBENCH_SESSION_INVALID'; end if;
 insert into platform_private.audit_events(actor,tenant_id,action,detail)
 values(a,t.id,'ROOT_BOOKING_COMPLETED',jsonb_build_object('bookingId',p_booking,'receiptBound',receipt_id<>''));
 return jsonb_build_object('booking',jsonb_build_object('bookingId',p_booking,'status','completed'),
  'settlement',result,'receiptId',receipt_id);
end $fn$;
revoke all on function public.platform_root_native_booking_complete(text,text,uuid,timestamptz,text,boolean)
 from public,anon,authenticated;
grant execute on function public.platform_root_native_booking_complete(text,text,uuid,timestamptz,text,boolean)
 to service_role;

-- Load a single booking's stored price/service snapshots only when the
-- selected workbench opens the shared review; keep the date list compact.
create function public.platform_root_native_booking_completion_preview(
 p_slug text,p_session_hash text,p_booking uuid,p_expected timestamptz
) returns jsonb language plpgsql volatile security definer set search_path='' as $fn$
declare access jsonb; again jsonb; t platform_private.tenants; payload jsonb;
begin
 if p_booking is null or p_expected is null or not isfinite(p_expected)
 then raise exception 'PLATFORM_INVALID_INPUT'; end if;
 access:=public.platform_root_merchant_workbench_session(p_slug,'admin',p_session_hash);
 select * into strict t from platform_private.tenants where id=(access->>'tenantId')::uuid;
 if t.runtime_schema is distinct from ('business_'||replace(t.id::text,'-',''))
 then raise exception 'BUSINESS_FORBIDDEN'; end if;
 if (access->'settingsOnly')='true'::jsonb or t.features->'booking' is distinct from 'true'::jsonb
 then raise exception 'PLATFORM_FEATURE_DISABLED'; end if;
 execute format($preview$
   select jsonb_build_object('booking',jsonb_build_object('bookingId',b.id,'status',b.status,
    'updatedAt',b.updated_at,'bookingDate',b.booking_date,'startTime',left(b.start_time::text,5),
    'endTime',left(b.end_time::text,5),'totalDurationMinutes',b.total_duration_minutes,
    'memberDisplayName',m.display_name,'memberCode',m.member_code,'memberNote',b.member_note,
    'adminNote',b.admin_note,'contactSource',b.contact_source,
    'contactSurname',coalesce(nullif(b.contact_surname,''),case when b.contact_source='member' then m.surname end,''),
    'contactSalutation',coalesce(nullif(b.contact_salutation,''),case when b.contact_source='member' then m.salutation end,''),
    'contactPhone',coalesce(nullif(b.contact_phone,''),case when b.contact_source='member' then m.phone end,''),
    'cancellationRequestedAt',b.cancellation_requested_at,'cancellationReviewedAt',b.cancellation_reviewed_at,
    'items',coalesce((select jsonb_agg(jsonb_build_object('serviceId',bi.service_id,'serviceTitle',bi.service_title,
       'unitDurationMinutes',bi.unit_duration_minutes,'unitPriceAmount',bi.unit_price_amount,'quantity',bi.quantity,
       'serviceType',bi.service_type,'countsTowardMembership',bi.counts_toward_membership) order by bi.created_at,bi.id)
       from %1$I.booking_items bi where bi.booking_id=b.id),'[]'::jsonb),
    'benefits',coalesce((select jsonb_agg(jsonb_build_object('kind',x.benefit_kind,'title',x.title_snapshot,'status',x.status)
        order by x.selected_at,x.id) from %1$I.booking_benefit_selections x where x.booking_id=b.id
        and x.status='pending' and ((x.benefit_kind='points' and $2->'points'='true'::jsonb)
          or (x.benefit_kind='event' and $2->'events'='true'::jsonb))),'[]'::jsonb)),
    'group',jsonb_build_object('partySize',b.party_size,'serviceRecipientName',coalesce(recipient.display_name,m.display_name),
      'serviceRecipientMemberCode',case when recipient.id<>m.id then recipient.member_code end,
      'participants',coalesce((select jsonb_agg(jsonb_build_object(
       'position',p.position,'gender',p.gender,'memberNote',p.member_note,'technicianId',p.technician_id,
       'isPrimaryTechnician',p.technician_id is not null and p.technician_id=settings.primary_technician_id,
       'technicianName',coalesce(tech.name,'現場安排'),
       'items',coalesce((select jsonb_agg(jsonb_build_object('serviceId',i.service_id,'serviceTitle',i.service_title,
        'unitDurationMinutes',i.unit_duration_minutes,'unitPriceAmount',i.unit_price_amount,'quantity',i.quantity) order by i.created_at,i.id)
        from %1$I.booking_participant_items i where i.participant_id=p.id
        and i.service_id<>'00000000-0000-4000-8000-000000000010'),'[]'::jsonb))
       order by p.position) from %1$I.booking_participants p left join %1$I.booking_technicians tech on tech.id=p.technician_id
       where p.booking_id=b.id),'[]'::jsonb)))
   from %1$I.bookings b join %1$I.members m on m.id=b.member_id
   left join %1$I.members recipient on recipient.id=b.service_recipient_member_id
   left join %1$I.booking_settings settings on settings.id=1
   where b.id=$1 and b.receipt_submission_id is null and left(b.request_id,6)<>'PHONE-'
 $preview$,t.runtime_schema) into payload using p_booking,t.features;
 again:=public.platform_root_merchant_workbench_session(p_slug,'admin',p_session_hash);
 if (again->>'sessionExpiresAt')::timestamptz<=clock_timestamp()
  or again->>'tenantId' is distinct from access->>'tenantId'
  or again->>'actor' is distinct from access->>'actor'
 then raise exception 'WORKBENCH_SESSION_INVALID'; end if;
 if again->'features' is distinct from access->'features' or (again->'settingsOnly')='true'::jsonb
 then raise exception 'PLATFORM_FEATURE_DISABLED'; end if;
 if payload is null then raise exception 'BOOKING_NOT_FOUND'; end if;
 if (payload#>>'{booking,updatedAt}')::timestamptz is distinct from p_expected
    or payload#>>'{booking,status}' is distinct from 'confirmed' then raise exception 'BOOKING_CONFLICT'; end if;
 if payload#>>'{booking,cancellationRequestedAt}' is not null and payload#>>'{booking,cancellationReviewedAt}' is null
 then raise exception 'BOOKING_CANCELLATION_PENDING'; end if;
 return payload;
end $fn$;
revoke all on function public.platform_root_native_booking_completion_preview(text,text,uuid,timestamptz)
 from public,anon,authenticated;
grant execute on function public.platform_root_native_booking_completion_preview(text,text,uuid,timestamptz)
 to service_role;
notify pgrst,'reload schema';

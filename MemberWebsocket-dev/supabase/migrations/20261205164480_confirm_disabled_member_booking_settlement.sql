-- An already confirmed booking may be closed by its merchant admin after
-- explicit acknowledgment. An account disabled for member use stays disabled.
create function platform_private.install_disabled_member_booking_settlement(s text)
returns void language plpgsql security definer set search_path='' as $installer$
declare target regprocedure; d text; old_guard text; next_guard text;
begin
 target:=format('%I.complete_booking_with_benefits_request(uuid,timestamptz,text,text)',s)::regprocedure;
 select pg_get_functiondef(target) into strict d;
 old_guard:=$anchor$  if not found
     or v_member.membership_status <> 'active'
     or v_member.status <> 'active' then
    raise exception 'MEMBERSHIP_REQUIRED';
  end if;$anchor$;
 if position(old_guard in d)=0 then raise exception 'BOOKING_DISABLED_SETTLEMENT_INSTALL_CONTRACT'; end if;
 next_guard:=format($guard$
  if v_member.status='disabled' and v_member.membership_status='active'
      and coalesce(v_booking.service_recipient_member_id,v_booking.member_id)=v_booking.member_id then
    -- This exception is consumed only by the existing admin completion modal.
    if not exists(select 1 from %1$I.admins
                  where line_user_id=p_actor and role='admin' and status='active') then
      raise exception 'MEMBERSHIP_REQUIRED';
    end if;
    if coalesce(current_setting('app.confirm_disabled_booking_completion',true),'')<>p_booking_id::text then
      raise exception 'BOOKING_DISABLED_MEMBER_CONFIRM_REQUIRED';
    end if;
    if exists(select 1 from %1$I.booking_completion_settlements where booking_id=p_booking_id) then
      raise exception 'BOOKING_COMPLETION_ALREADY_SETTLED';
    end if;
    -- A pending selection reserves value but has not spent it. Release it;
    -- preserve past redemptions rather than silently undoing them.
    update %1$I.booking_benefit_selections
       set status='cancelled',result=jsonb_build_object('cancellationReason','member_account_disabled')
     where booking_id=p_booking_id and status='pending';
    -- A non-null empty reward context also keeps later item corrections
    -- from inferring a primary technician or adding points/service time.
    insert into %1$I.booking_completion_settlements
      (booking_id,member_id,service_minutes,reward_details,completed_by,correction_context)
    values (p_booking_id,v_booking.member_id,0,'[]',p_actor,
            jsonb_build_object('primaryTechnicianId',null,'rules','[]'::jsonb,'memberRewardsSkipped',true));
    update %1$I.bookings
       set status='completed', completed_by=p_actor, completed_at=now(),
           admin_note=left(coalesce(p_admin_note,''),500)
     where id=p_booking_id and status='confirmed' and updated_at=p_expected_updated_at;
    if not found then raise exception 'BOOKING_CONFLICT'; end if;
    insert into %1$I.audit_logs(audit_id,actor_line_user_id,actor_role,action,target_type,target_id,result,detail)
    values (%1$I.new_public_id('AUD'),p_actor,'admin','admin.booking.complete.disabled_member',
            'booking',p_booking_id::text,'success',jsonb_build_object('memberRewardsSkipped',true));
    return jsonb_build_object('bookingId',p_booking_id,'serviceRecipientMemberId',v_booking.member_id,
           'serviceMinutes',0,'rewards','[]'::jsonb,'redemptions','[]'::jsonb,'memberRewardsSkipped',true);
  end if;
  if v_member.id is null or v_member.membership_status is distinct from 'active'
     or v_member.status is distinct from 'active' then
    raise exception 'MEMBERSHIP_REQUIRED';
  end if;$guard$,s);
 execute replace(d,old_guard,next_guard);

 execute format($rpc$
 create function %1$I.admin_confirm_disabled_booking_completion(
   p_booking_id uuid,p_expected_updated_at timestamptz,p_actor text,p_admin_note text)
 returns jsonb language plpgsql security definer set search_path='' as $body$
 declare b %1$I.bookings; m record; result jsonb; prior text;
 begin
   -- Match normal completion's price -> booking -> member order. Keep the
   -- receipt and settlement in the same transaction when one is pending.
   if to_regprocedure('%1$I.booking_price_context_time()') is not null then
     perform %1$I.booking_price_context_time();
   end if;
   if not exists(select 1 from %1$I.admins
                 where line_user_id=p_actor and role='admin' and status='active' for share) then
     raise exception 'ADMIN_REQUIRED';
   end if;
   select * into b from %1$I.bookings where id=p_booking_id for update;
   if not found then raise exception 'BOOKING_NOT_FOUND'; end if;
   if b.updated_at is distinct from p_expected_updated_at then raise exception 'BOOKING_CONFLICT'; end if;
   if b.status<>'confirmed' then raise exception 'INVALID_BOOKING_TRANSITION'; end if;
   if b.cancellation_requested_at is not null and b.cancellation_reviewed_at is null then
     raise exception 'BOOKING_CANCELLATION_PENDING';
   end if;
   select status,membership_status into m from %1$I.members where id=b.member_id for update;
   if not found or m.status is distinct from 'disabled' or m.membership_status is distinct from 'active'
      or coalesce(b.service_recipient_member_id,b.member_id)<>b.member_id then
     raise exception 'BOOKING_DISABLED_MEMBER_STATE_CHANGED';
   end if;
   prior:=coalesce(current_setting('app.confirm_disabled_booking_completion',true),'');
   perform set_config('app.confirm_disabled_booking_completion',p_booking_id::text,true);
   if exists(select 1 from %1$I.booking_receipts where booking_id=p_booking_id and status='awaiting_review') then
     result:=%1$I.admin_confirm_booking_receipt_request(p_booking_id,p_expected_updated_at,p_actor,p_admin_note);
   else
     result:=jsonb_build_object('settlement',
        %1$I.complete_booking_with_benefits_request(p_booking_id,p_expected_updated_at,p_actor,p_admin_note));
   end if;
   perform set_config('app.confirm_disabled_booking_completion',prior,true);
   if result #> '{settlement,memberRewardsSkipped}' is distinct from 'true'::jsonb then
     raise exception 'BOOKING_DISABLED_SETTLEMENT_CONTRACT';
   end if;
   return result;
 end $body$;
 revoke all on function %1$I.admin_confirm_disabled_booking_completion(uuid,timestamptz,text,text)
   from public,anon,authenticated;
 grant execute on function %1$I.admin_confirm_disabled_booking_completion(uuid,timestamptz,text,text) to service_role;
 $rpc$,s);
end $installer$;
revoke all on function platform_private.install_disabled_member_booking_settlement(text)
 from public,anon,authenticated,service_role;

do $upgrade$
declare s text;
begin
 perform platform_private.install_disabled_member_booking_settlement('public');
 for s in select runtime_schema from platform_private.tenants
          where runtime_schema is not null order by runtime_schema loop
   perform platform_private.install_disabled_member_booking_settlement(s);
 end loop;
end $upgrade$;

alter function public.platform_provision_business(uuid) rename to platform_provision_before_disabled_booking_settlement;
revoke all on function public.platform_provision_before_disabled_booking_settlement(uuid)
 from public,anon,authenticated,service_role;
create function public.platform_provision_business(p_tenant_id uuid)
returns void language plpgsql security definer set search_path='' as $provision$
declare s text;
begin
 perform public.platform_provision_before_disabled_booking_settlement(p_tenant_id);
 select runtime_schema into strict s from platform_private.tenants where id=p_tenant_id;
 perform platform_private.install_disabled_member_booking_settlement(s);
end $provision$;
revoke all on function public.platform_provision_business(uuid) from public,anon,authenticated;
grant execute on function public.platform_provision_business(uuid) to service_role;
notify pgrst,'reload schema';

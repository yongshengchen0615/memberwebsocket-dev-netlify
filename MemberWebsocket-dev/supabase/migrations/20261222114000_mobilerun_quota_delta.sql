-- TEST-only quota adjustments. Existing unlimited rows lost their prior finite
-- balance under the legacy set(0) contract. Reconstruct only currently held
-- obligations; no unheld allowance can be inferred from that legacy state.
alter table platform_private.mobilerun_merchant_quotas
 drop constraint mobilerun_merchant_quotas_check,
 drop constraint mobilerun_merchant_quotas_check1;
update platform_private.mobilerun_merchant_quotas set remaining=reserved,revision=gen_random_uuid()
 where unlimited and remaining<reserved;
alter table platform_private.mobilerun_merchant_quotas
 add constraint mobilerun_merchant_quotas_coverage_check check(remaining>=reserved);
alter table platform_private.mobilerun_merchant_quota_changes
 drop constraint mobilerun_merchant_quota_changes_action_check,
 add constraint mobilerun_merchant_quota_changes_action_check
 check(action in ('set','topup','increase','decrease','unlimited-on','unlimited-off'));

-- A reservation remains chargeable after switching to unlimited. Jobs admitted
-- while unlimited carry no reservation and do not alter a retained balance.
create or replace function platform_private.mobilerun_quota_settle()
returns trigger language plpgsql set search_path='' as $$
declare charge boolean;
begin
 if old.quota_state is distinct from 'reserved' then return new;end if;
 if new.status='sent' then charge:=true;
 elsif new.status='cancelled' or (new.status='review' and new.failure_reason in
   ('chat_not_found','chat_ambiguous','login_required','contact_authorization_missing','route_revoked')) then charge:=false;
 else return new;end if;
 update platform_private.mobilerun_merchant_quotas q
  set reserved=q.reserved-1,remaining=q.remaining-case when charge then 1 else 0 end,
   revision=gen_random_uuid()
  where q.tenant_id=old.tenant_id and q.reserved>0;
 if not found then raise exception 'RELAY_QUOTA_RESERVATION_MISSING';end if;
 new.quota_state:=case when charge then 'charged' else 'released' end;
 return new;
end $$;

create or replace function public.platform_mobilerun_quota_settings(
 p_actor text,p_tenant uuid,p_action text,p_value integer,p_expected_revision uuid
) returns jsonb language plpgsql security definer set search_path='' as $$
declare q platform_private.mobilerun_merchant_quotas%rowtype; old_value jsonb; new_value jsonb; pending uuid[];
begin
 perform platform_private.mobilerun_require_platform_root(p_actor);
 if p_tenant is null or not exists(select 1 from platform_private.tenants where id=p_tenant)
 then raise exception 'PLATFORM_TENANT_NOT_FOUND';end if;
 if p_action='read' then return platform_private.mobilerun_quota_view(p_tenant);end if;
 if p_action is null or p_action not in ('increase','decrease','unlimited-on','unlimited-off') or p_value is null
  or (p_action in ('increase','decrease') and p_value<=0)
  or (p_action in ('unlimited-on','unlimited-off') and p_value<>0) then raise exception 'RELAY_QUOTA_INVALID';end if;
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 perform 1 from platform_private.mobilerun_booking_relay_lanes where tenant_id=p_tenant for update;
 insert into platform_private.mobilerun_merchant_quotas(tenant_id) values(p_tenant) on conflict do nothing;
 select * into strict q from platform_private.mobilerun_merchant_quotas where tenant_id=p_tenant for update;
 if q.revision is distinct from p_expected_revision then raise exception 'RELAY_CONFIG_CONFLICT';end if;
 old_value:=platform_private.mobilerun_quota_view(p_tenant)||jsonb_build_object('retainedRemaining',q.remaining);
 if p_action='increase' then
  if q.unlimited or q.remaining::bigint+p_value::bigint>2147483647 then raise exception 'RELAY_QUOTA_INVALID';end if;
  update platform_private.mobilerun_merchant_quotas set remaining=remaining+p_value,revision=gen_random_uuid() where tenant_id=p_tenant;
 elsif p_action='decrease' then
  if q.unlimited then raise exception 'RELAY_QUOTA_INVALID';end if;
  if p_value>q.remaining-q.reserved then raise exception 'RELAY_QUOTA_BELOW_RESERVED';end if;
  update platform_private.mobilerun_merchant_quotas set remaining=remaining-p_value,revision=gen_random_uuid() where tenant_id=p_tenant;
 else
  if q.unlimited=(p_action='unlimited-on') then raise exception 'RELAY_QUOTA_INVALID';end if;
  update platform_private.mobilerun_merchant_quotas set unlimited=(p_action='unlimited-on'),revision=gen_random_uuid() where tenant_id=p_tenant;
  if p_action='unlimited-off' then
   -- Only current unfinished jobs ever qualify for an explicit newly finite limit.
   -- In-flight jobs take precedence; group queued jobs by event, then room position.
   select array_agg(id order by active desc,event_created,booking_id,event_kind,position,id) into pending from (
    select j.id,j.status in ('submitting','running') as active,j.booking_id,j.event_kind,
     min(j.created_at) over(partition by j.booking_id,j.event_kind) as event_created,coalesce(d.position,1) as position
    from platform_private.mobilerun_booking_relay_jobs j
    left join platform_private.mobilerun_destination_bindings d on d.id=j.destination_id
    where j.tenant_id=p_tenant and j.quota_state is null and j.status in ('queued','submitting','running')
   ) candidates;
   perform platform_private.mobilerun_quota_reserve(p_tenant,pending);
  end if;
 end if;
 new_value:=platform_private.mobilerun_quota_view(p_tenant);
 insert into platform_private.mobilerun_merchant_quota_changes(tenant_id,actor,action,amount,before_value,after_value)
 values(p_tenant,p_actor,p_action,p_value,old_value,new_value||jsonb_build_object('retainedRemaining',
  (select remaining from platform_private.mobilerun_merchant_quotas where tenant_id=p_tenant)));
 return new_value;
end $$;

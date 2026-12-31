-- #513 TEST only. Retire the automatic reader, desk and supervised approval.
-- Never delete devices, original receipts, messages, bookings or prior outcomes.
-- The ordinary dispatcher, dispatcher secret, device ownership checks and the
-- existing front-desk transaction are deliberately retained.
do $guard$
begin
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 perform 1 from platform_private.mobilerun_llm_hourly_policy where singleton for update;
 perform 1 from platform_private.mobilerun_desk_runtime where singleton for update;
 if exists(select 1 from platform_private.mobilerun_desk_runtime
            where phase<>'off' or lease_until>clock_timestamp() or active is not null)
 or exists(select 1 from platform_private.mobilerun_desk_batches where status<>'closed')
 or exists(select 1 from platform_private.mobilerun_reply_scans where status in ('submitting','running'))
 or exists(select 1 from platform_private.mobilerun_llm_backend_scans
            where status not in ('completed','discarded') and expires_at>clock_timestamp())
 or exists(select 1 from platform_private.mobilerun_llm_hourly_policy where cycle_until>clock_timestamp())
 then raise exception 'LINE513_WAIT_FOR_IDLE';end if;
 update platform_private.mobilerun_llm_hourly_policy
 set enabled=false,revision=gen_random_uuid(),next_due_at=null,
     cycle_tenant=null,cycle_device=null,cycle_until=null,reader_cycle=null,reader_revision=null,
     desk_cycle=null,desk_revision=null,deferred_tenant=null,deferred_revision=null,deferred_slot=null,deferred_until=null
 where singleton;
end $guard$;

-- Remove only obsolete trigger branches. Abort on any version mismatch;
-- do not replace underlying maintenance, webhook validation or stop guards.
do $patch$
declare f regprocedure; d text; needle text; replacement text;
begin
 for f,needle,replacement in values
 ('platform_private.mobilerun_relay_tick_when_needed()'::regprocedure,
  $old$perform platform_private.mobilerun_llm_note_busy_slot(clock_timestamp()); if public.mobilerun_relay_next_tenant() is null and platform_private.mobilerun_llm_hourly_due(null,false) is null and not platform_private.mobilerun_desk_pending() then if not platform_private.mobilerun_llm_diagnostic_dispatch_once(null) then if not platform_private.mobilerun_llm_diagnostic_activation_handoff_once(null,'2026-12-29T00:01:40Z'::timestamptz,'2026-12-29T00:02:12.301Z'::timestamptz) then return;end if;end if;end if;$old$,
  'if public.mobilerun_relay_next_tenant() is null then return;end if;'),
 ('public.mobilerun_relay_webhook_wake_device(uuid,boolean)'::regprocedure,
  ' or (p_ready is true and platform_private.mobilerun_llm_hourly_due(null,true) is not null)',''),
 ('platform_private.mobilerun_relay_reserve_stop(uuid,uuid)'::regprocedure,
  'if platform_private.mobilerun_desk_wait_for_receipt() then return false;end if;',''),
 ('public.mobilerun_relay_stop_after_receipt(uuid,uuid,uuid)'::regprocedure,
  'if platform_private.mobilerun_desk_wait_for_receipt() then return false;end if;','')
 loop
  d:=pg_get_functiondef(f);
  if length(d)-length(replace(d,needle,''))<>length(needle) then raise exception 'LINE513_RELAY_DRIFT: %',f;end if;
  execute replace(d,needle,replacement);
 end loop;
end $patch$;

create or replace function public.mobilerun_relay_next_tenant()
returns uuid language plpgsql security definer set search_path='' as $$
begin
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 return platform_private.mobilerun_relay_next_tenant_normal();
end $$;
create or replace function public.mobilerun_relay_next_work()
returns jsonb language plpgsql security definer set search_path='' as $$
declare tenant uuid;
begin
 tenant:=public.mobilerun_relay_next_tenant();
 if tenant is null then return null;end if;
 return jsonb_build_object('tenantId',tenant,'replyRelevant',false);
end $$;

create or replace function public.mobilerun_relay_webhook_wake_task(p_task text)
returns boolean language plpgsql security definer set search_path='' as $$
begin
 if p_task is null or p_task !~ '^[a-zA-Z0-9-]{1,100}$' then return false;end if;
 perform pg_catalog.pg_advisory_xact_lock(1936588913,1);
 update platform_private.mobilerun_booking_relay_jobs
 set webhook_seen=true where provider_task_id=p_task and status='running' and not webhook_seen;
 return found;
end $$;

create or replace function public.platform_mobilerun_delivery_controls(p_actor text,p_tenant uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare quota jsonb;
begin
 quota:=public.platform_mobilerun_quota_settings(p_actor,p_tenant,'read',null,null);
 return jsonb_build_object('quota',quota,'forceAllRooms',platform_private.mobilerun_force_room_view(p_tenant));
end $$;
revoke all on function public.mobilerun_relay_next_tenant(), public.mobilerun_relay_next_work(),
 public.mobilerun_relay_webhook_wake_task(text), public.platform_mobilerun_delivery_controls(text,uuid)
 from public,anon,authenticated;
grant execute on function public.mobilerun_relay_next_tenant(), public.mobilerun_relay_next_work(),
 public.mobilerun_relay_webhook_wake_task(text), public.platform_mobilerun_delivery_controls(text,uuid)
 to service_role;

-- Preserve archived definitions for audit/rollback but close all old public
-- service paths. The three ordinary lease actions in mobilerun_reply_worker
-- were already fenced by 20261226010300 and remain necessary for Phone 1.
do $retire$
declare f regprocedure;
begin
 for f in select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid=p.pronamespace
 where n.nspname='public' and p.prokind='f' and p.proname in (
  'mobilerun_desk_worker','platform_mobilerun_desk_settings','platform_frontdesk_visit_pending',
  'mobilerun_llm_diagnostic_worker','mobilerun_llm_hourly_next_work','mobilerun_llm_hourly_worker',
  'mobilerun_llm_recovery_worker','mobilerun_llm_room_worker','mobilerun_llm_scan_wake_task',
  'mobilerun_llm_scan_worker','mobilerun_llm_source_worker','mobilerun_llm_terminal_witness',
  'mobilerun_llm_vision_source','platform_mobilerun_llm_hourly_settings','platform_mobilerun_llm_window_settings',
  'platform_mobilerun_llm_supervised_authorize','platform_mobilerun_llm_supervised_confirm',
  'mobilerun_oa_trial_begin','mobilerun_oa_trial_finish','mobilerun_oa_trial_jump','mobilerun_oa_trial_live',
  'mobilerun_relay_capture_permit')
 loop
  execute format('revoke execute on function %s from public,anon,authenticated,service_role',f);
 end loop;
end $retire$;

-- Preserve human code lookup and the original authenticated booking update.
-- No automatic batch association, device writeback or source of authority.
create or replace function public.platform_frontdesk_code_request(p_source uuid,p_actor text,p_channel_id text,p_issued_at timestamptz,
 p_slug text,p_action text,p_codes text[],p_scan uuid,p_body jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare tenant uuid:=p_source; lim integer; code text; bid uuid; v jsonb; row_data jsonb;
 rows jsonb:='[]'; merchant text;
begin
 if p_slug is not null then select id into tenant from platform_private.tenants where slug=p_slug;end if;
 if tenant is null then raise exception 'FRONTDESK_UNAVAILABLE';end if;
 if p_action is null or p_action not in ('bookings','booking.update')
  or coalesce(cardinality(p_codes),0)=0 or array_ndims(p_codes)<>1
  or exists(select 1 from unnest(p_codes) u where coalesce(u,'')!~'^[0-9a-f]{10}$')
  or (select count(distinct u) from unnest(p_codes) u)<>cardinality(p_codes)
  or (p_action='booking.update' and (cardinality(p_codes)<>1 or p_body->>'status' is distinct from 'confirmed'))
  or p_scan is not null then raise exception 'PLATFORM_INVALID_INPUT';end if;
 select t.name,coalesce(c.batch_limit,3) into strict merchant,lim from platform_private.tenants t
 left join platform_private.mobilerun_desk_settings c on c.tenant_id=t.id where t.id=tenant;
 foreach code in array p_codes loop
  bid:=platform_private.mobilerun_desk_lookup_id(tenant,code);
  if p_slug is null then
   v:=public.platform_frontdesk_request(p_source,p_actor,p_channel_id,p_issued_at,'bookings',jsonb_build_object('bookingId',coalesce(bid,gen_random_uuid())));
  else
   v:=public.platform_merchant_source_frontdesk_request(p_source,p_actor,p_channel_id,p_issued_at,p_slug,'bookings',jsonb_build_object('bookingId',coalesce(bid,gen_random_uuid())));
  end if;
  row_data:=v#>'{bookings,0}';
  -- Only a human lookup may include view-only matches. Unchanged
  -- transaction guards below still reject every non-pending write.
  if p_action='bookings' and bid is not null and jsonb_array_length(v->'bookings')=1
    and row_data->>'id'=bid::text and row_data->>'bookingCode'=code
    and row_data->>'status' in ('confirmed','cancelled','rejected','completed','no_show') then
   rows:=rows||jsonb_build_array(row_data||jsonb_build_object('codeReadOnly',true));
   continue;
  end if;
  if bid is null or jsonb_array_length(v->'bookings') is distinct from 1 or row_data->>'id' is distinct from bid::text
   or row_data->>'bookingCode' is distinct from code or row_data->>'status' is distinct from 'pending'
   or row_data->>'reviewKind' is distinct from 'new' or row_data->>'cancellationPending' is distinct from 'false'
   or row_data->>'editUnavailableReason' in ('started','cancellation') then
   if p_action='booking.update' then raise exception 'BOOKING_CONFLICT';end if;
   continue;
  end if;
  if p_action='bookings' then
   rows:=rows||jsonb_build_array(row_data);
   continue;
  end if;
  if p_body->>'bookingId' is distinct from bid::text or
     (p_body->>'expectedUpdatedAt')::timestamptz is distinct from (row_data->>'updatedAt')::timestamptz
   then raise exception 'BOOKING_CONFLICT';end if;
  if p_slug is null then
   v:=public.platform_frontdesk_request(p_source,p_actor,p_channel_id,p_issued_at,'booking.update',p_body);
  else
   v:=public.platform_merchant_source_frontdesk_request(p_source,p_actor,p_channel_id,p_issued_at,p_slug,'booking.update',p_body);
  end if;
  if v#>>'{booking,id}' is distinct from bid::text or v#>>'{booking,status}' is distinct from 'confirmed' or v->>'alreadyApplied'='true'
   then raise exception 'BOOKING_CONFLICT';end if;
  return v||jsonb_build_object('dispatchTenantId',tenant);
 end loop;
 if p_action<>'bookings' then raise exception 'BOOKING_CONFLICT';end if;
 if jsonb_array_length(rows)>lim then raise exception 'FRONTDESK_CODE_LIMIT';end if;
 return jsonb_build_object('bookings',rows,'limit',lim,'merchant',merchant);
end $$;
revoke all on function public.platform_frontdesk_code_request(uuid,text,text,timestamptz,text,text,text[],uuid,jsonb)
 from public,anon,authenticated,service_role;
grant execute on function public.platform_frontdesk_code_request(uuid,text,text,timestamptz,text,text,text[],uuid,jsonb) to service_role;

-- TEST-only root history projection: add confirmed time, without changing forwarding.
create or replace function public.platform_root_mobilerun_sent_rooms(p_slug text,p_session_hash text,p_bookings uuid[])
returns jsonb language plpgsql stable security definer set search_path='' as $fn$
declare scope jsonb; tenant uuid; route_epoch uuid; marker text; rooms jsonb; receipts jsonb;
begin
 scope:=public.platform_root_merchant_workbench_session(p_slug,'admin',p_session_hash);
 tenant:=(scope->>'tenantId')::uuid;
 if scope->>'business' is distinct from p_slug or scope->>'settingsOnly'='true' or
   scope#>>'{features,booking}' is distinct from 'true' then
  return jsonb_build_object('revision',null,'rooms','{}'::jsonb);
 end if;
 if p_bookings is null or cardinality(p_bookings)>200 or array_position(p_bookings,null) is not null then
  raise exception 'PLATFORM_INVALID_INPUT';
 end if;
 select mode.epoch into route_epoch
 from platform_private.mobilerun_route_modes mode
 join platform_private.mobilerun_booking_relay_lanes lane using(tenant_id)
 where mode.tenant_id=tenant and mode.mode='dedicated' and lane.enabled;
 -- Terminal successful writes have an updated_at and a stable unique ID; this
 -- indexed marker lets the existing native sync check invalidate room labels.
 select updated_at::text||':'||id::text into marker
 from platform_private.mobilerun_booking_relay_jobs
 where tenant_id=tenant and status='sent' and chat_name is not null and not acceptance_only
 order by updated_at desc,id desc limit 1;
 -- Historical receipt visibility is independent of the current forwarding switch.
 -- For an inactive route with no successful history there is still no marker,
 -- so the existing sync client need not fetch an empty detail batch.
 if route_epoch is null and marker is null then
  return jsonb_build_object('revision',null,'rooms','{}'::jsonb);
 end if;
 marker:=pg_catalog.md5(coalesce(route_epoch::text,'historical')||':'||coalesce(marker,'empty'));
 -- updated_at is stamped by the existing durable terminal 'sent' transition.
 -- A later retry cannot rewrite a terminal outcome. For duplicate historic
 -- room names retain the first confirmed successful receipt; never guess time.
 select coalesce(jsonb_object_agg(booking_id,event_rooms),'{}'::jsonb),
        coalesce(jsonb_object_agg(booking_id,event_receipts),'{}'::jsonb)
 into rooms,receipts
 from (
   select booking_id,jsonb_object_agg(event_kind,names) as event_rooms,
          jsonb_object_agg(event_kind,entries) as event_receipts from (
     select booking_id,event_kind,jsonb_agg(chat_name order by chat_name) as names,
            jsonb_agg(jsonb_build_object('name',chat_name,'sentAt',sent_at) order by chat_name) as entries
     from (
       select booking_id,event_kind,chat_name,min(updated_at) as sent_at
       from platform_private.mobilerun_booking_relay_jobs
       where tenant_id=tenant and booking_id=any(p_bookings) and status='sent'
         and chat_name is not null and not acceptance_only and event_kind in ('created','cancelled')
       group by booking_id,event_kind,chat_name
     ) per_room group by booking_id,event_kind
   ) sent group by booking_id
 ) grouped;
 -- Retain the exact original names contract for clients on the old assets.
 return jsonb_build_object('revision',marker,'rooms',rooms,'receipts',receipts);
end $fn$;
revoke all on function public.platform_root_mobilerun_sent_rooms(text,text,uuid[])
 from public,anon,authenticated,service_role;
grant execute on function public.platform_root_mobilerun_sent_rooms(text,text,uuid[]) to service_role;
notify pgrst,'reload schema';

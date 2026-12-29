-- TEST only: a root workbench can see actual successful destinations per booking.
-- Never include job payload, recipient identity, provider IDs or failed sends.
create index mobilerun_sent_rooms_by_booking on platform_private.mobilerun_booking_relay_jobs
 (tenant_id,booking_id,event_kind,chat_name) where status='sent' and chat_name is not null and not acceptance_only;
create index mobilerun_sent_rooms_revision on platform_private.mobilerun_booking_relay_jobs
 (tenant_id,updated_at desc,id desc) where status='sent' and chat_name is not null and not acceptance_only;

create function public.platform_root_mobilerun_sent_rooms(p_slug text,p_session_hash text,p_bookings uuid[])
returns jsonb language plpgsql stable security definer set search_path='' as $fn$
declare scope jsonb; tenant uuid; route_epoch uuid; marker text; rooms jsonb;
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
 if route_epoch is null then return jsonb_build_object('revision',null,'rooms','{}'::jsonb);end if;
 -- Terminal successful writes have an updated_at and a stable unique ID; this
 -- indexed marker lets the existing native sync check invalidate room labels.
 select updated_at::text||':'||id::text into marker
 from platform_private.mobilerun_booking_relay_jobs
 where tenant_id=tenant and status='sent' and chat_name is not null and not acceptance_only
 order by updated_at desc,id desc limit 1;
 marker:=pg_catalog.md5(route_epoch::text||':'||coalesce(marker,'empty'));
 select coalesce(jsonb_object_agg(booking_id,event_rooms),'{}'::jsonb) into rooms
 from (
   select booking_id,jsonb_object_agg(event_kind,names) as event_rooms from (
     select booking_id,event_kind,jsonb_agg(distinct chat_name order by chat_name) as names
     from platform_private.mobilerun_booking_relay_jobs
     where tenant_id=tenant and booking_id=any(p_bookings) and status='sent'
       and chat_name is not null and not acceptance_only and event_kind in ('created','cancelled')
     group by booking_id,event_kind
   ) sent group by booking_id
 ) grouped;
 return jsonb_build_object('revision',marker,'rooms',rooms);
end $fn$;
revoke all on function public.platform_root_mobilerun_sent_rooms(text,text,uuid[])
 from public,anon,authenticated,service_role;
grant execute on function public.platform_root_mobilerun_sent_rooms(text,text,uuid[]) to service_role;
notify pgrst,'reload schema';

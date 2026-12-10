-- An opt-in, non-interactive snapshot for an already authorized desk. Never
-- derive this from a technician's current filter, paged cards, or a public feed.
-- This service-only bridge must enter tenant-private schemas just as the
-- current frontdesk RPCs do; all three authorization gates run before the read.
create function public.platform_frontdesk_alert_snapshot(
 p_surface text,p_source uuid,p_slug text,p_actor text,p_channel_id text,
 p_issued_at timestamptz,p_booking_id uuid
) returns jsonb language plpgsql security definer set search_path='' as $fn$
declare t platform_private.tenants; target uuid; payload jsonb;
begin
 if p_actor is null or p_channel_id is null or p_issued_at is null then
  raise exception 'PLATFORM_INVALID_INPUT';
 end if;
 case p_surface
 when 'local' then
  if p_source is null or p_slug is not null then raise exception 'PLATFORM_INVALID_INPUT';end if;
  perform public.platform_frontdesk_request(p_source,p_actor,p_channel_id,p_issued_at,'sync.status','{}');
  select * into strict t from platform_private.tenants where id=p_source;
 when 'source','shared' then
  if (p_surface='source') is distinct from (p_source is not null) or
     coalesce(p_slug,'') !~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*$' or length(p_slug) not between 3 and 40
  then raise exception 'PLATFORM_INVALID_INPUT';end if;
  select id into target from platform_private.tenants where slug=p_slug;
  if not found then raise exception 'SHARED_FRONTDESK_STORE_FORBIDDEN';end if;
  if p_surface='source' then
   t:=platform_private.require_source_frontdesk_store(p_source,p_actor,p_channel_id,p_issued_at,target,'read');
  else
   t:=platform_private.require_shared_frontdesk_store(p_actor,p_channel_id,'https://access.line.me',p_issued_at,target,'read');
  end if;
 else raise exception 'PLATFORM_INVALID_INPUT';
 end case;
 if t.id is null or t.runtime_schema is distinct from ('business_'||replace(t.id::text,'-','')) then
  raise exception 'PLATFORM_INVALID_INPUT';
 end if;
 -- A too-large set is not authoritative and cannot dismiss a previous alert.
 -- A single-record LINE deep link never loads any other pending booking.
 execute format($snapshot$
  with pending as materialized (
   select b.id from %1$I.bookings b where b.status='pending'
    and (b.cancellation_requested_at is null or b.cancellation_reviewed_at is not null)
    and ($1::uuid is null or b.id=$1) limit 513
  ), classified as materialized (
   select id,platform_private.frontdesk_review_kind($2,id,'pending') kind from pending
  )
  select case when (select count(*) from pending)>512 then jsonb_build_object('complete',false,'rows','[]'::jsonb)
   else jsonb_build_object('complete',true,'rows',coalesce((
    select jsonb_agg(jsonb_build_object(
     'key',encode(sha256(convert_to($2::text||':'||p.id::text||coalesce(':'||edit.id::text,''),'UTF8')),'hex'),
     'kind',p.kind) order by p.id)
    from classified p left join lateral (
     select e.id from %1$I.booking_audit_events e
     where p.kind='modification' and e.actor_role='member' and e.action='BOOKING_UPDATED'
       and e.target_type='booking' and e.target_id=p.id::text and e.result='success'
     order by e.id desc limit 1
    ) edit on true
   ),'[]'::jsonb)) end
 $snapshot$,t.runtime_schema) into payload using p_booking_id,t.runtime_schema;
 -- The Edge adapter consumes this server-only topic and strips it from JSON.
 return payload||jsonb_build_object('topic','frontdesk-alert:'||
  encode(sha256(convert_to(t.runtime_schema,'UTF8')),'hex'));
end $fn$;
revoke all on function public.platform_frontdesk_alert_snapshot(text,uuid,text,text,text,timestamptz,uuid)
 from public,anon,authenticated;
grant execute on function public.platform_frontdesk_alert_snapshot(text,uuid,text,text,text,timestamptz,uuid)
 to service_role;
notify pgrst,'reload schema';

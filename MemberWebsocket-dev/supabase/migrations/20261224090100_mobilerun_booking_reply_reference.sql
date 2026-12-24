-- TEST only. An opaque booking correlation identifier, not an authorization
-- token. Only newly enqueued originals receive one. Never backfill history.
alter table platform_private.mobilerun_dispatch_events
 add column reply_reference uuid
 check(reply_reference is null or event_kind='created');
create unique index mobilerun_reply_reference_unique
 on platform_private.mobilerun_dispatch_events(reply_reference) where reply_reference is not null;
create function platform_private.mobilerun_assign_reply_reference()
returns trigger language plpgsql set search_path='' as $$
begin
 new.reply_reference:=case when new.event_kind='created' then pg_catalog.gen_random_uuid() else null end;
 return new;
end $$;
revoke all on function platform_private.mobilerun_assign_reply_reference() from public,anon,authenticated,service_role;
create trigger mobilerun_reply_reference_on_create
 before insert on platform_private.mobilerun_dispatch_events
 for each row execute function platform_private.mobilerun_assign_reply_reference();

-- Keep the existing tightly scoped contact/lease checks in a private helper.
-- Never use a reference supplied by event_payload or by the provider.
alter function public.mobilerun_relay_claimed_payload(uuid,uuid,uuid) set schema platform_private;
revoke all on function platform_private.mobilerun_relay_claimed_payload(uuid,uuid,uuid)
 from public,anon,authenticated,service_role;
create function public.mobilerun_relay_claimed_payload(p_tenant uuid,p_lease uuid,p_job uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare facts jsonb; ref uuid;
begin
 facts:=platform_private.mobilerun_relay_claimed_payload(p_tenant,p_lease,p_job);
 if facts is null then return null; end if;
 facts:=facts-'replyReference';
 select e.reply_reference into ref
 from platform_private.mobilerun_booking_relay_jobs j
 join platform_private.mobilerun_dispatch_events e
   on e.tenant_id=j.tenant_id and e.booking_id=j.booking_id and e.event_kind='created'
 where j.tenant_id=p_tenant and j.id=p_job and j.status='submitting';
 -- Historic originals must not acquire a reference merely because a later
 -- cancellation occurs. No new authorization or cross-shop lookup exists.
 return case when ref is null then facts else facts||jsonb_build_object('replyReference',ref) end;
end $$;
revoke all on function public.mobilerun_relay_claimed_payload(uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.mobilerun_relay_claimed_payload(uuid,uuid,uuid) to service_role;

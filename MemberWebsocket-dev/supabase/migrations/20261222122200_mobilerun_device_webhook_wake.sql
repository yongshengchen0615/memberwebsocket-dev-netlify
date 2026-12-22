-- TEST-only. Device state webhooks are untrusted state hints, never ownership
-- or delivery proof. The signed stable event ID is the only provider fact stored.
create table platform_private.mobilerun_device_webhook_receipts (
 event_id uuid primary key,
 received_at timestamptz not null default clock_timestamp()
);
create index mobilerun_device_webhook_receipts_expiry
 on platform_private.mobilerun_device_webhook_receipts(received_at);
alter table platform_private.mobilerun_device_webhook_receipts enable row level security;
revoke all on platform_private.mobilerun_device_webhook_receipts from public,anon,authenticated,service_role;

create function public.mobilerun_relay_webhook_wake_device(p_event uuid)
returns boolean language plpgsql security definer set search_path='' as $$
begin
 if p_event is null then return false;end if;
 -- Provider deliveries expire at 24h, and the Edge accepts only events/timestamps
 -- within 5min. Keep 25h for replay protection; no additional cleanup timer.
 delete from platform_private.mobilerun_device_webhook_receipts
 where received_at<clock_timestamp()-interval '25 hours';
 insert into platform_private.mobilerun_device_webhook_receipts(event_id) values(p_event)
 on conflict do nothing;
 if not found then return false;end if;
 -- Only reconcile an already managed phone; never use a device callback to
 -- initiate a new boot when all lanes are off. The normal shared scheduler
 -- still owns priority, revocation, active-task and lease checks.
 return exists(select 1 from platform_private.mobilerun_booking_relay_lanes
  where phase in ('starting','owned','stopping'))
  and public.mobilerun_relay_next_tenant() is not null;
end $$;
revoke all on function public.mobilerun_relay_webhook_wake_device(uuid) from public,anon,authenticated,service_role;
grant execute on function public.mobilerun_relay_webhook_wake_device(uuid) to service_role;
notify pgrst,'reload schema';

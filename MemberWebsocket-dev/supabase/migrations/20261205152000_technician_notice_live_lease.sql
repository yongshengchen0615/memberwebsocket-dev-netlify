-- Reauthorize the technician notice only while the current send lease is live.
-- Report an expired lease separately from revoked/superseded assignments so
-- the worker leaves the outbox row eligible for the next normal claim.
create or replace function public.platform_technician_booking_delivery(p_tenant_id uuid,p_id uuid,p_attempt integer)
returns jsonb language plpgsql security definer set search_path='' as $f$
declare s text;bid uuid;job_key text;job_recipient text;receiver record;credentials jsonb;lease_until timestamptz;
begin
 select t.runtime_schema into s from platform_private.tenants t where t.id=p_tenant_id;
 if s is null or s !~ '^business_[0-9a-f]{32}$' then return null;end if;
 execute format('select o.booking_id,o.event_key,o.recipient,o.next_attempt_at from %I.notice_outbox o
  where o.id=$1 and o.channel=''technician'' and o.status=''sending'' and o.attempt_count=$2',s)
 into bid,job_key,job_recipient,lease_until using p_id,p_attempt;
 -- next_attempt_at is the two-minute deadline while the row is sending.
 if bid is not null and (lease_until is null or lease_until<=clock_timestamp())
 then return jsonb_build_object('leaseExpired',true);end if;
 if bid is null then return null;end if;
 if coalesce(job_key,'') ~ '^frontdesk-edit:technician:[0-9]{1,18}:[a-f0-9]{32}$' then
  select x.recipient,x.card,x.messaging_id as messaging_channel_id,x.route_revision as revision
   into receiver from platform_private.frontdesk_edit_technician_cards(p_tenant_id,bid,split_part(job_key,':',3)::bigint) x
   where x.event_key=job_key and x.recipient=job_recipient;
 elsif coalesce(job_key,'') ~ '^technician-v2:(confirmed|cancelled):[0-9]{1,18}:[a-f0-9]{32}$' then
  select * into receiver from platform_private.technician_booking_card_projection(p_tenant_id,bid,
   split_part(job_key,':',2),split_part(job_key,':',3)) v where v.event_key=job_key and v.recipient=job_recipient;
 else
  -- Old unproven confirmations are never republished with identifying data.
  return null;
 end if;
 if lease_until<=clock_timestamp() then return jsonb_build_object('leaseExpired',true);end if;
 if not found then return null;end if;
 credentials:=public.platform_technician_credentials(p_tenant_id,receiver.messaging_channel_id,receiver.revision);
 if credentials->'envelope' is null then return null;end if;
 return jsonb_build_object('recipientId',receiver.recipient,'card',receiver.card,
   'envelope',credentials->'envelope','leaseUntil',lease_until);
end $f$;
notify pgrst,'reload schema';

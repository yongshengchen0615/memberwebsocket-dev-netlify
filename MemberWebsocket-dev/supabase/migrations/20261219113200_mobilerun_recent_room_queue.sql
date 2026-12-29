-- Recent device outcomes provide an ordering hint, never proof of chat identity.
create index mobilerun_relay_jobs_recent_terminal
 on platform_private.mobilerun_booking_relay_jobs(updated_at desc,id desc)
 where status in ('sent','review');

create or replace function platform_private.mobilerun_relay_claim(p_tenant uuid,p_lease uuid)
returns uuid language plpgsql set search_path='' as $$
declare
 oldest record;
 recent record;
 preferred uuid;
 claimed uuid;
 observed_at timestamptz:=clock_timestamp();
begin
 perform 1 from platform_private.mobilerun_booking_relay_lanes
 where tenant_id=p_tenant and enabled and phase='owned'
   and lease_id=p_lease and lease_until>clock_timestamp() for update;
 if not found then return null;end if;
 if exists(select 1 from platform_private.mobilerun_booking_relay_jobs j
   where j.tenant_id=p_tenant and j.status in ('submitting','running'))then return null;end if;

 select q.id,q.created_at into oldest from platform_private.mobilerun_booking_relay_jobs q
  where q.tenant_id=p_tenant and q.status='queued'
   and platform_private.mobilerun_queue_disposition(q) is null
  order by q.created_at,q.id limit 1;
 if not found then return null;end if;
 preferred:=oldest.id;

 -- Do not keep other rooms waiting under sustained same-room traffic.
 if oldest.created_at>observed_at-interval '4 minutes' then
  select j.tenant_id,j.status,j.provider_task_id is not null as has_task,
   j.destination_id,j.route_mode,j.route_epoch,j.updated_at into recent from platform_private.mobilerun_booking_relay_jobs j
   where j.status in ('sent','review') and j.updated_at>=observed_at-interval '45 seconds'
   order by j.updated_at desc,j.id desc limit 1;
  if found and recent.tenant_id=p_tenant and recent.status='sent'
   and recent.has_task and recent.destination_id is not null
   and recent.route_mode='dedicated' and recent.route_epoch is not null then
   select q.id into preferred from platform_private.mobilerun_booking_relay_jobs q
    where q.tenant_id=p_tenant and q.status='queued'
     and q.destination_id=recent.destination_id and q.route_epoch=recent.route_epoch
     and q.route_mode='dedicated' and q.created_at<=recent.updated_at
     and platform_private.mobilerun_queue_disposition(q) is null
    order by q.created_at,q.id limit 1;
   preferred:=coalesce(preferred,oldest.id);
  end if;
 end if;

 update platform_private.mobilerun_booking_relay_jobs j
 set status='submitting',updated_at=clock_timestamp()
 where j.id=preferred and j.tenant_id=p_tenant and j.status='queued'
  and platform_private.mobilerun_queue_disposition(j) is null
 returning j.id into claimed;
 return claimed;
end $$;

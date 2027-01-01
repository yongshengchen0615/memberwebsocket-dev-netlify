-- TEST #513. Only an actual due-slot reservation may warm the desk
-- before a verified reply. Do not create placeholder batches or codes.
alter table platform_private.mobilerun_llm_hourly_policy
 add column desk_cycle uuid,
 add column desk_revision uuid;

-- A non-null reader lease authorizes the two start checks. Once the
-- phone is owned the reader may rotate leases while looking for replies.
create function platform_private.mobilerun_desk_timer_live(p_reader uuid)
returns boolean language sql volatile set search_path='' as $$
 select exists(
  select 1 from platform_private.mobilerun_llm_hourly_policy p
  join platform_private.mobilerun_reply_runtime u on u.singleton and u.cycle_managed
   and u.cycle_tenant=p.cycle_tenant and u.phone_cycle=p.desk_cycle
  join platform_private.mobilerun_booking_relay_lanes l on l.tenant_id=p.cycle_tenant and l.enabled
  join platform_private.mobilerun_desk_settings c on c.tenant_id=l.tenant_id and c.revision=p.desk_revision
   and c.chat_name is not null and c.menu_label is not null
  join platform_private.tenants t on t.id=l.tenant_id and t.status='active' and t.features->>'booking'='true'
   and (t.expires_at is null or t.expires_at>clock_timestamp())
  where p.singleton and p.enabled and p.cycle_until>clock_timestamp()
   and p.cycle_device='aa76b478-5d29-4ef0-81da-f5a2ec2f5dc2'
   and l.phase in ('starting','owned') and t.module_line#>>'{booking,frontdesk,enabled}'='true'
   and exists(select 1 from platform_private.frontdesk_staff f where f.tenant_id=t.id
    and f.login_channel_id=t.module_line#>>'{booking,frontdesk,loginChannelId}'
    and f.status='approved' and f.permission_mode='review' and f.oa_verified_at is not null)
   and (p_reader is null or (l.phase='starting' and l.lease_id=p_reader and l.lease_until>clock_timestamp()
    and platform_private.mobilerun_llm_boot_candidate(p.cycle_device,l.tenant_id)=l.tenant_id))
 )
$$;
revoke all on function platform_private.mobilerun_desk_timer_live(uuid) from public,anon,authenticated,service_role;

do $timer$
declare d text; needle text;
begin
 d:=pg_get_functiondef('public.mobilerun_llm_hourly_worker(uuid,uuid,uuid,text)'::regprocedure);
 needle:='if requested is not null then';
 if length(d)-length(replace(d,needle,''))<>length(needle) then raise exception 'LINE513_TIMER_DRIFT';end if;
 -- Bind to the cycle produced by the starting transition, never to a
 -- wall-clock guess, webhook, manual request or ordinary forwarding cycle.
 execute replace(d,needle,$mark$
  if due_now and requested is null then
   update platform_private.mobilerun_llm_hourly_policy p
   set desk_cycle=u.phone_cycle,desk_revision=c.revision
   from platform_private.mobilerun_reply_runtime u
   join platform_private.mobilerun_desk_settings c on c.tenant_id=u.cycle_tenant and c.chat_name is not null
   where p.singleton and u.singleton and u.cycle_managed and u.phone_cycle is not null
    and u.cycle_tenant=p_tenant and u.cycle_started_at>=at_time;
  end if;
  $mark$||needle);

 d:=pg_get_functiondef('public.mobilerun_desk_worker(uuid,text,uuid,uuid,text,text)'::regprocedure);
 needle:='if p_action=''acquire'' then';
 if length(d)-length(replace(d,needle,''))<>length(needle) then raise exception 'LINE513_DESK_ACQUIRE_DRIFT';end if;
 -- p_scan carries the reader lease only for these two private actions.
 -- The existing device check and exclusive runtime lock precede both.
 d:=replace(d,needle,$acquire$
 if p_action='scheduled_acquire' then
  if p_scan is null or r.lease_until>clock_timestamp() or r.phase<>'off' or r.active is not null
    or platform_private.mobilerun_desk_pending()
    or not platform_private.mobilerun_desk_timer_live(p_scan) then return null;end if;
  leased:=gen_random_uuid();
  update platform_private.mobilerun_desk_runtime set lease_id=leased,
   lease_until=clock_timestamp()+interval '45 seconds' where singleton;
  return jsonb_build_object('lease',leased);
 end if;
 $acquire$||needle);
 needle:='if p_action=''release'' then';
 if length(d)-length(replace(d,needle,''))<>length(needle) then raise exception 'LINE513_DESK_START_DRIFT';end if;
 execute replace(d,needle,$start$
 if p_action='scheduled_start' then
  if p_scan is null or r.phase<>'off' or r.active is not null
    or platform_private.mobilerun_desk_pending()
    or not platform_private.mobilerun_desk_timer_live(p_scan) then return 'false'::jsonb;end if;
  update platform_private.mobilerun_desk_runtime set phase='starting',phase_at=clock_timestamp() where singleton;
  return 'true'::jsonb;
 end if;
 -- Stop normally on a drained reader or expiry. Real queued batches
 -- retain the independent seal, receipt and completion guards below.
 if p_action='stop' and r.phase in ('starting','owned') and r.active is null
    and platform_private.mobilerun_desk_timer_live(null) then return 'false'::jsonb;end if;
 $start$||needle);
end $timer$;
notify pgrst,'reload schema';

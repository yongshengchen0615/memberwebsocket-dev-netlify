-- Saving a destination does not enable relay for the merchant.
create function platform_private.mobilerun_relay_event_tenant(p_source_schema name)
returns uuid language sql volatile set search_path='' as $$
 select case when count(*)=1 then (array_agg(t.id))[1] end
 from platform_private.tenants t
 join platform_private.mobilerun_booking_relay_lanes l on l.tenant_id=t.id and l.enabled
 where t.runtime_schema=p_source_schema::text and t.status='active'
 and (t.id=public.mobilerun_relay_test_tenant() or (
  (t.expires_at is null or t.expires_at>clock_timestamp()) and
  t.runtime_schema='business_'||replace(t.id::text,'-','') and exists (
   select 1 from platform_private.mobilerun_destination_targets(t.id) d where d.route_mode='dedicated'
  )
 ))
$$;
revoke all on function platform_private.mobilerun_relay_event_tenant(name) from public,anon,authenticated,service_role;

create or replace function platform_private.mobilerun_relay_member_create()
returns trigger language plpgsql security definer set search_path='' as $$
declare
 lane_tenant uuid;
 booking_version timestamptz;
 kind text;
 allowed_status text[];
 payload jsonb;
 owner_id uuid;
 acceptance platform_private.mobilerun_relay_acceptance%rowtype;
 scoped boolean;
begin
 if new.result<>'success' or new.target_type<>'booking'
  or new.target_id !~ '^[0-9a-f-]{36}$' then return new;end if;
 case
  when new.actor_role='member' and new.action in ('BOOKING_REQUESTED','BOOKING_GROUP_REQUESTED') then
   kind:='created'; allowed_status:=array['pending','confirmed'];
  when new.actor_role='member' and new.action='BOOKING_CANCELLATION_REQUESTED' then
   kind:='cancelled'; allowed_status:=array['pending','confirmed','cancelled'];
  when new.actor_role='member' and new.action='BOOKING_CANCELLED_DIRECT' then
   kind:='cancelled'; allowed_status:=array['cancelled'];
  else return new;
 end case;
 if tg_table_name<>'booking_audit_events' then return new;end if;
 lane_tenant:=platform_private.mobilerun_relay_event_tenant(tg_table_schema);
 if lane_tenant is null then return new;end if;
 select * into acceptance from platform_private.mobilerun_relay_acceptance
 where tenant_id=lane_tenant for update;
 scoped:=found;
 if scoped and (acceptance.expires_at<=clock_timestamp()
   or (acceptance.booking_id is null and kind<>'created')
   or (acceptance.booking_id is not null and acceptance.booking_id<>new.target_id::uuid)) then return new;end if;
 if exists(select 1 from platform_private.mobilerun_booking_relay_jobs
   where tenant_id=lane_tenant and booking_id=new.target_id::uuid and event_kind=kind) then return new;end if;
 execute format($query$
 select b.updated_at,b.member_id,jsonb_build_object(
  'bookingDate',to_char(b.start_at,'YYYY-MM-DD'),'startTime',to_char(b.start_at,'HH24:MI'),
  'partySize',b.party_size,'participants',coalesce((
    select jsonb_agg(jsonb_build_object('position',p.position,'gender',p.gender,
      'technicianName',coalesce(t.name,'現場安排'),'items',(
       select jsonb_agg(jsonb_build_object('serviceTitle',i.service_title,'quantity',i.quantity) order by i.created_at,i.id)
       from %1$I.booking_participant_items i where i.participant_id=p.id)) order by p.position)
    from %1$I.booking_participants p left join %1$I.booking_technicians t on t.id=p.technician_id
    where p.booking_id=b.id
   ),case when b.party_size=1 then jsonb_build_array(jsonb_build_object('position',1,'gender',case m.salutation when 'mr' then 'male' when 'ms' then 'female' else '' end,
      'technicianName',coalesce(bt.name,'現場安排'),'items',(
       select jsonb_agg(jsonb_build_object('serviceTitle',i.service_title,'quantity',i.quantity) order by i.created_at,i.id)
       from %1$I.booking_items i where i.booking_id=b.id))) end))
 from %1$I.bookings b
 left join %1$I.booking_technicians bt on bt.id=b.technician_id
 left join %1$I.members m on m.id=b.member_id
 where b.id=$1 and b.contact_source='member'
  and b.status=any($2) and ($3::uuid is null or (b.member_id=$3 and b.service_recipient_member_id is null))
 $query$,tg_table_schema) into booking_version,owner_id,payload using new.target_id::uuid,allowed_status,acceptance.member_id;

 if payload is not null
  and platform_private.mobilerun_relay_enqueue_snapshot(lane_tenant,new.target_id::uuid,booking_version,kind,payload,scoped) then
  if scoped and acceptance.booking_id is null then
   update platform_private.mobilerun_relay_acceptance set booking_id=new.target_id::uuid
   where tenant_id=lane_tenant and member_id=owner_id;
  end if;
 end if;
 return new;
exception when others then
 raise warning 'Mobilerun relay enqueue failed (%).',sqlstate;
 return new;
end $$;

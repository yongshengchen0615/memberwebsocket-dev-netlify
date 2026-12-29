-- TEST only: freeze minimal relay data at the audit event before further booking changes.
alter table platform_private.mobilerun_booking_relay_jobs add column event_payload jsonb, add column acceptance_only boolean not null default false;

-- A trusted operator may arm one short acceptance window after verifying the owner
-- and the chat audience. An empty table preserves the synthetic-only TEST flow.
create table platform_private.mobilerun_relay_acceptance(
 tenant_id uuid primary key references platform_private.tenants(id),
 member_id uuid not null,
 booking_id uuid,
 armed_at timestamptz not null default clock_timestamp(),
 expires_at timestamptz not null,
 check (expires_at <= armed_at+interval '30 minutes')
);
alter table platform_private.mobilerun_relay_acceptance enable row level security;
revoke all on platform_private.mobilerun_relay_acceptance from public,anon,authenticated,service_role;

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
  when (new.actor_role='member' and new.action='BOOKING_CANCELLED_DIRECT')
    or (new.actor_role='admin' and new.action='BOOKING_CANCELLATION_APPROVED') then
   kind:='cancelled'; allowed_status:=array['cancelled'];
  else return new;
 end case;
 select t.id into lane_tenant from platform_private.tenants t
 join platform_private.mobilerun_booking_relay_lanes l on l.tenant_id=t.id and l.enabled
 where t.runtime_schema=tg_table_schema and t.runtime_schema='business_0870f970075f444dba5388374ffc2706'
 and t.slug='m-ff3d6e0d817f4cb2adb813d01b798e61';
 if not found then return new;end if;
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
  and platform_private.mobilerun_relay_enqueue(lane_tenant,new.target_id::uuid,booking_version,kind) then
  update platform_private.mobilerun_booking_relay_jobs set event_payload=payload,acceptance_only=scoped
  where tenant_id=lane_tenant and booking_id=new.target_id::uuid and event_kind=kind;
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

-- Use the captured facts only for the currently claimed job, not for other tenants or past jobs.
create or replace function public.mobilerun_relay_payload(p_tenant uuid,p_lease uuid,p_job uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
 job platform_private.mobilerun_booking_relay_jobs%rowtype;
 acceptance platform_private.mobilerun_relay_acceptance%rowtype;
 contact jsonb;
begin
 select j.* into job from platform_private.mobilerun_booking_relay_jobs j
 join platform_private.mobilerun_booking_relay_lanes l using(tenant_id)
 where j.id=p_job and j.tenant_id=p_tenant and p_tenant=public.mobilerun_relay_test_tenant()
 and j.status='submitting' and l.enabled and l.phase='owned'
 and l.lease_id=p_lease and l.lease_until>clock_timestamp();
 if not found or job.event_payload is null then return null;end if;
 select * into acceptance from platform_private.mobilerun_relay_acceptance where tenant_id=p_tenant for share;
 if not job.acceptance_only then
  if found then return null;end if;
  return job.event_payload;
 end if;
 if not found or acceptance.expires_at<=clock_timestamp()
  or acceptance.booking_id is distinct from job.booking_id then return null;end if;
 select jsonb_build_object('name',btrim(m.surname) || case m.salutation when 'mr' then '先生' when 'ms' then '小姐' else '' end,
    'phone',btrim(m.phone)) into contact
 from business_0870f970075f444dba5388374ffc2706.bookings b
 join business_0870f970075f444dba5388374ffc2706.members m on m.id=b.member_id
 where b.id=job.booking_id and b.member_id=acceptance.member_id and b.contact_source='member'
 and b.service_recipient_member_id is null
 and char_length(btrim(m.surname)) between 1 and 40 and m.surname !~ '[[:cntrl:]]'
 and btrim(m.phone) ~ '^[+0-9][0-9 ()-]{6,19}$';
 if contact is null then return null;end if;
 return job.event_payload||jsonb_build_object('contact',contact);
end $$;

create function platform_private.mobilerun_relay_clear_event_payload()
returns trigger language plpgsql set search_path='' as $$
begin
 if new.status in ('sent','review','cancelled') then new.event_payload:=null;end if;
 return new;
end $$;
revoke all on function platform_private.mobilerun_relay_clear_event_payload() from public,anon,authenticated;
create trigger mobilerun_relay_clear_event_payload before update of status
on platform_private.mobilerun_booking_relay_jobs for each row
execute function platform_private.mobilerun_relay_clear_event_payload();

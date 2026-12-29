-- Final member-only checks preserve original policy when the individual preference is NULL.
CREATE OR REPLACE FUNCTION public.assert_member_booking_technician_policy(p_member_id uuid,p_booking_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $fn$
DECLARE permitted uuid[]; booking public.bookings%ROWTYPE; actual uuid[]; participant_count int;
 cfg jsonb; primary_id uuid; member_override boolean; guest record; restricted boolean; service_count int;
BEGIN
 SELECT m.booking_allowed_technician_ids,m.booking_require_primary_technician INTO permitted,member_override FROM public.members m WHERE m.id=p_member_id FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'MEMBER_TECHNICIAN_RESTRICTED'; END IF;
 IF permitted IS NULL AND member_override IS DISTINCT FROM true THEN RETURN; END IF;
 SELECT * INTO booking FROM public.bookings b WHERE b.id=p_booking_id AND b.member_id=p_member_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'MEMBER_TECHNICIAN_RESTRICTED'; END IF;
 SELECT count(*)::int,array_agg(p.technician_id) INTO participant_count,actual FROM public.booking_participants p WHERE p.booking_id=booking.id;
 IF participant_count=0 AND coalesce(booking.party_size,1)=1 THEN actual:=ARRAY[booking.technician_id];participant_count:=1;END IF;
 IF participant_count<>coalesce(booking.party_size,1) OR actual IS NULL
  OR (permitted IS NOT NULL AND EXISTS(SELECT 1 FROM unnest(actual) a(id) WHERE a.id IS NOT NULL AND (a.id=ANY(permitted)) IS NOT TRUE))
 THEN RAISE EXCEPTION 'MEMBER_TECHNICIAN_RESTRICTED'; END IF;
 IF member_override IS TRUE THEN
  SELECT c.primary_technician_id INTO primary_id FROM public.booking_settings c WHERE c.id=1 FOR SHARE;
  IF primary_id IS NOT NULL AND (primary_id=ANY(actual)) IS NOT TRUE THEN
   RAISE EXCEPTION 'BOOKING_PRIMARY_TECHNICIAN_REQUIRED';
  END IF;
 END IF;
 IF permitted IS NULL OR array_position(actual,NULL::uuid) IS NULL THEN RETURN; END IF;
 IF participant_count<2 THEN RAISE EXCEPTION 'MEMBER_TECHNICIAN_RESTRICTED'; END IF;
 SELECT to_jsonb(c),c.primary_technician_id INTO cfg,primary_id FROM public.booking_settings c WHERE c.id=1 FOR SHARE;
 IF cfg IS NULL OR (member_override IS NULL AND (cfg->>'require_primary_technician') IS DISTINCT FROM 'true')
  OR primary_id IS NULL OR (primary_id=ANY(permitted)) IS NOT TRUE
  OR NOT EXISTS(SELECT 1 FROM public.booking_participants p WHERE p.booking_id=booking.id AND p.position=1 AND p.technician_id=primary_id)
 THEN RAISE EXCEPTION 'MEMBER_TECHNICIAN_RESTRICTED'; END IF;
 FOR guest IN SELECT p.id,p.position,to_jsonb(p)->>'gender' AS gender FROM public.booking_participants p
  WHERE p.booking_id=booking.id AND p.technician_id IS NULL LOOP
  IF guest.position<=1 THEN RAISE EXCEPTION 'MEMBER_TECHNICIAN_RESTRICTED'; END IF;
  SELECT count(*)::int,coalesce(bool_or((to_jsonb(s)->>'female_requires_female_technician')='true'),false)
   INTO service_count,restricted FROM public.booking_participant_items i
   JOIN public.booking_services s ON s.id=i.service_id
   WHERE i.participant_id=guest.id AND s.is_active AND s.id<>'00000000-0000-4000-8000-000000000010'::uuid;
  IF service_count<1 OR (restricted AND guest.gender IS DISTINCT FROM 'male' AND guest.gender IS DISTINCT FROM 'female')
   OR (CASE WHEN restricted AND guest.gender='female' THEN cfg->>'allow_member_onsite_female' ELSE cfg->>'allow_member_onsite_general' END) IS DISTINCT FROM 'true'
  THEN RAISE EXCEPTION 'BOOKING_ONSITE_UNAVAILABLE'; END IF;
 END LOOP;
END;
$fn$;
-- The existing installer copies the canonical public guard for future tenants.
-- Refresh only this function for existing tenants; all six writer wrappers and
-- existing execute permissions remain unchanged.
DO $install$
DECLARE s text; d text;
BEGIN
 d:=pg_get_functiondef('public.assert_member_booking_technician_policy(uuid,uuid)'::regprocedure);
 FOR s IN SELECT runtime_schema FROM platform_private.tenants WHERE runtime_schema IS NOT NULL LOOP
  IF s !~ '^business_[0-9a-f]{32}$' THEN RAISE EXCEPTION 'PLATFORM_INVALID_BUSINESS_SCHEMA'; END IF;
  EXECUTE replace(d,'public.',format('%I.',s));
 END LOOP;
END;
$install$;

-- An explicitly optional onsite booking must not gain a fictitious primary assignment.
create or replace function platform_private.member_booking_assignment_snapshot(p_tenant uuid,p_schema text,p_booking uuid,p_member uuid)
returns jsonb language plpgsql volatile set search_path='' as $fn$
declare items jsonb;
begin
 if p_schema is distinct from ('business_'||replace(p_tenant::text,'-','')) then
  raise exception 'PLATFORM_INVALID_BUSINESS_SCHEMA';end if;
 execute format($sql$
  with owned as (
   select b.id,b.technician_id,b.start_at,b.end_at,
    EXISTS(SELECT 1 FROM %1$I.booking_participants p WHERE p.booking_id=b.id) explicit_onsite
   from %1$I.bookings b where b.id=$1 and b.member_id=$2
  ), reservations as (
   select r.technician_id,r.start_at,r.end_at from owned b join %1$I.booking_participant_reservations r
     on r.booking_id=b.id where r.is_active and r.technician_id is not null
  ), assignments as (
   select * from reservations
   union all select coalesce(o.technician_id,case when c.require_primary_technician and not o.explicit_onsite then c.primary_technician_id end),
     o.start_at,o.end_at from owned o left join %1$I.booking_settings c on c.id=1
     where not exists(select 1 from reservations)
      and (o.technician_id is not null or (c.require_primary_technician and not o.explicit_onsite and c.primary_technician_id is not null))
  )
  select coalesce(jsonb_agg(jsonb_build_object('id',technician_id,'start',start_at,'end',end_at)),'[]'::jsonb)
   from assignments
 $sql$,p_schema) into items using p_booking,p_member;
 return items;
end
$fn$;


REVOKE ALL ON FUNCTION platform_private.member_booking_assignment_snapshot(uuid,text,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;

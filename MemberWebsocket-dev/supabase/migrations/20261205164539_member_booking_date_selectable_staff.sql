-- Give the member technician chooser the same dated roster that it uses for
-- date hints, plus eligible companions where the primary is required. Keep
-- legacy date badges, closure semantics and transaction validation unchanged.
do $dated_staff$
declare d text;
begin
 d:=pg_get_functiondef('platform_private.member_bookable_roster_day_staff(uuid,text,date,date,boolean)'::regprocedure);
 d:=platform_private.booking_roster_replace_once(d,
  'FUNCTION platform_private.member_bookable_roster_day_staff(',
  'FUNCTION platform_private.member_selectable_roster_day_staff(');
 -- For a group, other technicians may work alongside the required primary.
 -- Leave, service eligibility, and the primary's on-duty grid still apply.
 d:=platform_private.booking_roster_replace_once(d,
  '    and (not cfg.primary_required or worker.id=cfg.main_id)', '');
 execute d;

 d:=pg_get_functiondef('public.platform_member_booking_date_technicians(uuid,date,date)'::regprocedure);
 d:=platform_private.booking_roster_replace_once(d,
  'declare s text; leaves jsonb; available jsonb;',
  'declare s text; leaves jsonb; available jsonb; selectable jsonb;');
 d:=platform_private.booking_roster_replace_once(d,
  $old$return jsonb_build_object('leave','[]'::jsonb,'available','{}'::jsonb);$old$,
  $new$return jsonb_build_object('leave','[]'::jsonb,'available','{}'::jsonb,'selectable','{}'::jsonb);$new$);
 d:=platform_private.booking_roster_replace_once(d,
  $old$(to_jsonb(cfg)->'technician_hours_enabled' = 'true'::jsonb) is true uses_roster
     from %1$I.booking_settings cfg where id=1 and require_primary_technician is false$old$,
  $new$(to_jsonb(cfg)->'technician_hours_enabled' = 'true'::jsonb) is true uses_roster,
            require_primary_technician primary_required
     from %1$I.booking_settings cfg where id=1$new$);
 d:=platform_private.booking_roster_replace_once(d,
  'platform_private.member_bookable_roster_day_staff(',
  'platform_private.member_selectable_roster_day_staff(');
 d:=platform_private.booking_roster_replace_once(d,
  $old$select dates.d,jsonb_agg(k.name order by k.sort_order,k.name,k.id) as names$old$,
  $new$select dates.d,
       jsonb_agg(k.name order by k.sort_order,k.name,k.id) filter (where b.primary_required is false) as names,
       jsonb_agg(k.id order by k.sort_order,k.name,k.id) as selectable_ids$new$);
 d:=platform_private.booking_roster_replace_once(d,
  $old$select coalesce(jsonb_object_agg(d,names),'{}'::jsonb) from by_day
 $sql$,s) into available using p_tenant_id,p_start_date,p_end_date;
 return jsonb_build_object('leave',leaves,'available',available);$old$,
  $new$select coalesce(jsonb_object_agg(d,names) filter (where names is not null),'{}'::jsonb),
          coalesce(jsonb_object_agg(d,selectable_ids),'{}'::jsonb) from by_day
 $sql$,s) into available,selectable using p_tenant_id,p_start_date,p_end_date;
 return jsonb_build_object('leave',leaves,'available',available,'selectable',selectable);$new$);
 execute d;
end
$dated_staff$;
revoke all on function platform_private.member_selectable_roster_day_staff(uuid,text,date,date,boolean)
 from public,anon,authenticated,service_role;
notify pgrst,'reload schema';

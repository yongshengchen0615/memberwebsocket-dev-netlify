-- #505 read-only root completion preview: use the actual configured
-- activity-exclusive set for each booked participant, not the legacy first ID.
-- Existing root-session, version, cancellation and settlement logic unchanged.
DO $exclusive_completion$
DECLARE d text;
BEGIN
 d:=pg_get_functiondef('public.platform_root_native_booking_completion_preview(text,text,uuid,timestamptz)'::regprocedure);
 d:=platform_private.booking_roster_replace_once(d,
 $old$'isPrimaryTechnician',p.technician_id is not null and p.technician_id=settings.primary_technician_id,$old$,
 $new$'isPrimaryTechnician',p.technician_id is not null and p.technician_id=any(coalesce(settings.primary_technician_ids,'{}'::uuid[])),$new$);
 d:=platform_private.booking_roster_replace_once(d,
 $old$'group',jsonb_build_object('partySize',b.party_size,$old$,
 $new$'group',jsonb_build_object('partySize',b.party_size,'primaryTechnicianIds',coalesce(settings.primary_technician_ids,'{}'::uuid[]),$new$);
 EXECUTE d;
END;
$exclusive_completion$;
NOTIFY pgrst,'reload schema';

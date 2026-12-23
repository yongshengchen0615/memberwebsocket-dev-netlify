-- The primary is server-owned per tenant. A policy read describes the current
-- primary without mutating old member restrictions. New explicit saves may
-- not omit an active configured primary. NULL still means unrestricted.
-- Existing member-write guard remains unchanged, including old deny records.
DO $migration$
DECLARE d text; s text;
BEGIN
 d:=pg_get_functiondef('public.admin_member_booking_technician_policy(text,text,boolean,timestamptz,jsonb)'::regprocedure);
 d:=platform_private.booking_roster_replace_once(d,
  'DECLARE m public.members%ROWTYPE; permitted uuid[]; roster jsonb; raw jsonb;',
  'DECLARE m public.members%ROWTYPE; permitted uuid[]; roster jsonb; raw jsonb; primary_id uuid;');
 d:=platform_private.booking_roster_replace_once(d,
  $old$ IF p_write THEN
  IF p_expected_updated_at$old$,
  $new$ IF p_write THEN
  PERFORM 1 FROM public.booking_settings WHERE id=1 FOR SHARE;
 END IF;
 SELECT cfg.primary_technician_id INTO primary_id FROM public.booking_settings cfg
 JOIN public.booking_technicians k ON k.id=cfg.primary_technician_id AND k.is_active
 WHERE cfg.id=1;
 IF p_write THEN
  IF p_expected_updated_at$new$);
 d:=platform_private.booking_roster_replace_once(d,
  '  IF m.booking_allowed_technician_ids IS DISTINCT FROM permitted THEN',
  $new$  IF permitted IS NOT NULL AND primary_id IS NOT NULL AND NOT (primary_id=ANY(permitted))
  THEN RAISE EXCEPTION 'PLATFORM_INVALID_INPUT'; END IF;
  IF m.booking_allowed_technician_ids IS DISTINCT FROM permitted THEN$new$);
 d:=platform_private.booking_roster_replace_once(d,
  $old$'allowedTechnicianIds',to_jsonb(m.booking_allowed_technician_ids)),'technicians',roster);$old$,
  $new$'allowedTechnicianIds',to_jsonb(m.booking_allowed_technician_ids)),'technicians',roster,'primaryTechnicianId',primary_id);$new$);
 EXECUTE d;
 -- Future tenant provisioning already copies the canonical function from
 -- public. Refresh only that function of existing tenants, not their data.
 FOR s IN SELECT runtime_schema FROM platform_private.tenants WHERE runtime_schema IS NOT NULL LOOP
  IF s !~ '^business_[0-9a-f]{32}$' THEN RAISE EXCEPTION 'PLATFORM_INVALID_BUSINESS_SCHEMA'; END IF;
  EXECUTE replace(d,'public.',format('%I.',s));
 END LOOP;
END;
$migration$;

-- Root policy save accepts the same contact-free form as ordinary admins.
-- Existing contact values and dormant drafts remain intact.
DO $root_contact$
DECLARE d text; anchor text; replacement text;
BEGIN
 d:=pg_get_functiondef('public.platform_root_merchant_booking_no_show_policy(text,text,timestamptz,integer,jsonb)'::regprocedure);
 FOR anchor,replacement IN VALUES
  ($old$OR NOT p_policy ?& ARRAY['enabled','thresholdCount','lookbackDays','durationCount','durationUnit','graceMinutes','contactText']$old$,
   $new$OR NOT p_policy ?& ARRAY['enabled','thresholdCount','lookbackDays','durationCount','durationUnit','graceMinutes']$new$),
  ($old$OR jsonb_typeof(p_policy->'contactText') IS DISTINCT FROM 'string'$old$,
   $new$OR (p_policy ? 'contactText' AND jsonb_typeof(p_policy->'contactText') IS DISTINCT FROM 'string')$new$),
  ($old$IF char_length(contact)>500 OR (is_enabled AND contact='')$old$,
   $new$IF char_length(contact)>500$new$),
  ($old$contact_text=$3,$old$,$new$contact_text=coalesce($3,contact_text),$new$),
  ($old$SELECT version FROM %I.booking_no_show_policy WHERE id FOR UPDATE$old$,
   $new$SELECT version,contact_text FROM %I.booking_no_show_policy WHERE id FOR UPDATE$new$),
  ($old$INTO live_version;$old$,$new$INTO live_version,live_contact;$new$),
  ($old$live_version integer; draft_version integer;$old$,$new$live_version integer; draft_version integer; live_contact text; draft_contact text;$new$),
  ($old$IF result IS NULL THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;$old$,
   $new$IF result IS NULL THEN RAISE EXCEPTION 'PLATFORM_CONFLICT'; END IF;
    EXECUTE format('INSERT INTO %I.realtime_events(scope,event_type) VALUES (''member'',''booking.risk.changed''),(''admin'',''booking.risk.changed'')',t.runtime_schema);$new$),
  ($old$SELECT version INTO draft_version FROM platform_private.root_booking_risk_drafts WHERE tenant_id=t.id;$old$,
   $new$SELECT version,policy->>'contact_text' INTO draft_version,draft_contact FROM platform_private.root_booking_risk_drafts WHERE tenant_id=t.id;
      contact:=coalesce(contact,draft_contact,live_contact);$new$)
 LOOP
  IF length(d)-length(replace(d,anchor,''))<>length(anchor)
  THEN RAISE EXCEPTION 'ROOT_BOOKING_NO_SHOW_CONTACT_CONTRACT_CHANGED: %',anchor; END IF;
  d:=replace(d,anchor,replacement);
 END LOOP;
 EXECUTE d;
 d:=pg_get_functiondef('platform_private.apply_root_booking_risk_draft()'::regprocedure);
 anchor:='IF applied IS NULL THEN RAISE EXCEPTION ''BOOKING_SETTINGS_MISSING''; END IF;';
 replacement:=anchor||$sync$
 EXECUTE format('INSERT INTO %I.realtime_events(scope,event_type) VALUES (''member'',''booking.risk.changed''),(''admin'',''booking.risk.changed'')',NEW.runtime_schema);$sync$;
 IF length(d)-length(replace(d,anchor,''))<>length(anchor) THEN RAISE EXCEPTION 'ROOT_BOOKING_NO_SHOW_ACTIVATION_CONTRACT_CHANGED'; END IF;
 EXECUTE replace(d,anchor,replacement);
END $root_contact$;
NOTIFY pgrst,'reload schema';

-- Remove only the retired contact requirement; keep historical values,
-- length validation, all numeric bounds and every existing authorization.
DO $policy_public$
DECLARE d text; s text; constraint_name text; constraint_def text; match_count integer;
 old_contact text:=$f$contact_text=coalesce(p_body->>'contact_text','')$f$;
 new_contact text:=$f$contact_text=coalesce(p_body->>'contact_text',cfg.contact_text)$f$;
 audit_anchor text:=$f$insert into S.booking_audit_events(actor_line_user_id,actor_role,action,target_type,target_id,result,metadata)
   values(p_actor,'admin','BOOKING_RISK_POLICY_UPDATED'$f$;
 audit_patch text:=$f$insert into S.realtime_events(scope,event_type) values ('member','booking.risk.changed'),('admin','booking.risk.changed');
  insert into S.booking_audit_events(actor_line_user_id,actor_role,action,target_type,target_id,result,metadata)
   values(p_actor,'admin','BOOKING_RISK_POLICY_UPDATED'$f$;
 old_status text:=$f$return coalesce(S.booking_active_restriction(m,clock_timestamp()),'{"restricted":false}'::jsonb);$f$;
 new_status text:=$f$return (coalesce(S.booking_active_restriction(m,clock_timestamp()),'{"restricted":false}'::jsonb)-'contactText') ||
  jsonb_build_object('policy',(select jsonb_build_object('enabled',enabled,'thresholdCount',threshold_count,
   'lookbackDays',lookback_days,'durationCount',duration_count,'durationUnit',duration_unit,'graceMinutes',grace_minutes)
   from S.booking_no_show_policy where id));$f$;
BEGIN
 d:=pg_get_functiondef('platform_private.install_booking_risk(text)'::regprocedure);
 IF length(d)-length(replace(d,' and length(btrim(contact_text))>0',''))<>length(' and length(btrim(contact_text))>0')
 OR length(d)-length(replace(d,old_contact,''))<>length(old_contact)
 OR length(d)-length(replace(d,audit_anchor,''))<>length(audit_anchor)
 OR length(d)-length(replace(d,old_status,''))<>length(old_status)
 THEN RAISE EXCEPTION 'BOOKING_NO_SHOW_POLICY_INSTALL_CONTRACT_CHANGED'; END IF;
 EXECUTE replace(replace(replace(replace(d,' and length(btrim(contact_text))>0',''),old_contact,new_contact),old_status,new_status),audit_anchor,audit_patch);
 FOR s IN SELECT runtime_schema FROM platform_private.tenants WHERE runtime_schema IS NOT NULL LOOP
  IF s !~ '^business_[a-f0-9]{32}$' THEN RAISE EXCEPTION 'INVALID_BUSINESS_SCHEMA'; END IF;
  SELECT count(*),min(conname),min(pg_get_constraintdef(oid)) INTO match_count,constraint_name,constraint_def
  FROM pg_constraint WHERE conrelid=format('%I.booking_no_show_policy',s)::regclass AND contype='c'
   AND pg_get_constraintdef(oid) LIKE '%NOT enabled%' AND pg_get_constraintdef(oid) LIKE '%threshold_count%'
   AND pg_get_constraintdef(oid) LIKE '%length(btrim(contact_text))%';
  IF match_count<>1 OR length(constraint_def)-length(replace(constraint_def,' AND (length(btrim(contact_text)) > 0)',''))<>length(' AND (length(btrim(contact_text)) > 0)')
  THEN RAISE EXCEPTION 'BOOKING_NO_SHOW_POLICY_CONSTRAINT_CHANGED: %',s; END IF;
  EXECUTE format('ALTER TABLE %I.booking_no_show_policy DROP CONSTRAINT %I, ADD CONSTRAINT %I %s',
    s,constraint_name,constraint_name,replace(constraint_def,' AND (length(btrim(contact_text)) > 0)',''));
  d:=pg_get_functiondef(format('%I.admin_booking_no_show(text,text,jsonb)',s)::regprocedure);
  IF length(d)-length(replace(d,old_contact,''))<>length(old_contact)
  THEN RAISE EXCEPTION 'BOOKING_NO_SHOW_POLICY_SAVE_CONTRACT_CHANGED: %',s; END IF;
  IF length(d)-length(replace(d,replace(audit_anchor,'S.',s||'.'),''))<>length(replace(audit_anchor,'S.',s||'.'))
  THEN RAISE EXCEPTION 'BOOKING_NO_SHOW_POLICY_SYNC_CONTRACT_CHANGED: %',s; END IF;
  EXECUTE replace(replace(d,old_contact,new_contact),replace(audit_anchor,'S.',s||'.'),replace(audit_patch,'S.',s||'.'));
  d:=pg_get_functiondef(format('%I.booking_no_show_status(text)',s)::regprocedure);
  IF length(d)-length(replace(d,replace(old_status,'S.',s||'.'),''))<>length(replace(old_status,'S.',s||'.'))
  THEN RAISE EXCEPTION 'BOOKING_NO_SHOW_POLICY_READ_CONTRACT_CHANGED: %',s; END IF;
  EXECUTE replace(d,replace(old_status,'S.',s||'.'),replace(new_status,'S.',s||'.'));
 END LOOP;
END $policy_public$;
NOTIFY pgrst,'reload schema';

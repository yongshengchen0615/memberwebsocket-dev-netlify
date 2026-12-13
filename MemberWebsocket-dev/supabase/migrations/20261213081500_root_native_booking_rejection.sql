-- Ordinary rejection only. Modification, vacation and conflict replacement are separate workflows.
CREATE FUNCTION platform_private.root_ordinary_booking_reasons(p_settings jsonb)
RETURNS TABLE(reason jsonb, sort_position bigint)
LANGUAGE sql STABLE SET search_path='' AS $body$
 SELECT value,ordinality FROM jsonb_array_elements(
   coalesce(p_settings,platform_private.frontdesk_rejection_defaults())->'reasons'
 ) WITH ORDINALITY
 WHERE value->'enabled'='true'::jsonb
   AND value->'requiresConflictTime'='false'::jsonb
   AND coalesce(value->'hasVacationTechnicians','false'::jsonb)='false'::jsonb
   AND value->>'id' ~ '^(technician_leave|custom_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$'
   AND jsonb_typeof(value->'label')='string'
   AND length(value->>'label') BETWEEN 1 AND 120
   AND jsonb_typeof(value->'memberDescription')='string'
   AND length(value->>'memberDescription') BETWEEN 1 AND 400
$body$;
REVOKE ALL ON FUNCTION platform_private.root_ordinary_booking_reasons(jsonb) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.platform_root_native_booking_review_queue(p_slug text,p_session_hash text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $body$
DECLARE pending jsonb; access jsonb; t platform_private.tenants; reasons jsonb; bookings jsonb;
BEGIN
 pending:=public.platform_root_native_booking_pending_confirmations(p_slug,p_session_hash);
 access:=public.platform_root_merchant_workbench_session(p_slug,'admin',p_session_hash);
 SELECT * INTO STRICT t FROM platform_private.tenants WHERE id=(access->>'tenantId')::uuid;
 IF t.features->'booking' IS DISTINCT FROM 'true'::jsonb
 THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',reason->>'id','label',reason->>'label') ORDER BY sort_position),'[]'::jsonb)
 INTO reasons FROM platform_private.root_ordinary_booking_reasons(t.module_line#>'{booking,frontdesk,rejectionSettings}');
 -- Reuse the audited classification without exposing audit rows or
 -- changing which items the existing confirmation screen may show.
 SELECT coalesce(jsonb_agg(item||jsonb_build_object('rejectionEligible',
   platform_private.frontdesk_review_kind(t.runtime_schema,(item->>'bookingId')::uuid,'pending')='new'
 ) ORDER BY ordinality),'[]'::jsonb) INTO bookings
 FROM jsonb_array_elements(pending->'bookings') WITH ORDINALITY AS queued(item,ordinality);
 IF (access->>'sessionExpiresAt')::timestamptz<=clock_timestamp()
 THEN RAISE EXCEPTION 'WORKBENCH_SESSION_INVALID'; END IF;
 RETURN jsonb_build_object('bookings',bookings,'rejectionReasons',reasons);
END $body$;

CREATE FUNCTION public.platform_root_native_booking_reject(
 p_slug text,p_session_hash text,p_booking uuid,p_expected timestamptz,p_note text,p_reason_id text
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $body$
DECLARE access jsonb; t platform_private.tenants; b jsonb; reason_snapshot jsonb; affected integer;
BEGIN
 IF p_booking IS NULL OR p_expected IS NULL OR NOT isfinite(p_expected) OR length(coalesce(p_note,''))>500
 THEN RAISE EXCEPTION 'BOOKING_CONFLICT'; END IF;
 access:=public.platform_root_merchant_workbench_session(p_slug,'admin',p_session_hash);
 SELECT * INTO STRICT t FROM platform_private.tenants WHERE id=(access->>'tenantId')::uuid;
 access:=platform_private.lock_root_native_workbench_session_target(p_slug,'admin',p_session_hash,t.id,t.runtime_schema);
 SELECT * INTO STRICT t FROM platform_private.tenants WHERE id=t.id;
 IF t.features->'booking' IS DISTINCT FROM 'true'::jsonb
 THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;

 EXECUTE format('SELECT to_jsonb(b) FROM %I.bookings b WHERE id=$1 FOR UPDATE',t.runtime_schema)
 INTO b USING p_booking;
 IF (access->>'sessionExpiresAt')::timestamptz<=clock_timestamp()
 THEN RAISE EXCEPTION 'WORKBENCH_SESSION_INVALID'; END IF;
 IF b IS NULL OR b->>'receipt_submission_id' IS NOT NULL OR b->>'member_id' IS NULL
    OR left(b->>'request_id',5) IS DISTINCT FROM 'BOOK-'
 THEN RAISE EXCEPTION 'BOOKING_NOT_FOUND'; END IF;
 IF (b->>'updated_at')::timestamptz IS DISTINCT FROM p_expected OR b->>'status' IS DISTINCT FROM 'pending'
 THEN RAISE EXCEPTION 'BOOKING_CONFLICT'; END IF;
 IF b->>'cancellation_requested_at' IS NOT NULL AND b->>'cancellation_reviewed_at' IS NULL
 THEN RAISE EXCEPTION 'BOOKING_CANCELLATION_PENDING'; END IF;

 -- Use the audited classification again under the booking lock; the UI
 -- snapshot may no longer reflect the current application.
 IF platform_private.frontdesk_review_kind(t.runtime_schema,p_booking,'pending') IS DISTINCT FROM 'new'
 THEN RAISE EXCEPTION 'BOOKING_MODIFICATION_REVIEW_REQUIRED'; END IF;

 -- Resolve immutable notification metadata from the locked store, not request JSON.
 SELECT reason INTO reason_snapshot
 FROM platform_private.root_ordinary_booking_reasons(t.module_line#>'{booking,frontdesk,rejectionSettings}')
 WHERE reason->>'id'=p_reason_id;
 IF reason_snapshot IS NULL THEN RAISE EXCEPTION 'BOOKING_REJECTION_REASON_REQUIRED'; END IF;

 EXECUTE format($sql$
  UPDATE %I.bookings SET status='rejected',rejected_by=$2,rejected_at=clock_timestamp(),admin_note=$3,
    rejection_reason='technician_leave',rejection_reason_id=$4,rejection_reason_label=$5,
    rejection_member_description=$6 WHERE id=$1 AND status='pending' AND updated_at=$7
 $sql$,t.runtime_schema)
 USING p_booking,access->>'actor',coalesce(p_note,''),p_reason_id,reason_snapshot->>'label',
   reason_snapshot->>'memberDescription',p_expected;
 GET DIAGNOSTICS affected=ROW_COUNT;
 IF affected IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'BOOKING_CONFLICT'; END IF;
 EXECUTE format($sql$
  INSERT INTO %I.booking_audit_events(actor_line_user_id,actor_role,action,target_type,target_id,result,metadata)
  VALUES($1,'admin','BOOKING_REJECTED','booking',$2,'success',
    jsonb_build_object('previousStatus','pending','rejectionReason',$3::text))
 $sql$,t.runtime_schema) USING access->>'actor',p_booking::text,p_reason_id;
 RETURN jsonb_build_object('booking',jsonb_build_object('bookingId',p_booking,'status','rejected'));
END $body$;
REVOKE ALL ON FUNCTION public.platform_root_native_booking_review_queue(text,text),
 public.platform_root_native_booking_reject(text,text,uuid,timestamptz,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_root_native_booking_review_queue(text,text),
 public.platform_root_native_booking_reject(text,text,uuid,timestamptz,text,text) TO service_role;
NOTIFY pgrst,'reload schema';

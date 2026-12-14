-- Selected-merchant cancellation applications, not a general cancellation endpoint.
-- Call the store's canonical cancellation command in the same transaction.
CREATE FUNCTION public.platform_root_native_cancellation_queue(
 p_slug text,p_session_hash text
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $body$
DECLARE access jsonb; t platform_private.tenants; rows jsonb;
BEGIN
 access:=public.platform_root_merchant_workbench_session(p_slug,'admin',p_session_hash);
 SELECT * INTO STRICT t FROM platform_private.tenants WHERE id=(access->>'tenantId')::uuid;
 access:=platform_private.lock_root_native_workbench_session_target(p_slug,'admin',p_session_hash,t.id,t.runtime_schema);
 SELECT * INTO STRICT t FROM platform_private.tenants WHERE id=t.id;
 IF t.features->'booking' IS DISTINCT FROM 'true'::jsonb
 THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;

 EXECUTE format($sql$
  SELECT coalesce(jsonb_agg(r.item ORDER BY r.requested,r.id),'[]'::jsonb)
  FROM (
   SELECT b.id,b.cancellation_requested_at AS requested,
    jsonb_build_object('bookingId',b.id,'status',b.status,'bookingDate',b.booking_date,
     'startAt',b.start_at,'endAt',b.end_at,'startTime',left(b.start_time::text,5),
     'cancellationRequestedAt',b.cancellation_requested_at,'updatedAt',b.updated_at,
     'partySize',b.party_size,'memberDisplayName',coalesce(
      nullif(trim(b.contact_surname),'') || CASE b.contact_salutation WHEN 'mr' THEN '先生' WHEN 'ms' THEN '小姐' ELSE '' END,
      nullif(trim(m.surname),'') || CASE m.salutation WHEN 'mr' THEN '先生' WHEN 'ms' THEN '小姐' ELSE '' END,
      nullif(trim(m.display_name),''),'會員')) AS item
   FROM %1$I.bookings b LEFT JOIN %1$I.members m ON m.id=b.member_id
   WHERE b.member_id IS NOT NULL AND b.receipt_submission_id IS NULL
     AND b.status IN ('pending','confirmed') AND b.status=b.cancellation_source_status
     AND b.cancellation_requested_at IS NOT NULL AND b.cancellation_reviewed_at IS NULL
   ORDER BY b.cancellation_requested_at,b.id LIMIT 250
  )r
 $sql$,t.runtime_schema) INTO rows;
 IF (access->>'sessionExpiresAt')::timestamptz<=clock_timestamp()
 THEN RAISE EXCEPTION 'WORKBENCH_SESSION_INVALID'; END IF;
 RETURN jsonb_build_object('requests',rows);
END $body$;

CREATE FUNCTION public.platform_root_native_cancellation_review(
 p_slug text,p_session_hash text,p_booking uuid,p_expected timestamptz,p_decision text
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $body$
DECLARE access jsonb; t platform_private.tenants; member_booking boolean; reviewed jsonb;
BEGIN
 IF p_booking IS NULL OR p_expected IS NULL OR NOT isfinite(p_expected)
 THEN RAISE EXCEPTION 'BOOKING_CONFLICT'; END IF;
 IF p_decision IS NULL OR p_decision NOT IN ('approved','rejected')
 THEN RAISE EXCEPTION 'INVALID_CANCELLATION_DECISION'; END IF;
 access:=public.platform_root_merchant_workbench_session(p_slug,'admin',p_session_hash);
 SELECT * INTO STRICT t FROM platform_private.tenants WHERE id=(access->>'tenantId')::uuid;
 access:=platform_private.lock_root_native_workbench_session_target(p_slug,'admin',p_session_hash,t.id,t.runtime_schema);
 SELECT * INTO STRICT t FROM platform_private.tenants WHERE id=t.id;
 IF t.features->'booking' IS DISTINCT FROM 'true'::jsonb
 THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;

 -- Lock before the final expiry check, so a queued write cannot outlive the grant.
 EXECUTE format('SELECT member_id IS NOT NULL AND receipt_submission_id IS NULL FROM %I.bookings WHERE id=$1 FOR UPDATE',t.runtime_schema)
 INTO member_booking USING p_booking;
 IF (access->>'sessionExpiresAt')::timestamptz<=clock_timestamp()
 THEN RAISE EXCEPTION 'WORKBENCH_SESSION_INVALID'; END IF;
 IF member_booking IS DISTINCT FROM true THEN RAISE EXCEPTION 'BOOKING_NOT_FOUND'; END IF;

 EXECUTE format('SELECT %I.review_booking_cancellation($1,$2,$3,$4)',t.runtime_schema)
 INTO reviewed USING p_booking,p_expected,access->>'actor',p_decision;
 EXECUTE format($sql$
  INSERT INTO %I.booking_audit_events(actor_line_user_id,actor_role,action,target_type,target_id,result,metadata)
  VALUES($1,'admin',$2,'booking',$3,'success',jsonb_build_object('canonicalCommand','review_booking_cancellation','source','platform-root'))
 $sql$,t.runtime_schema) USING access->>'actor',
  CASE p_decision WHEN 'approved' THEN 'BOOKING_CANCELLATION_APPROVED' ELSE 'BOOKING_CANCELLATION_REJECTED' END,
  p_booking::text;
 RETURN jsonb_build_object('booking',reviewed);
END $body$;

REVOKE ALL ON FUNCTION public.platform_root_native_cancellation_queue(text,text),
 public.platform_root_native_cancellation_review(text,text,uuid,timestamptz,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_root_native_cancellation_queue(text,text),
 public.platform_root_native_cancellation_review(text,text,uuid,timestamptz,text) TO service_role;
NOTIFY pgrst,'reload schema';

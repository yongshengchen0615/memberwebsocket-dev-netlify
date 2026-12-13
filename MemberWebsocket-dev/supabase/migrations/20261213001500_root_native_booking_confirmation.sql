-- Reuse the original version/write/audit transaction, not the merchant identity.
-- Both public entry points must independently lock and authorize their caller first.
CREATE FUNCTION platform_private.confirm_authorized_merchant_booking(
 p_schema text,p_actor text,p_booking uuid,p_expected timestamptz,p_note text,p_session_expires timestamptz
) RETURNS uuid LANGUAGE plpgsql VOLATILE SET search_path='' AS $body$
DECLARE b jsonb;
BEGIN
 IF p_booking IS NULL OR p_expected IS NULL OR NOT isfinite(p_expected) OR length(coalesce(p_note,''))>500
 THEN RAISE EXCEPTION 'BOOKING_CONFLICT'; END IF;
 EXECUTE format('SELECT to_jsonb(b) FROM %I.bookings b WHERE id=$1 FOR UPDATE',p_schema)
   INTO b USING p_booking;
 IF p_session_expires IS NOT NULL AND p_session_expires<=clock_timestamp()
 THEN RAISE EXCEPTION 'WORKBENCH_SESSION_INVALID'; END IF;
 IF b IS NULL THEN RAISE EXCEPTION 'BOOKING_NOT_FOUND'; END IF;
 IF p_session_expires IS NOT NULL AND (b->>'receipt_submission_id' IS NOT NULL
      OR b->>'member_id' IS NULL OR left(b->>'request_id',5) IS DISTINCT FROM 'BOOK-')
 THEN RAISE EXCEPTION 'BOOKING_NOT_FOUND'; END IF;
 IF (b->>'updated_at')::timestamptz IS DISTINCT FROM p_expected OR b->>'status' IS DISTINCT FROM 'pending'
 THEN RAISE EXCEPTION 'BOOKING_CONFLICT'; END IF;
 IF b->>'cancellation_requested_at' IS NOT NULL AND b->>'cancellation_reviewed_at' IS NULL
 THEN RAISE EXCEPTION 'BOOKING_CANCELLATION_PENDING'; END IF;
 EXECUTE format('UPDATE %I.bookings SET status=''confirmed'',admin_note=$2,confirmed_by=$3,confirmed_at=clock_timestamp() WHERE id=$1',p_schema)
   USING p_booking,coalesce(p_note,''),p_actor;
 EXECUTE format($sql$
   INSERT INTO %I.booking_audit_events(actor_line_user_id,actor_role,action,target_type,target_id,result,metadata)
     VALUES($1,'admin','BOOKING_CONFIRMED','booking',$2,'success',
       jsonb_build_object('previousStatus','pending','source','management-confirmation'))
 $sql$,p_schema) USING p_actor,p_booking::text;
 RETURN p_booking;
END $body$;
REVOKE ALL ON FUNCTION platform_private.confirm_authorized_merchant_booking(text,text,uuid,timestamptz,text,timestamptz)
 FROM PUBLIC,anon,authenticated,service_role;

-- Keep the production owner and collaborator permission preamble byte-for-byte.
-- Abort rather than replacing any changed booking or audit semantics.
DO $patch$
DECLARE definition text;
 old_tail constant text:=$exact$ IF p_booking IS NULL OR p_expected IS NULL OR NOT isfinite(p_expected) OR length(coalesce(p_note,''))>500
 THEN RAISE EXCEPTION 'BOOKING_CONFLICT'; END IF;
 EXECUTE format('SELECT to_jsonb(b) FROM %I.bookings b WHERE id=$1 FOR UPDATE',t.runtime_schema)
   INTO b USING p_booking;
 IF b IS NULL THEN RAISE EXCEPTION 'BOOKING_NOT_FOUND'; END IF;
 IF (b->>'updated_at')::timestamptz IS DISTINCT FROM p_expected OR b->>'status' IS DISTINCT FROM 'pending'
 THEN RAISE EXCEPTION 'BOOKING_CONFLICT'; END IF;
 IF b->>'cancellation_requested_at' IS NOT NULL AND b->>'cancellation_reviewed_at' IS NULL
 THEN RAISE EXCEPTION 'BOOKING_CANCELLATION_PENDING'; END IF;
 EXECUTE format('UPDATE %I.bookings SET status=''confirmed'',admin_note=$2,confirmed_by=$3,confirmed_at=clock_timestamp() WHERE id=$1',t.runtime_schema)
   USING p_booking,coalesce(p_note,''),p_actor;
 EXECUTE format($sql$
   INSERT INTO %I.booking_audit_events(actor_line_user_id,actor_role,action,target_type,target_id,result,metadata)
     VALUES($1,'admin','BOOKING_CONFIRMED','booking',$2,'success',
       jsonb_build_object('previousStatus','pending','source','management-confirmation'))
 $sql$,t.runtime_schema) USING p_actor,p_booking::text;
 RETURN p_booking;
$exact$;
 replacement constant text:=$new$ RETURN platform_private.confirm_authorized_merchant_booking(t.runtime_schema,p_actor,p_booking,p_expected,p_note,NULL);
$new$;
BEGIN
 SELECT pg_get_functiondef('public.platform_admin_confirm_booking(uuid,text,timestamptz,uuid,timestamptz,text)'::regprocedure)
 INTO STRICT definition;
 IF (length(definition)-length(replace(definition,old_tail,'')))<>length(old_tail)
 THEN RAISE EXCEPTION 'BOOKING_CONFIRMATION_TRANSACTION_DRIFT'; END IF;
 EXECUTE replace(definition,old_tail,replacement);
END $patch$;

CREATE FUNCTION public.platform_root_native_booking_confirm(
 p_slug text,p_session_hash text,p_booking uuid,p_expected timestamptz,p_note text
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $body$
DECLARE access jsonb; t platform_private.tenants; confirmed uuid;
BEGIN
 access:=public.platform_root_merchant_workbench_session(p_slug,'admin',p_session_hash);
 SELECT * INTO STRICT t FROM platform_private.tenants WHERE id=(access->>'tenantId')::uuid;
 access:=platform_private.lock_root_native_workbench_session_target(p_slug,'admin',p_session_hash,t.id,t.runtime_schema);
 SELECT * INTO STRICT t FROM platform_private.tenants WHERE id=t.id;
 IF t.features->'booking' IS DISTINCT FROM 'true'::jsonb
 THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;
 confirmed:=platform_private.confirm_authorized_merchant_booking(t.runtime_schema,access->>'actor',p_booking,p_expected,p_note,
   (access->>'sessionExpiresAt')::timestamptz);
 RETURN jsonb_build_object('booking',jsonb_build_object('bookingId',confirmed,'status','confirmed'));
END $body$;
REVOKE ALL ON FUNCTION public.platform_root_native_booking_confirm(text,text,uuid,timestamptz,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_root_native_booking_confirm(text,text,uuid,timestamptz,text) TO service_role;
-- Selected-store pending queue only, not the general admin bootstrap or snapshot review.
CREATE FUNCTION public.platform_root_native_booking_pending_confirmations(
 p_slug text,p_session_hash text
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $body$
DECLARE access jsonb; t platform_private.tenants; bookings jsonb;
BEGIN
 access:=public.platform_root_merchant_workbench_session(p_slug,'admin',p_session_hash);
 SELECT * INTO STRICT t FROM platform_private.tenants WHERE id=(access->>'tenantId')::uuid;
 IF t.runtime_schema IS DISTINCT FROM ('business_'||replace(t.id::text,'-',''))
 THEN RAISE EXCEPTION 'BUSINESS_FORBIDDEN'; END IF;
 IF t.features->'booking' IS DISTINCT FROM 'true'::jsonb
 THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;
 EXECUTE format($query$
   WITH queue AS MATERIALIZED (
     SELECT b.* FROM %1$I.bookings b
     WHERE b.status='pending' AND b.member_id IS NOT NULL AND left(b.request_id,5)='BOOK-'
       AND to_jsonb(b)->>'receipt_submission_id' IS NULL
     ORDER BY b.booking_date,b.start_time,b.id LIMIT 250
   )
   SELECT coalesce(jsonb_agg(jsonb_build_object(
     'bookingId',b.id,'updatedAt',b.updated_at,'bookingDate',b.booking_date,'startTime',b.start_time,'endTime',b.end_time,
     'startAt',to_jsonb(b)->>'start_at','endAt',to_jsonb(b)->>'end_at',
     'status','pending','partySize',b.party_size,'technicianName',tech.name,'memberDisplayName',m.display_name,
     'memberNote',b.member_note,'adminNote',b.admin_note,
     'contactSurname',to_jsonb(b)->>'contact_surname','contactSalutation',to_jsonb(b)->>'contact_salutation',
     'contactPhone',to_jsonb(b)->>'contact_phone',
     'cancellationRequestedAt',to_jsonb(b)->>'cancellation_requested_at',
     'cancellationReviewedAt',to_jsonb(b)->>'cancellation_reviewed_at',
     'items',coalesce((SELECT jsonb_agg(jsonb_build_object('serviceTitle',i.service_title,'quantity',i.quantity) ORDER BY i.id)
        FROM %1$I.booking_items i WHERE i.booking_id=b.id AND i.service_id IS DISTINCT FROM '00000000-0000-4000-8000-000000000010'::uuid),'[]'::jsonb),
     'participants',coalesce((SELECT jsonb_agg(jsonb_build_object(
          'position',p.position,'gender',to_jsonb(p)->>'gender','technicianName',pt.name,'memberNote',to_jsonb(p)->>'member_note',
          'items',coalesce((SELECT jsonb_agg(jsonb_build_object('serviceTitle',pi.service_title,'quantity',pi.quantity) ORDER BY pi.id)
             FROM %1$I.booking_participant_items pi WHERE pi.participant_id=p.id
             AND pi.service_id IS DISTINCT FROM '00000000-0000-4000-8000-000000000010'::uuid),'[]'::jsonb)
        ) ORDER BY p.position,p.id) FROM %1$I.booking_participants p
        LEFT JOIN %1$I.booking_technicians pt ON pt.id=p.technician_id WHERE p.booking_id=b.id),'[]'::jsonb)
   ) ORDER BY b.booking_date,b.start_time,b.id),'[]'::jsonb)
   FROM queue b LEFT JOIN %1$I.members m ON m.id=b.member_id
   LEFT JOIN %1$I.booking_technicians tech ON tech.id=b.technician_id
 $query$,t.runtime_schema) INTO bookings;
 access:=public.platform_root_merchant_workbench_session(p_slug,'admin',p_session_hash);
 IF (access->>'sessionExpiresAt')::timestamptz<=clock_timestamp()
 THEN RAISE EXCEPTION 'WORKBENCH_SESSION_INVALID'; END IF;
 IF access->'features'->'booking' IS DISTINCT FROM 'true'::jsonb
 THEN RAISE EXCEPTION 'PLATFORM_FEATURE_DISABLED'; END IF;
 RETURN jsonb_build_object('bookings',bookings);
END $body$;
REVOKE ALL ON FUNCTION public.platform_root_native_booking_pending_confirmations(text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_root_native_booking_pending_confirmations(text,text) TO service_role;
NOTIFY pgrst,'reload schema';

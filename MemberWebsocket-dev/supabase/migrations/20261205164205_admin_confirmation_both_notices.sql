-- Only this trusted transaction marks a normal admin confirmation as a
-- technician event. Member notices retain the canonical pending -> confirmed
-- trigger. Failed/stale writes never leave an audit or notification behind.
CREATE FUNCTION public.platform_admin_confirm_booking(
 p_tenant_id uuid,p_actor text,p_issued_at timestamptz,p_booking uuid,p_expected timestamptz,p_note text
) RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE t platform_private.tenants; b jsonb; authorized boolean;
BEGIN
 IF coalesce(p_actor,'') !~ '^U[0-9a-f]{32}$' OR p_issued_at IS NULL OR NOT isfinite(p_issued_at)
   OR p_issued_at>clock_timestamp()+interval '60 seconds'
 THEN RAISE EXCEPTION 'ADMIN_REQUIRED'; END IF;
 SELECT * INTO t FROM platform_private.tenants WHERE id=p_tenant_id FOR UPDATE;
 IF t.id IS NULL OR t.status<>'active' OR t.features->>'booking' IS DISTINCT FROM 'true'
   OR t.runtime_schema IS DISTINCT FROM ('business_'||replace(t.id::text,'-',''))
   OR (t.expires_at IS NOT NULL AND t.expires_at<=clock_timestamp())
   OR p_issued_at<=coalesce(t.access_revoked_before,'-infinity')
 THEN RAISE EXCEPTION 'BUSINESS_FORBIDDEN'; END IF;
 IF t.owner_line_user_id=p_actor THEN
   t:=platform_private.require_merchant_access(p_actor,t.id,p_issued_at);
 ELSE
   IF public.platform_operator_authorization(p_actor,t.id,p_issued_at)->'booking' IS DISTINCT FROM 'true'::jsonb
   THEN RAISE EXCEPTION 'BUSINESS_FORBIDDEN'; END IF;
   PERFORM platform_private.require_operator_action(p_actor,t.id,p_issued_at,'booking.review');
 END IF;
 EXECUTE format('SELECT true FROM %I.admins WHERE line_user_id=$1 AND status=''active'' AND role=''admin'' FOR SHARE',t.runtime_schema)
   INTO authorized USING p_actor;
 IF NOT coalesce(authorized,false) THEN RAISE EXCEPTION 'ADMIN_REQUIRED'; END IF;
 IF p_booking IS NULL OR p_expected IS NULL OR NOT isfinite(p_expected) OR length(coalesce(p_note,''))>500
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
END $fn$;
REVOKE ALL ON FUNCTION public.platform_admin_confirm_booking(uuid,text,timestamptz,uuid,timestamptz,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_admin_confirm_booking(uuid,text,timestamptz,uuid,timestamptz,text) TO service_role;

-- Retain existing event keys and assignment/recipient/revocation rules. The
-- admin provenance check is added on both enqueue and delivery projection.
DO $patch$
DECLARE src text; s text;
 projection_old constant text:=$old$and e.actor_role='frontdesk' and e.action='BOOKING_CONFIRMED' and e.result='success'$old$;
 projection_new constant text:=$new$and (e.actor_role='frontdesk' or (e.actor_role='admin' and e.metadata->>'source'='management-confirmation'
             and left(b.request_id,5)='BOOK-' and b.member_id is not null and b.receipt_submission_id is null))
           and e.action='BOOKING_CONFIRMED' and e.result='success'$new$;
 kind_old constant text:=$old$jsonb_build_object('kind',$3,'startAt'$old$;
 kind_new constant text:=$new$jsonb_build_object('kind',case when $3='confirmed' and exists(
       select 1 from %1$I.booking_audit_events event where event.id=$4::bigint and event.actor_role='admin'
         and event.metadata->>'source'='management-confirmation') then 'admin-confirmed' else $3 end,'startAt'$new$;
 event_old constant text:=$old$NEW.actor_role is distinct from 'frontdesk'$old$;
 event_new constant text:=$new$(NEW.actor_role is distinct from 'frontdesk' and not
     (NEW.actor_role='admin' and coalesce(NEW.metadata->>'source','')='management-confirmation'))$new$;
 rule_old constant text:=$old$new.actor_role = ''frontdesk'' and new.action = ''BOOKING_CONFIRMED''$old$;
 rule_new constant text:=$new$(new.actor_role = ''frontdesk'' or (new.actor_role = ''admin'' and new.metadata->>''source'' = ''management-confirmation'')) and new.action = ''BOOKING_CONFIRMED''$new$;
BEGIN
 SELECT pg_get_functiondef('platform_private.technician_booking_card_projection(uuid,uuid,text,text)'::regprocedure) INTO STRICT src;
 IF (length(src)-length(replace(src,projection_old,'')))<>length(projection_old)
   OR (length(src)-length(replace(src,kind_old,'')))<>length(kind_old) THEN RAISE EXCEPTION 'ADMIN_CONFIRMATION_CARD_CONTRACT_DRIFT'; END IF;
 EXECUTE replace(replace(src,projection_old,projection_new),kind_old,kind_new);
 SELECT pg_get_functiondef('platform_private.enqueue_technician_booking_notice()'::regprocedure) INTO STRICT src;
 IF (length(src)-length(replace(src,event_old,'')))<>length(event_old) THEN RAISE EXCEPTION 'ADMIN_CONFIRMATION_ENQUEUE_CONTRACT_DRIFT'; END IF;
 EXECUTE replace(src,event_old,event_new);
 SELECT pg_get_functiondef('platform_private.install_technician_card_events(text)'::regprocedure) INTO STRICT src;
 IF (length(src)-length(replace(src,rule_old,'')))<>length(rule_old) THEN RAISE EXCEPTION 'ADMIN_CONFIRMATION_TRIGGER_CONTRACT_DRIFT'; END IF;
 EXECUTE replace(src,rule_old,rule_new);
 FOR s IN SELECT runtime_schema FROM platform_private.tenants WHERE runtime_schema IS NOT NULL LOOP
   PERFORM platform_private.install_technician_card_events(s);
 END LOOP;
END $patch$;
NOTIFY pgrst,'reload schema';

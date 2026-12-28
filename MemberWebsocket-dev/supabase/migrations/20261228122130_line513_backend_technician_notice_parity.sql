-- #513: reserve a separate, truthful system audit provenance for a future
-- independently authorized backend confirmation, without enabling that
-- producer. Preserve all ACLs, old supervised trial behavior and existing
-- human confirmation routes. No clients receive a new write capability.
DO $patch$
DECLARE
 d text; s text;
 actor_old constant text := $old$    CASE WHEN p_actor='system:line-quoted-reply' THEN 'system' ELSE 'admin' END,
    CASE WHEN p_actor='system:line-quoted-reply' THEN 'line-quoted-reply' ELSE 'management-confirmation' END;$old$;
 actor_new constant text := $new$    CASE WHEN p_actor IN ('system:line-quoted-reply','system:line-backend-confirmation') THEN 'system' ELSE 'admin' END,
    CASE WHEN p_actor='system:line-quoted-reply' THEN 'line-quoted-reply'
     WHEN p_actor='system:line-backend-confirmation' THEN 'line-backend-confirmation' ELSE 'management-confirmation' END;$new$;
 projection_old constant text := $old$and (e.actor_role='frontdesk' or (e.actor_role='admin' and e.metadata->>'source'='management-confirmation'
             and left(b.request_id,5)='BOOK-' and b.member_id is not null and b.receipt_submission_id is null))
           and e.action='BOOKING_CONFIRMED' and e.result='success'$old$;
 projection_new constant text := $new$and (e.actor_role='frontdesk' or (e.actor_role='admin' and e.metadata->>'source'='management-confirmation'
             and left(b.request_id,5)='BOOK-' and b.member_id is not null and b.receipt_submission_id is null)
           or (e.actor_role='system' and e.actor_line_user_id='system:line-backend-confirmation'
             and e.metadata->>'source'='line-backend-confirmation' and b.confirmed_by=e.actor_line_user_id
             and left(b.request_id,5)='BOOK-' and b.member_id is not null and b.receipt_submission_id is null))
           and e.action='BOOKING_CONFIRMED' and e.result='success'$new$;
 event_old constant text := $old$(NEW.actor_role is distinct from 'frontdesk' and not
     (NEW.actor_role='admin' and coalesce(NEW.metadata->>'source','')='management-confirmation'))$old$;
 event_new constant text := $new$(NEW.actor_role is distinct from 'frontdesk' and not
     (NEW.actor_role='admin' and coalesce(NEW.metadata->>'source','')='management-confirmation') and not
     (NEW.actor_role='system' and NEW.actor_line_user_id='system:line-backend-confirmation'
      and coalesce(NEW.metadata->>'source','')='line-backend-confirmation'))$new$;
 rule_old constant text := $old$(new.actor_role = ''frontdesk'' or (new.actor_role = ''admin'' and new.metadata->>''source'' = ''management-confirmation'')) and new.action = ''BOOKING_CONFIRMED''$old$;
 rule_new constant text := $new$(new.actor_role = ''frontdesk'' or (new.actor_role = ''admin'' and new.metadata->>''source'' = ''management-confirmation'') or
   (new.actor_role = ''system'' and new.actor_line_user_id = ''system:line-backend-confirmation'' and new.metadata->>''source'' = ''line-backend-confirmation'')) and new.action = ''BOOKING_CONFIRMED''$new$;
BEGIN
 SELECT pg_get_functiondef('platform_private.confirm_authorized_merchant_booking(text,text,uuid,timestamptz,text,timestamptz)'::regprocedure) INTO STRICT d;
 IF length(d)-length(replace(d,actor_old,''))<>length(actor_old) THEN RAISE EXCEPTION 'LINE513_CANONICAL_AUDIT_DRIFT'; END IF;
 EXECUTE replace(d,actor_old,actor_new);
 SELECT pg_get_functiondef('platform_private.technician_booking_card_projection(uuid,uuid,text,text)'::regprocedure) INTO STRICT d;
 IF length(d)-length(replace(d,projection_old,''))<>length(projection_old) THEN RAISE EXCEPTION 'LINE513_TECHNICIAN_PROJECTION_DRIFT'; END IF;
 EXECUTE replace(d,projection_old,projection_new);
 SELECT pg_get_functiondef('platform_private.enqueue_technician_booking_notice()'::regprocedure) INTO STRICT d;
 IF length(d)-length(replace(d,event_old,''))<>length(event_old) THEN RAISE EXCEPTION 'LINE513_TECHNICIAN_EVENT_DRIFT'; END IF;
 EXECUTE replace(d,event_old,event_new);
 SELECT pg_get_functiondef('platform_private.install_technician_card_events(text)'::regprocedure) INTO STRICT d;
 IF length(d)-length(replace(d,rule_old,''))<>length(rule_old) THEN RAISE EXCEPTION 'LINE513_TECHNICIAN_INSTALLER_DRIFT'; END IF;
 EXECUTE replace(d,rule_old,rule_new);
 FOR s IN SELECT runtime_schema FROM platform_private.tenants WHERE runtime_schema IS NOT NULL LOOP
   PERFORM platform_private.install_technician_card_events(s);
 END LOOP;
END $patch$;
NOTIFY pgrst,'reload schema';

-- #448: for an accepted pair the other endpoint is the recipient, regardless
-- of who sent the invitation. The ordered pair is unique per business.
-- Preserve the original eligibility cutoff, per-recipient rates, NOWAIT
-- conflict handling, unique attribution, and historical correction snapshots.
-- No grants, new RPC, backfill, or change to the separate companion reward.
DO $upgrade$
DECLARE
 old_join constant text := 'JOIN %1$I.members a ON a.id=f.requested_by';
 other_endpoint constant text := 'JOIN %1$I.members a ON a.id=CASE WHEN f.member_a=b.id THEN f.member_b ELSE f.member_a END';
 trigger_sql text;
 installer_sql text;
 tenant_schema text;
BEGIN
 -- Tenant approval inserts the tenant and provisions its schema in one
 -- transaction. Reject an overlapping writer before enumerating businesses,
 -- and keep reads available. Retry the whole migration after it commits.
 LOCK TABLE platform_private.tenants IN SHARE MODE NOWAIT;
 -- Patch the two known definitions only. Abort on drift instead of silently
 -- installing different rules in preview and completion. The original
 -- provisioning chain already invokes this installer for new businesses.
 SELECT pg_get_functiondef('platform_private.install_booking_owner_friend_reward_preview(text)'::regprocedure)
 INTO installer_sql;
 SELECT pg_get_functiondef('platform_private.post_friend_booking_time_credit()'::regprocedure)
 INTO trigger_sql;
 installer_sql:=platform_private.friend_booking_bonus_replace_once(installer_sql,old_join,other_endpoint);
 trigger_sql:=platform_private.friend_booking_bonus_replace_once(trigger_sql,old_join,other_endpoint);
 -- Only the owner's actual first position can earn this benefit. A qualifying
 -- guest cannot turn an ordinary owner's appointment into an attribution.
 -- Retain qualified zero-minute attributions for later service corrections.
 trigger_sql:=platform_private.friend_booking_bonus_replace_once(trigger_sql,
   'AND o.service_recipient_member_id IS NULL',
   $gate$AND o.service_recipient_member_id IS NULL
       AND EXISTS (
         SELECT 1 FROM %1$I.booking_participants first_person
         JOIN %1$I.booking_settings cfg ON cfg.id=1
         JOIN %1$I.booking_technicians bt ON bt.id=first_person.technician_id
         WHERE first_person.booking_id=o.id AND first_person.position=1
           AND bt.id=ANY(cfg.primary_technician_ids)
           AND bt.is_active AND (to_jsonb(bt)->>'removed_at') IS NULL
       )$gate$);
 -- Pin the accepted relationship through commit. As with the member lock,
 -- a concurrent revocation must conflict, never queue behind another booking.
 trigger_sql:=platform_private.friend_booking_bonus_replace_once(trigger_sql,
   'FOR NO KEY UPDATE OF a NOWAIT','FOR NO KEY UPDATE OF a NOWAIT FOR SHARE OF f NOWAIT');
 EXECUTE installer_sql;
 EXECUTE trigger_sql;
 FOR tenant_schema IN SELECT runtime_schema FROM platform_private.tenants
    WHERE runtime_schema IS NOT NULL ORDER BY runtime_schema LOOP
   PERFORM platform_private.install_booking_owner_friend_reward_preview(tenant_schema);
 END LOOP;
END;
$upgrade$;

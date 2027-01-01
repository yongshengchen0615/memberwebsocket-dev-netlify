-- #489. The same schema-scoped service client as admin.member-records.list.
-- Find the 21 newest keys first. Only the first 20 need display details.
CREATE FUNCTION platform_private.install_member_usage_page(s text)
RETURNS void LANGUAGE plpgsql SET search_path='' AS $install$
BEGIN
 IF NOT EXISTS (SELECT FROM platform_private.tenants t WHERE t.runtime_schema=s
   AND s='business_'||replace(t.id::text,'-',''))
 THEN RAISE EXCEPTION 'PLATFORM_INVALID_BUSINESS_SCHEMA'; END IF;

 EXECUTE format($ddl$
  CREATE INDEX IF NOT EXISTS usage_presence_recent ON %1$I.audit_logs(created_at DESC,id DESC)
   WHERE target_type='member' AND action IN (
    'user.member.presence.online','user.member.presence.offline',
    'user.pointcard.presence.online','user.pointcard.presence.offline',
    'user.event.presence.online','user.event.presence.offline',
    'user.calendar.presence.online','user.calendar.presence.offline',
    'user.booking.presence.online','user.booking.presence.offline');
  CREATE INDEX IF NOT EXISTS usage_entries_recent ON %1$I.point_entries(created_at DESC,id DESC);
  CREATE INDEX IF NOT EXISTS usage_tickets_recent ON %1$I.point_tickets
    (coalesce(used_at,earned_at,updated_at,created_at) DESC,id DESC);
  CREATE INDEX IF NOT EXISTS usage_claims_recent ON %1$I.event_ticket_claims
    (coalesce(used_at,claimed_at,updated_at,created_at) DESC,id DESC);
  CREATE INDEX IF NOT EXISTS usage_bookings_recent ON %1$I.bookings
    (coalesce(completed_at,cancelled_at,rejected_at,confirmed_at,updated_at,created_at) DESC,id DESC);
  CREATE INDEX IF NOT EXISTS usage_calendar_recent ON %1$I.calendar_items
    (starts_on DESC,id DESC) WHERE source_event_ticket_id IS NOT NULL;

  -- SQL-language functions plan with unknown parameters. Here a custom plan
  -- lets PostgreSQL seek to the current key and skip closed sources entirely.
  CREATE OR REPLACE FUNCTION %1$I.member_usage_page(
   p_line_user_id text,p_filter text,p_subfilter text,p_before jsonb,p_features jsonb
  ) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' SET timezone='UTC'
  SET plan_cache_mode='force_custom_plan' AS $page$
  BEGIN
   RETURN (
   WITH eligible AS NOT MATERIALIZED (
    SELECT m.id,m.line_user_id,m.member_code FROM %1$I.members m
    WHERE m.is_test_account=false AND (p_line_user_id IS NULL OR m.line_user_id=p_line_user_id)
   ), boundary AS NOT MATERIALIZED (
    SELECT coalesce((p_before->>0)::timestamptz,'infinity') stamp,
     (p_before->>1)::int kind,(p_before->>2)::uuid rid,p_before->>3 code
   ), keys(stamp,kind,rid,code) AS MATERIALIZED (
    -- Compare within each indexed source before joining the member. On a
    -- timestamp tie, lower source numbers follow the cursor; higher ones precede it.
    (SELECT a.created_at,1,a.id,m.member_code
     FROM %1$I.audit_logs a JOIN eligible m ON m.line_user_id=a.target_id CROSS JOIN boundary b
     WHERE p_filter IN ('all','presence') AND a.target_type='member' AND a.action IN (
      'user.member.presence.online','user.member.presence.offline',
      'user.pointcard.presence.online','user.pointcard.presence.offline',
      'user.event.presence.online','user.event.presence.offline',
      'user.calendar.presence.online','user.calendar.presence.offline',
      'user.booking.presence.online','user.booking.presence.offline')
     AND (p_subfilter='all' OR split_part(a.action,'.',4)=p_subfilter)
     AND CASE WHEN b.kind>1 THEN a.created_at<=b.stamp
              WHEN b.kind=1 THEN (a.created_at,a.id)<(b.stamp,b.rid)
              ELSE a.created_at<b.stamp END
     ORDER BY 1 DESC,3 DESC LIMIT 21)
    UNION ALL
    (SELECT e.created_at,2,e.id,m.member_code
     FROM %1$I.point_entries e JOIN eligible m ON m.id=e.member_id CROSS JOIN boundary b
     WHERE p_filter IN ('all','pointCards') AND p_features->'points'='true'::jsonb
     AND (p_subfilter='all' OR p_subfilter=CASE
      WHEN e.entry_type='grant' AND e.reference_type='booking' THEN 'booking_reward'
      WHEN e.entry_type='grant' AND e.reference_type='calendar_bonus' THEN 'calendar_bonus'
      WHEN e.entry_type='redemption' THEN 'redeem'
      WHEN e.entry_type IN ('grant','redeem','earn','adjustment','booking_reward','calendar_bonus','transfer_in','transfer_out') THEN e.entry_type
      ELSE 'other' END)
     AND CASE WHEN b.kind>2 THEN e.created_at<=b.stamp
              WHEN b.kind=2 THEN (e.created_at,e.id)<(b.stamp,b.rid)
              ELSE e.created_at<b.stamp END
     ORDER BY 1 DESC,3 DESC LIMIT 21)
    UNION ALL
    (SELECT coalesce(t.used_at,t.earned_at,t.updated_at,t.created_at),3,t.id,m.member_code
     FROM %1$I.point_tickets t JOIN eligible m ON m.id=t.member_id CROSS JOIN boundary b
     WHERE p_filter IN ('all','pointCards') AND p_features->'points'='true'::jsonb
     AND p_subfilter IN ('all','point_ticket')
     AND CASE WHEN b.kind>3 THEN coalesce(t.used_at,t.earned_at,t.updated_at,t.created_at)<=b.stamp
              WHEN b.kind=3 THEN (coalesce(t.used_at,t.earned_at,t.updated_at,t.created_at),t.id)<(b.stamp,b.rid)
              ELSE coalesce(t.used_at,t.earned_at,t.updated_at,t.created_at)<b.stamp END
     ORDER BY 1 DESC,3 DESC LIMIT 21)
    UNION ALL
    (SELECT coalesce(c.used_at,c.claimed_at,c.updated_at,c.created_at),4,c.id,m.member_code
     FROM %1$I.event_ticket_claims c JOIN eligible m ON m.id=c.member_id CROSS JOIN boundary b
     WHERE p_filter IN ('all','eventTickets') AND p_features->'events'='true'::jsonb
     AND (p_subfilter='all' OR p_subfilter=CASE WHEN c.ticket_type IN ('coupon','lottery','referral','membership_join')
          THEN c.ticket_type ELSE 'other' END)
     AND CASE WHEN b.kind>4 THEN coalesce(c.used_at,c.claimed_at,c.updated_at,c.created_at)<=b.stamp
              WHEN b.kind=4 THEN (coalesce(c.used_at,c.claimed_at,c.updated_at,c.created_at),c.id)<(b.stamp,b.rid)
              ELSE coalesce(c.used_at,c.claimed_at,c.updated_at,c.created_at)<b.stamp END
     ORDER BY 1 DESC,3 DESC LIMIT 21)
    UNION ALL
    -- One calendar item can belong to many members. Their unique codes break
    -- that tie without including a private LINE identity in the cursor.
    (SELECT i.starts_on::timestamptz,5,i.id,m.member_code
     -- Multiple physical gifts for a single campaign still link one activity per member.
     FROM %1$I.calendar_items i JOIN eligible m ON EXISTS (
       SELECT FROM %1$I.event_ticket_claims c WHERE c.event_ticket_id=i.source_event_ticket_id AND c.member_id=m.id
     ) CROSS JOIN boundary b
     WHERE p_filter IN ('all','calendar') AND p_features->'calendar'='true'::jsonb
     AND i.source_event_ticket_id IS NOT NULL
     AND (p_subfilter='all' OR p_subfilter=CASE WHEN i.item_type IN ('event','holiday') THEN i.item_type ELSE 'other' END)
     AND i.starts_on<=b.stamp AND (i.starts_on,5,i.id,m.member_code)<(b.stamp,b.kind,b.rid,b.code)
     ORDER BY i.starts_on DESC,i.id DESC,m.member_code DESC LIMIT 21)
    UNION ALL
    (SELECT coalesce(r.completed_at,r.cancelled_at,r.rejected_at,r.confirmed_at,r.updated_at,r.created_at),6,r.id,m.member_code
     FROM %1$I.bookings r JOIN eligible m ON m.id=r.member_id CROSS JOIN boundary b
     WHERE p_filter IN ('all','bookings') AND p_features->'booking'='true'::jsonb
     AND (p_subfilter='all' OR p_subfilter=CASE
      WHEN r.status='cancel_requested' OR (r.status IN ('pending','confirmed') AND r.cancellation_requested_at IS NOT NULL
        AND r.cancellation_reviewed_at IS NULL) THEN 'cancellation_requested'
      WHEN r.status IN ('pending','confirmed','cancelled','completed','rejected','no_show') THEN r.status
      ELSE 'other' END)
     AND CASE WHEN b.kind>6 THEN coalesce(r.completed_at,r.cancelled_at,r.rejected_at,r.confirmed_at,r.updated_at,r.created_at)<=b.stamp
              WHEN b.kind=6 THEN (coalesce(r.completed_at,r.cancelled_at,r.rejected_at,r.confirmed_at,r.updated_at,r.created_at),r.id)<(b.stamp,b.rid)
              ELSE coalesce(r.completed_at,r.cancelled_at,r.rejected_at,r.confirmed_at,r.updated_at,r.created_at)<b.stamp END
     ORDER BY 1 DESC,3 DESC LIMIT 21)
    ORDER BY 1 DESC,2 DESC,3 DESC,4 DESC LIMIT 21
   ), visible AS MATERIALIZED (
    SELECT * FROM keys ORDER BY stamp DESC,kind DESC,rid DESC,code DESC LIMIT 20
   )
   SELECT jsonb_build_object(
    'next',CASE WHEN (SELECT count(*) FROM keys)>20 THEN
     (SELECT jsonb_build_array(stamp,kind,rid,code) FROM visible ORDER BY stamp,kind,rid,code LIMIT 1) END,
    'items',coalesce(jsonb_agg(
     -- A calendar item has a civil date, never an invented time of day.
     jsonb_build_object('displayName',m.display_name,'memberCode',m.member_code,'occurredAt',
       CASE WHEN v.kind=5 THEN to_jsonb(v.stamp::date) ELSE to_jsonb(v.stamp) END) ||
     CASE v.kind
      WHEN 1 THEN (SELECT jsonb_build_object('recordId','presence:'||a.id,'recordCategory','presence',
        'event',split_part(a.action,'.',4),'surface',CASE split_part(a.action,'.',2) WHEN 'pointcard' THEN 'points'
         ELSE split_part(a.action,'.',2) END,'reason',left(a.detail->>'reason',30))
       FROM %1$I.audit_logs a WHERE a.id=v.rid)
      WHEN 2 THEN (SELECT jsonb_build_object('recordId','point-entry:'||e.id,'recordCategory','pointCards',
        'recordType','point_entry','title',coalesce(card.title,'集點卡'),'cardId',card.card_id,'amount',e.amount,
        'entryType',e.entry_type,'note',e.note,'referenceType',e.reference_type,'referenceId',e.reference_id)
       FROM %1$I.point_entries e LEFT JOIN %1$I.point_cards card ON card.id=e.point_card_id WHERE e.id=v.rid)
      WHEN 3 THEN (SELECT jsonb_build_object('recordId','point-ticket:'||t.id,'recordCategory','pointCards',
        'recordType','point_ticket','title',t.ticket_title,'cardTitle',card.title,'ticketType',t.ticket_type,
        'status',t.status,'pointsSpent',t.points_spent,'earnedAt',coalesce(t.earned_at,t.created_at),
        'usedAt',t.used_at,'result',t.result)
       FROM %1$I.point_tickets t LEFT JOIN %1$I.point_cards card ON card.id=t.point_card_id WHERE t.id=v.rid)
      WHEN 4 THEN (SELECT jsonb_build_object('recordId','event-ticket:'||c.id,'recordCategory','eventTickets',
        'claimId',c.claim_id,'eventTicketId',c.event_ticket_id,'title',c.ticket_title,'ticketType',c.ticket_type,
        'status',c.status,'claimedAt',coalesce(c.claimed_at,c.created_at),'usedAt',c.used_at,'result',c.result,
        'sourceLabel',CASE WHEN to_jsonb(c)->'administrator_issued'='true'::jsonb THEN '管理員發放' END)
       FROM %1$I.event_ticket_claims c WHERE c.id=v.rid)
      WHEN 5 THEN (SELECT jsonb_build_object('recordId','calendar:'||i.calendar_item_id||':'||v.code,
        'recordCategory','calendar','calendarItemId',i.calendar_item_id,'title',i.title,'itemType',i.item_type,
        'status',i.status,'startsOn',i.starts_on,'endsOn',i.ends_on) ||
        CASE WHEN p_features->'events'='true'::jsonb THEN jsonb_build_object('relatedTicketTitle',c.ticket_title,
         'relatedTicketStatus',c.status,'relatedClaimId',c.claim_id) ELSE '{}'::jsonb END
       -- The prior descending claims map kept the oldest linked claim per campaign.
       FROM %1$I.calendar_items i LEFT JOIN LATERAL (
         SELECT ticket_title,status,claim_id FROM %1$I.event_ticket_claims
         WHERE event_ticket_id=i.source_event_ticket_id AND member_id=m.id AND p_features->'events'='true'::jsonb
         ORDER BY created_at,id LIMIT 1
       ) c ON true WHERE i.id=v.rid)
      WHEN 6 THEN (SELECT jsonb_build_object('recordId','booking:'||r.id,'recordCategory','bookings',
        'bookingId',r.id,'requestId',r.request_id,'title',coalesce(svc.title,'預約'),'technicianName',tech.name,
        'bookingDate',r.booking_date,'startAt',r.start_at,'endAt',r.end_at,'startTime',r.start_time,'endTime',r.end_time,
        'status',r.status,'memberNote',r.member_note,'totalDurationMinutes',r.total_duration_minutes,'partySize',r.party_size,
        'confirmedAt',r.confirmed_at,'rejectedAt',r.rejected_at,'cancelledAt',r.cancelled_at,'completedAt',r.completed_at,
        'cancellationRequestedAt',r.cancellation_requested_at,'cancellationReviewedAt',r.cancellation_reviewed_at,
        'cancellationDecision',r.cancellation_decision,'createdAt',r.created_at,
        'settlement',CASE WHEN st.booking_id IS NOT NULL THEN jsonb_build_object('serviceMinutes',st.service_minutes,
          'rewardDetails',CASE WHEN p_features->'points'='true'::jsonb THEN st.reward_details END,'createdAt',st.created_at) END,
        'participants',(SELECT jsonb_agg(jsonb_build_object('position',p.position,'technicianName',pt.name,'items',
           (SELECT jsonb_agg(jsonb_build_object('title',pi.service_title,'durationMinutes',pi.unit_duration_minutes,
             'priceAmount',pi.unit_price_amount,'quantity',pi.quantity))
            FROM %1$I.booking_participant_items pi WHERE pi.participant_id=p.id)) ORDER BY p.position)
          FROM %1$I.booking_participants p LEFT JOIN %1$I.booking_technicians pt ON pt.id=p.technician_id WHERE p.booking_id=r.id))
       FROM %1$I.bookings r LEFT JOIN %1$I.booking_services svc ON svc.id=r.service_id
       LEFT JOIN %1$I.booking_technicians tech ON tech.id=r.technician_id
       LEFT JOIN %1$I.booking_completion_settlements st ON st.booking_id=r.id AND st.member_id=m.id WHERE r.id=v.rid)
     END ORDER BY v.stamp DESC,v.kind DESC,v.rid DESC,v.code DESC),'[]'::jsonb))
   FROM visible v JOIN %1$I.members m ON m.member_code=v.code
   );
  END $page$;
  REVOKE ALL ON FUNCTION %1$I.member_usage_page(text,text,text,jsonb,jsonb) FROM PUBLIC,anon,authenticated;
  GRANT EXECUTE ON FUNCTION %1$I.member_usage_page(text,text,text,jsonb,jsonb) TO service_role;
 $ddl$,s);
END $install$;
REVOKE ALL ON FUNCTION platform_private.install_member_usage_page(text) FROM PUBLIC,anon,authenticated,service_role;

DO $upgrade$
DECLARE s text;
BEGIN
 LOCK TABLE platform_private.tenants IN SHARE ROW EXCLUSIVE MODE;
 FOR s IN SELECT runtime_schema FROM platform_private.tenants WHERE runtime_schema IS NOT NULL ORDER BY runtime_schema LOOP
  PERFORM platform_private.install_member_usage_page(s);
 END LOOP;
END $upgrade$;

ALTER FUNCTION public.platform_provision_business(uuid) RENAME TO platform_provision_before_member_usage;
REVOKE ALL ON FUNCTION public.platform_provision_before_member_usage(uuid) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.platform_provision_business(p_tenant_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $provision$
BEGIN
 PERFORM public.platform_provision_before_member_usage(p_tenant_id);
 PERFORM platform_private.install_member_usage_page(t.runtime_schema) FROM platform_private.tenants t WHERE t.id=p_tenant_id;
END $provision$;
REVOKE ALL ON FUNCTION public.platform_provision_business(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.platform_provision_business(uuid) TO service_role;

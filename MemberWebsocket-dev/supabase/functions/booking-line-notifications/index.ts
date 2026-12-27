import { businessEnv, businessContext, serveBusiness } from '../_shared/business-runtime.ts';
import { directFrontdeskCancellationEnabled } from '../_shared/frontdesk-cancellation-mode.mjs';
import { frontdeskRouteForStore, isAdminNewBooking, loadAdminCopyText, loadAdminMemberCancellationCopyMode } from "./booking-actions.ts";
import { loadMemberPendingBookingDetails } from './pending-details.mjs';
import { enrichBookingLineNotice, loadBookingLineParticipantDisplay, renderBookingLineParticipantDisplay } from './participant-display.mjs';
import { completionSummary } from "./completion-summary.ts";
import { createClient } from '../_shared/business-runtime.ts';
import { buildBookingFlexMessage, deliver, secureEqual } from './delivery.ts';
import { hasMemberBookingEditSections, isMemberBookingEditEvent, sharedFrontdeskDeliveryJob, sharedFrontdeskOperationsNotice } from './shared-frontdesk-notice.mjs';
import { deliverTechnicianBookingNotice } from './technician-notice.mjs';
import { loadBookingReminderMessage } from './reminder.ts';
import {
  isUsableEventClaim,
  isUsablePointCard,
  loadBookingConfirmationBenefits,
  taipeiDate,
} from './benefits.ts';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
});

serveBusiness('booking-line-notifications',async (request: Request) => {
  if (request.method !== 'POST') return json({ ok: false }, 405);
  const suppliedSecret = request.headers.get('x-dispatch-secret') || '';
  if (!suppliedSecret || suppliedSecret.length > 200) return json({ ok: false }, 401);
  try {
    const db = createClient(businessEnv('SUPABASE_URL') || '', businessEnv('SUPABASE_SERVICE_ROLE_KEY') || '', {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const config = await db.rpc('booking_notification_config');
    if (config.error) return json({ ok: false }, 503);
    const expectedSecret = config.data?.BOOKING_NOTIFICATION_DISPATCH_SECRET || '';
    if (!expectedSecret || !secureEqual(expectedSecret, suppliedSecret)) return json({ ok: false }, 401);

    const body = await request.json().catch(() => ({} as Record<string, unknown>));
    if (body && typeof body === 'object' && !Array.isArray(body) && body.action === 'preview-confirmation') {
      const requestedBookingId = String(body.bookingId || '').trim();
      if (requestedBookingId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestedBookingId)) {
        return json({ ok: false, error: { code: 'INVALID_BOOKING_ID' } }, 400);
      }

      const preview = await db.rpc('booking_notification_confirmation_preview_job', {
        p_booking_id: requestedBookingId || null,
      });
      if (preview.error) return json({ ok: false }, 503);
      const job = preview.data;
      if (!job?.id || !job?.booking_id) {
        return json({ ok: false, error: { code: 'PREVIEW_JOB_NOT_FOUND' } }, 404);
      }

      const benefits = await loadBookingConfirmationBenefits(db, job);
      const displayText = await enrichBookingLineNotice(db, job.booking_id, job.message_text);
      const flex = buildBookingFlexMessage({ ...job, message_text: displayText, benefits });
      const bodyContents = Array.isArray((flex.contents?.body as any)?.contents)
        ? (flex.contents.body as any).contents
        : [];

      return json({
        ok: true,
        data: {
          productionMember: true,
          flexType: flex.type,
          altTextPresent: Boolean(flex.altText),
          entitlementSectionCount: 0,
          pointTicketCount: benefits.pointTickets.length,
          eventTicketCount: benefits.eventTickets.length,
          tierActivityCount: benefits.tierActivities.length,
          tierLabel: benefits.tierLabel,
          emptyCategories: [
            benefits.pointTickets.length === 0 ? 'pointTickets' : '',
            benefits.eventTickets.length === 0 ? 'eventTickets' : '',
            benefits.tierActivities.length === 0 ? 'tierActivities' : '',
          ].filter(Boolean),
        },
      });
    }

    if (body && typeof body === 'object' && !Array.isArray(body) && body.action === 'self-test-confirmation') {
      const preview = await db.rpc('booking_notification_confirmation_preview_job', { p_booking_id: null });
      if (preview.error) return json({ ok: false }, 503);

      let productionMember = false;
      let contractSource = 'synthetic-contract';
      let job: any = preview.data;
      let benefits: { pointTickets: string[]; eventTickets: string[]; tierActivities: string[]; tierLabel: string };

      if (job?.id && job?.booking_id) {
        productionMember = true;
        contractSource = 'live-preview';
        benefits = await loadBookingConfirmationBenefits(db, job);
      } else {
        // Clean/reset environments intentionally have no production booking rows.
        // Keep the self-test meaningful without writing fake production data or sending LINE.
        job = {
          id: '00000000-0000-4000-8000-000000000001',
          booking_id: '00000000-0000-4000-8000-000000000002',
          recipient: 'U00000000000000000000000000000000',
          message_text: ['【預約確認】', '日期：2099/01/01', '時段：10:00', '服務：E2E production contract'].join('\n'),
          channel: 'member',
          attempt_count: 1,
          event_key: 'self-test:confirmed:contract',
        };
        benefits = {
          pointTickets: ['E2E 集點券｜有效至 2099/01/31'],
          eventTickets: ['E2E 活動券｜2099/01/01'],
          tierActivities: ['E2E 階級活動｜2099/01/01'],
          tierLabel: 'E2E 測試階級',
        };
      }

      const previewJob = productionMember
        ? { ...job, message_text: await enrichBookingLineNotice(db, job.booking_id, job.message_text) }
        : job;
      const realFlex = buildBookingFlexMessage({ ...previewJob, benefits });
      const emptyFlex = buildBookingFlexMessage({ ...previewJob, benefits: { pointTickets: [], eventTickets: [], tierActivities: [], tierLabel: benefits.tierLabel } });
      const emptySerialized = JSON.stringify(emptyFlex);
      const emptyStateMatches = emptySerialized.match(/目前無可用項目/g)?.length || 0;
      const today = taipeiDate();
      const expiredPointExcluded = !isUsablePointCard({ status: 'active', expiry_mode: 'date', expires_on: '2000-01-01' }, today);
      const expiredEventExcluded = !isUsableEventClaim({
        status: 'claimed',
        event_tickets: { status: 'active', deleted_at: null, starts_on: '1999-01-01', ends_on: '2000-01-01', allowed_tier_keys: ['general', 'silver', 'gold', 'platinum'] },
      }, 'silver', today);

      const retryKeys: string[] = [];
      let sendAttempt = 0;
      const fakeSend = (async (_input: RequestInfo | URL, init?: RequestInit) => {
        retryKeys.push(new Headers(init?.headers).get('X-Line-Retry-Key') || '');
        sendAttempt += 1;
        return sendAttempt === 1
          ? new Response('', { status: 500, headers: { 'x-line-request-id': 'self-test-failed' } })
          : new Response('', { status: 200, headers: { 'x-line-request-id': 'self-test-ok' } });
      }) as typeof fetch;

      const failed = await deliver({ ...previewJob, benefits }, 'self-test-token', fakeSend);
      const retried = await deliver({ ...previewJob, benefits }, 'self-test-token', fakeSend);
      const retryKeyStable = retryKeys.length === 2 && retryKeys[0] === job.id && retryKeys[1] === job.id;

      return json({
        ok: true,
        data: {
          productionContract: true,
          contractSource,
          productionMember,
          productionPreview: {
            flexType: realFlex.type,
            altTextPresent: Boolean(realFlex.altText),
            pointTicketCount: benefits.pointTickets.length,
            eventTicketCount: benefits.eventTickets.length,
            tierActivityCount: benefits.tierActivities.length,
            tierLabel: benefits.tierLabel,
          },
          emptyEntitlements: { emptyStateSections: emptyStateMatches, passed: emptyStateMatches === 0 },
          expiredExclusion: { pointTicketPassed: expiredPointExcluded, eventTicketPassed: expiredEventExcluded, passed: expiredPointExcluded && expiredEventExcluded },
          retrySemantics: {
            firstRetryable: failed.accepted === false && failed.retryable === true && failed.status === 500,
            retryAccepted: retried.accepted === true && retried.status === 200,
            retryKeyStable,
            passed: failed.accepted === false && failed.retryable === true && failed.status === 500
              && retried.accepted === true && retried.status === 200 && retryKeyStable,
          },
        },
      });
    }

    // Never accept caller-provided recipient, message, channel or token for actual delivery.
    // Replicate new owner-admin notices to approved, independently bound
    // notification-only managers before claiming the durable outbox.
    // Repeating a wake is idempotent due to the existing unique event/recipient key.
    const fanout=await db.rpc('platform_notification_admin_fanout');
    if(fanout.error)return json({ok:false,error:{code:'NOTIFICATION_FANOUT_UNAVAILABLE'}},503);
    let claim = await db.rpc('claim_booking_notifications_v3', { p_limit: 20 });
    if (claim.error?.code === 'PGRST202') claim = await db.rpc('claim_booking_notifications_v2', { p_limit: 20 });
    // A missing RPC is proven not executed; do not retry a failed/uncertain claim.
    if (claim.error?.code === 'PGRST202') claim = await db.rpc('claim_booking_notifications', { p_limit: 20 });
    if (claim.error) return json({ ok: false }, 503);
    const jobs = claim.data || [];
    let accepted = 0;
    let failed = 0;
    let skipped = 0;
    // Deduplicate trusted booking reads across member/admin/frontdesk outbox jobs.
    // This cache lives only for the bounded claim batch, never across requests.
    const participantDisplayCache = new Map<string, Promise<any[]>>();
    // Bounded parallel work finishes comfortably inside the two-minute claim lease.
    for (let offset = 0; offset < jobs.length; offset += 5) {
      await Promise.all(jobs.slice(offset, offset + 5).map(async (job: any) => {
        // Technician notices are a separate, fail-closed purpose. Keep this
        // before ALL customer detail reads, tokens and rich-card rendering.
        if (job.channel==='technician') {
          const key=String(job.event_key||'');
          const route=key.startsWith('admin-cancel:technician:') ? 'platform_admin_technician_cancel_delivery'
            : key.startsWith('admin-edit:technician:') ? 'platform_admin_technician_edit_delivery'
            : 'platform_technician_booking_delivery';
          const current=await db.rpc(route,{p_id:job.id,p_attempt:job.attempt_count});
          if (current.error) { failed++; return; } // Keep the lease retryable.
          if (current.data?.leaseExpired===true) return;
          if (!current.data) {
            const dropped=await db.from('notice_outbox').update({status:'skipped',last_error:'TECHNICIAN_ASSIGNMENT_OR_ROUTE_CHANGED'})
              .eq('id',job.id).eq('status','sending').eq('attempt_count',job.attempt_count)
              .gt('next_attempt_at',new Date().toISOString()).select('id');
            if (dropped.error || dropped.data?.length!==1) failed++;
            else skipped++;
            return;
          }
          if (!Number.isFinite(current.data.leaseUntil) || current.data.leaseUntil<=Date.now()) return;
          const result=await deliverTechnicianBookingNotice(job.id,current.data);
          const finish=await db.rpc('finish_booking_notification',{
            p_id:job.id,p_attempt:job.attempt_count,p_accepted:result.accepted,
            p_retryable:result.retryable,p_status:result.status,p_line_request_id:result.lineRequestId,
          });
          if (result.accepted && !finish.error && finish.data) accepted++;
          else failed++;
          return;
        }
        if (job.channel==='shared_frontdesk') {
          // Authorize the exact tenant lease and current recipient before any
          // booking detail loads. The route has no fallback or rich payload.
          const current=await db.rpc('platform_shared_frontdesk_notice_delivery',{p_id:job.id,p_attempt:job.attempt_count});
          if (current.error) { failed++; return; }
          const notice=current.data&&sharedFrontdeskOperationsNotice(job,current.data);
          if (!notice) {
            const dropped=await db.from('notice_outbox').update({status:'skipped',last_error:'SHARED_FRONTDESK_NOTICE_UNAUTHORIZED'})
              .eq('id',job.id).eq('status','sending').eq('attempt_count',job.attempt_count).select('id');
            if (dropped.error || dropped.data?.length!==1) failed++;
            else skipped++;
            return;
          }
          const result=await deliver(notice,current.data.token||'');
          const finish=await db.rpc('finish_booking_notification',{
            p_id:job.id,p_attempt:job.attempt_count,p_accepted:result.accepted,
            p_retryable:result.retryable,p_status:result.status,p_line_request_id:result.lineRequestId,
          });
          if (result.accepted && !finish.error && finish.data) accepted++;
          else failed++;
          return;
        }
        if (job.channel === 'admin' ? config.data.ADMIN_NOTIFICATIONS_DISABLED : job.channel === 'frontdesk' ? config.data.FRONTDESK_NOTIFICATIONS_DISABLED : config.data.MEMBER_NOTIFICATIONS_DISABLED) {
          const suppressed = await db.from('notice_outbox').update({status:'skipped',last_error:'NOTIFICATIONS_DISABLED'})
            .eq('id',job.id).eq('status','sending').eq('attempt_count',job.attempt_count).select('id');
          if (suppressed.error || suppressed.data?.length !== 1) failed++;
          else skipped++;
          return;
        }
        // Defense in depth: never allow a claimed legacy/manual outbox row to send LINE for a test member.
        const testGuard = await db.rpc('skip_booking_notification_for_test_member', {
          p_id: job.id,
          p_attempt: job.attempt_count,
        });
        if (testGuard.error) {
          failed++;
          return;
        }
        if (testGuard.data === true) {
          skipped++;
          return;
        }

        // Recheck current booking state and the actual start immediately before LINE delivery.
        const reminderGuard = await db.rpc('skip_invalid_booking_reminder', {
          p_id: job.id,
          p_attempt: job.attempt_count,
        });
        if (reminderGuard.error) {
          failed++;
          return;
        }
        if (reminderGuard.data === true) {
          skipped++;
          return;
        }

        // A queued pending acknowledgement must not arrive after confirmation or cancellation.
        // Verify recipient ownership before reading any private participant details.
        let memberPendingDetails = '';
        if (job.channel === 'member' && (String(job.event_key || '').endsWith(':created:member') || String(job.event_key || '').endsWith(':member-pending'))) {
          if (!job.booking_id) { failed++; return; }
          const pending = await db.from('bookings')
            .select('status,members!bookings_member_id_fkey(line_user_id,status,is_test_account)')
            .eq('id', job.booking_id).maybeSingle();
          if (pending.error) { failed++; return; }
          if (pending.data?.status !== 'pending') {
            const skippedRow = await db.from('notice_outbox')
              .update({ status: 'skipped', last_error: 'BOOKING_NO_LONGER_PENDING' })
              .eq('id', job.id).eq('status', 'sending').eq('attempt_count', job.attempt_count).select('id');
            if (skippedRow.error || skippedRow.data?.length !== 1) failed++;
            else skipped++;
            return;
          }
          const member = Array.isArray(pending.data.members) ? pending.data.members[0] : pending.data.members;
          if (member?.line_user_id !== job.recipient || member?.status !== 'active' || member?.is_test_account === true) {
            const skippedRow = await db.from('notice_outbox')
              .update({ status: 'skipped', last_error: 'BOOKING_RECIPIENT_UNAUTHORIZED' })
              .eq('id', job.id).eq('status', 'sending').eq('attempt_count', job.attempt_count).select('id');
            if (skippedRow.error || skippedRow.data?.length !== 1) failed++;
            else skipped++;
            return;
          }
          // Creation notices are enqueued before participant rows exist, so
          // only those require post-commit enrichment. Modification notices
          // already include all participant blocks from the deferred SQL trigger.
          // Appending again would show duplicate people, services and amounts.
          if (String(job.event_key || '').endsWith(':created:member')) {
            try {
              memberPendingDetails = await loadMemberPendingBookingDetails(db, job.booking_id);
            } catch {
              // Leave the claimed job retryable instead of sending a partial notice.
              failed++;
              return;
            }
          }
        }


        let verifiedAdminRecipient: string | null = null;
        let adminCopyLiffId = '';
        let adminCopyAllowed = false;
        if (job.channel === 'admin') {
          // Private queue stores the management identity, not the OA recipient.
          // Never send to that identity unless its current merchant-specific
          // LINE notification binding is independently authenticated.
          const bound = await db.rpc('platform_notification_delivery_recipient', {p_actor:job.recipient});
          if (bound.error) { failed++; return; }
          if (!/^U[0-9a-f]{32}$/.test(bound.data?.recipientId || '')) {
            const dropped = await db.from('notice_outbox')
              .update({status:'skipped',last_error:'ADMIN_RECIPIENT_UNBOUND_OR_REVOKED'})
              .eq('id',job.id).eq('status','sending').eq('attempt_count',job.attempt_count).select('id');
            if(dropped.error||dropped.data?.length!==1)failed++;else skipped++;
            return;
          }
          verifiedAdminRecipient=bound.data.recipientId;
          adminCopyLiffId = typeof bound.data.adminLiffId === 'string' ? bound.data.adminLiffId : '';
          adminCopyAllowed = bound.data.bookingCopyAllowed === true;
        }
        let token = job.channel === 'admin' ? config.data.LINE_BOOKING_ADMIN_CHANNEL_ACCESS_TOKEN : job.channel === 'frontdesk' ? config.data.LINE_BOOKING_FRONTDESK_CHANNEL_ACCESS_TOKEN : config.data.LINE_BOOKING_MEMBER_CHANNEL_ACCESS_TOKEN;
        let deliveryJob = {
          ...(memberPendingDetails ? { ...job, message_text: `${job.message_text}\n\n${memberPendingDetails}` } : job),
          frontdeskDirectCancellation: directFrontdeskCancellationEnabled(businessContext()),
        };
        let skipLiveParticipantDetails = false;
        if(job.channel==='frontdesk'){
          const current=await db.rpc('platform_frontdesk_delivery',{p_actor:job.recipient,p_id:job.id,p_attempt:job.attempt_count});
          if(current.error){failed++;return;}
          if(current.data?.allowed!==true){
            const skippedRow=await db.from('notice_outbox').update({status:'skipped',last_error:'FRONTDESK_ACCESS_REVOKED'}).eq('id',job.id).eq('status','sending').eq('attempt_count',job.attempt_count).select('id');
            if(skippedRow.error||skippedRow.data?.length!==1)failed++;else skipped++;
            return;
          }
          const entry=current.data;
          // An explicitly selected source never falls back to the tenant's old OA.
          if(entry.mode)token=entry.token||'';
          if(entry.mode==='default'||entry.mode==='borrowed'){
            // Never forward queued rich frontdesk payload (customer fields),
            // booking ID, or participant enrichment to a differently owned OA.
            const result=await deliver(sharedFrontdeskDeliveryJob(job,entry),token||'');
            const finish=await db.rpc('finish_booking_notification',{
              p_id:job.id,p_attempt:job.attempt_count,p_accepted:result.accepted,
              p_retryable:result.retryable,p_status:result.status,p_line_request_id:result.lineRequestId,
            });
            if(result.accepted&&!finish.error&&finish.data)accepted++;
            else failed++;
            return;
          }
          const params=new URLSearchParams({business:entry.business,bookingId:job.booking_id});
          deliveryJob={...job,frontdeskCanReview:entry.permissionMode==='review',frontdeskUri:`https://liff.line.me/${entry.liffId}?${params}`};
          if (entry.memberBookingEditEvent === true && isMemberBookingEditEvent(job.event_key,job.booking_id)) {
            skipLiveParticipantDetails = true;
            if (entry.permissionMode !== 'review') {
              deliveryJob=sharedFrontdeskDeliveryJob(job,entry);
            } else if (hasMemberBookingEditSections(entry.memberBookingEditMessage)) {
              deliveryJob={...deliveryJob,message_text:entry.memberBookingEditMessage,memberBookingEditComparison:true};
            } else {
              // Do not construct a historical side from a legacy job or live participants.
              deliveryJob={...deliveryJob,message_text:'【修改預約】\n這筆改單未保留原預約資料，請到櫃檯查看。'};
            }
          }
        }
        if (job.channel === 'member' && String(job.event_key || '').includes(':completed:') && job.booking_id) {
          const settlement = await db.from('booking_completion_settlements')
            .select('service_minutes,reward_details,correction_context')
            .eq('booking_id', job.booking_id)
            .maybeSingle();
          if (!settlement.error && settlement.data) {
            const delegate=await db.from('friend_booking_rewards').select('service_minutes,reward_details').eq('booking_id',job.booking_id).maybeSingle();
            if(delegate.error){failed++;return;}
            const suffix=completionSummary(settlement.data,delegate.data);
            const base = String(job.message_text || '');
            const maxBaseLength = Math.max(0, 2200 - suffix.length - 1);
            deliveryJob = { ...job, message_text: `${base.slice(0, maxBaseLength)}\n${suffix}` };
          }
        }
        const adminCancellationCopy=verifiedAdminRecipient
          ? await loadAdminMemberCancellationCopyMode(db,job).catch(()=>null) : null;
        if (isAdminNewBooking(job)||adminCancellationCopy) {
          deliveryJob = { ...deliveryJob, adminCopyLiffId, adminCopyAllowed,
            ...(adminCancellationCopy ? {adminMemberCancellationCopy:adminCancellationCopy} : {}),
            adminCopyBusiness: businessContext()?.slug || '', copyText: '' };
          if (adminCopyAllowed) {
            try {
              const current = await loadAdminCopyText(db, job.booking_id);
              deliveryJob = {...deliveryJob,...current,bookingStatus:current.status,adminCopyFrontdeskRoute:await frontdeskRouteForStore(db,businessContext()?.slug || '')};
            } catch {
              // The original notice can still be delivered with the authenticated
              // booking link. A copy-data failure must not change routing or retry.
            }
          }
        }

        if (job.channel === 'member' && String(job.event_key || '').endsWith(':reminder:day_before')) {
          if (!job.booking_id) { failed++; return; }
          try {
            // Populate after the existing eligibility guard, so reschedules use live booking details.
            deliveryJob = { ...deliveryJob, message_text: await loadBookingReminderMessage(db, job.booking_id) };
          } catch {
            // Do not send a partial or stale appointment notification when live details are unavailable.
            failed++;
            return;
          }
        }

        // SQL outbox notices can contain the service recipient's private phone.
        // Derive the redaction decision from the booking row, not from a caller-
        // supplied job body. Fail closed if the ownership metadata is unavailable.
        if (job.channel === 'member' && job.booking_id) {
          const recipientBooking = await db.from('bookings')
            .select('service_recipient_member_id')
            .eq('id',job.booking_id).maybeSingle();
          if (recipientBooking.error || !recipientBooking.data) { failed++; return; }
          deliveryJob = { ...deliveryJob, redactFriendPhone: Boolean(recipientBooking.data.service_recipient_member_id) };
        }
        // Read persisted participant genders and service-type restrictions after
        // the existing recipient/booking authorization guards. The outbox can
        // be queued before participant rows exist; never infer gender from
        // notification prose or the signed-in person's profile.
        // Rich edit comparisons already carry both snapshots. Do not use a
        // live participant projection to replace historical labels or gender.
        const editComparison = /^frontdesk-edit:[0-9]{1,18}$/.test(job.event_key || '') &&
          /^【原預約】$/m.test(deliveryJob.message_text) && /^【修改後預約】$/m.test(deliveryJob.message_text);
        if (job.booking_id && !editComparison && !skipLiveParticipantDetails) {
          try {
            const bookingId = String(job.booking_id);
            if (!participantDisplayCache.has(bookingId)) {
              participantDisplayCache.set(bookingId, loadBookingLineParticipantDisplay(db, bookingId));
            }
            const people = await participantDisplayCache.get(bookingId)!;
            deliveryJob = { ...deliveryJob,
              message_text: renderBookingLineParticipantDisplay(deliveryJob.message_text, people),
            };
          } catch {
            // Retry the same outbox ID rather than silently drop sex / female
            // assignment data when an authoritative tenant read is unavailable.
            failed++;
            return;
          }
        }
        // A quoted reply and a manual confirmation use the same member outbox.
        // Revalidate after enrichment on every attempt, including LINE retries.
        // Never retarget an existing retry key to a replacement LINE account.
        if (job.channel === 'member' && String(job.event_key || '').includes(':confirmed:')) {
          if (!job.booking_id || !job.event_key.startsWith(job.booking_id + ':confirmed:')) {
            failed++;
            return;
          }
          // Read the claim, booking and owner in one tenant-scoped snapshot.
          const claimNow = await db.from('notice_outbox')
            .select(`
              booking_id,event_key,channel,recipient,next_attempt_at,accepted_at,
              bookings(
                status,cancellation_requested_at,cancellation_reviewed_at,member_id,
                members!bookings_member_id_fkey(id,line_user_id,status,is_test_account)
              )
            `)
            .eq('id',job.id).eq('status','sending').eq('attempt_count',job.attempt_count).maybeSingle();
          const row = claimNow.data;
          const single = <T,>(value: T | T[] | null) =>
            Array.isArray(value) ? (value.length === 1 ? value[0] : null) : value;
          const booking = single(row?.bookings);
          // Failed reads and superseded leases cannot authorize a send or a
          // terminal update. Leave recovery to the existing outbox protocol.
          if (claimNow.error || !booking || !row ||
              row.booking_id !== job.booking_id || row.event_key !== job.event_key ||
              row.channel !== 'member' || row.recipient !== job.recipient || row.accepted_at !== null ||
              !(Date.parse(row.next_attempt_at) > Date.now())) {
            failed++;
            return;
          }
          const owner = single(booking.members);
          const confirmed = booking.status === 'confirmed' &&
            !(booking.cancellation_requested_at && !booking.cancellation_reviewed_at);
          if (!confirmed || !owner || owner.id !== booking.member_id || owner.status !== 'active' ||
              owner.is_test_account !== false || owner.line_user_id !== job.recipient) {
            const skippedRow = await db.from('notice_outbox')
              .update({status:'skipped',last_error:confirmed ? 'BOOKING_RECIPIENT_UNAUTHORIZED' : 'BOOKING_NO_LONGER_CONFIRMED'})
              .eq('id',job.id).eq('status','sending').eq('attempt_count',job.attempt_count)
              .gt('next_attempt_at',new Date().toISOString()).select('id');
            if (skippedRow.error || skippedRow.data?.length !== 1) failed++;
            else skipped++;
            return;
          }
        }
        const result = await deliver(verifiedAdminRecipient
          ? {...deliveryJob,recipient:verifiedAdminRecipient}
          : deliveryJob, token || '');
        const finish = await db.rpc('finish_booking_notification', {
          p_id: job.id, p_attempt: job.attempt_count, p_accepted: result.accepted,
          p_retryable: result.retryable, p_status: result.status, p_line_request_id: result.lineRequestId,
        });
        if (result.accepted && !finish.error && finish.data) accepted++;
        else failed++;
        // Failed finalization leaves a leased row for safe retry with the same LINE UUID.
      }));
    }
    return json({ ok: true, claimed: jobs.length, accepted, failed, skipped });
  } catch {
    return json({ ok: false }, 503);
  }
});

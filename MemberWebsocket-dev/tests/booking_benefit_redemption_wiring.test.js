const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

test('AC-001: booking benefits are selectable before the only appointment review', () => {
  const html = read('booking/index.html');
  const formStart = html.indexOf('id="bookingForm"');
  const formEnd = html.indexOf('</form>', formStart);
  const review = html.indexOf('id="bookingConfirmModal"');
  const benefitsModal = html.indexOf('id="bookingBenefitModal"');
  const selector = html.indexOf('id="bookingBenefits"');
  assert.ok(formStart >= 0 && formEnd > formStart);
  assert.ok(selector > formStart && selector < formEnd && review > formEnd);
  assert.equal(benefitsModal, -1);
  assert.match(html.slice(formStart,formEnd), /id="appointmentPanel"[\s\S]*id="slotGrid"[\s\S]*id="bookingBenefits"[\s\S]*id="submitBookingButton"/);
  assert.match(html, /id="confirmBookingButton"[^>]*>確認預約送出<\/button>/);
  assert.match(html, /id="clearBookingBenefitsButton"[^>]*type="button"/);
  assert.doesNotMatch(html, /下一步：選擇優惠|useBookingBenefitsButton|skipBookingBenefitsButton/);
});

test('AC-002/003: selected benefits and explicit no-benefit intent use distinct fingerprints and payloads', () => {
  const app = read('booking/app.js');
  assert.match(app, /confirmBookingButton\.addEventListener\('click', confirmBooking\)/);
  assert.match(app, /clearBookingBenefitsButton\.addEventListener\('click',[\s\S]*?BookingBenefits\?\.clearSelection/);
  assert.match(app, /state\.confirmationBenefits = JSON\.stringify\(currentBenefits\(\)\)/);
  assert.match(app, /if \(benefitsReviewChanged\(\)\)[\s\S]*?const benefits = currentBenefits\(\);/);
  assert.match(app, /bookingWriteFingerprint\(items, bookingDate, startTime, benefits\)/);
  assert.match(app, /requestId,[\s\S]*?benefits,\s*\}\);/);
  assert.match(app, /const modal = els\.bookingConfirmModal;[\s\S]*?if \(state\.submitting \|\| modal\.classList\.contains\('hidden'\)\) return;/);
  assert.ok(app.includes('const locked = state.submitting || Boolean(state.nativePractice?.completed || state.nativePractice?.checkingEdit);'));
  assert.match(app, /const dayReady = !selectedCount \|\| window\.BookingBenefits\?\.isBookingDateReady[\s\S]*?els\.confirmBookingButton\.disabled = locked \|\| changed \|\| !dayReady;/);
  assert.ok(app.includes('els.clearBookingBenefitsButton.disabled = locked;'));
});

test('AC-004: final review is dismissible and keyboard focus remains inside the active dialog', () => {
  const html = read('booking/index.html');
  const app = read('booking/app.js');
  const css = read('booking/booking-benefits.css');
  assert.match(html, /id="bookingConfirmModal"[^>]*role="dialog" aria-modal="true"/);
  assert.match(app, /function closeConfirmation\(\)/);
  assert.match(app, /els\.closeBookingConfirmButton\.addEventListener\('click', closeConfirmation\)/);
  assert.match(app, /event\.key === 'Escape' && !els\.bookingConfirmModal\.classList\.contains\('hidden'\)/);
  assert.match(app, /const modal = \[[^\n]*els\.bookingConfirmModal[^\n]*appointmentPanel/);
  assert.match(app, /els\.bookingBenefits\.inert = true;[\s\S]*els\.bookingBenefits\.inert = false;/);
  assert.match(css, /#bookingBenefits \.booking-benefit-group-grid[^}]+grid-template-columns: minmax\(0, 1fr\)/);
  assert.match(css, /#bookingBenefits \.booking-benefit-compact \.booking-benefit-select[^}]+min-height: 48px/);
});

test('member create/update paths persist exact benefit intent', () => {
  const app = read('booking/app.js');
  const bookingApi = read('supabase/functions/booking-api/index.ts');
  const groupApi = read('supabase/functions/booking-group-api/index.ts');
  assert.match(app, /BookingBenefits\?\.selectionPayload/);
  assert.match(app, /return skipsBenefitReview\(\) \? \[\] : \(window\.BookingBenefits\?\.selectionPayload\?\.\(\) \|\| \[\]\);/);
  assert.match(app, /bookingWriteFingerprint\(items, bookingDate, startTime, benefits\)/);
  assert.match(app, /benefits,\s*\}\);/);
  assert.match(app, /setSelection\?\.\(booking\.benefits/);
  const reminderAdapter = read('supabase/migrations/20261031090000_member_booking_reminder_choice.sql');
  assert.match(bookingApi, /create_booking_bundle_with_benefits_reminder/);
  assert.match(bookingApi, /update_booking_bundle_with_benefits_reminder/);
  assert.match(groupApi, /create_group_booking_with_benefits_reminder_v2/);
  assert.match(groupApi, /update_group_booking_with_benefits_reminder_v2/);
  for (const canonicalRpc of [
    'create_booking_bundle_with_benefits_request',
    'update_booking_bundle_with_benefits_request',
    'create_group_booking_with_benefits_request_v2',
    'update_group_booking_with_benefits_request_v2',
  ]) {
    assert.ok(reminderAdapter.includes('v_booking := public.' + canonicalRpc + '('),
      'Reminder adapter must retain the existing atomic benefit transaction: ' + canonicalRpc);
  }
  assert.match(groupApi, /booking_benefit_selections/);
});

test('completion uses one database transaction to redeem and settle', () => {
  const migration = read('supabase/migrations/20261002093000_booking_benefit_selection_redemption.sql');
  const adminOps = read('supabase/functions/booking-admin-operations/index.ts');
  assert.match(migration, /create table if not exists public\.booking_benefit_selections/);
  assert.match(migration, /enable row level security/);
  assert.match(migration, /revoke all on table public\.booking_benefit_selections from anon, authenticated/);
  assert.match(migration, /public\.redeem_point_tickets\(/);
  assert.match(migration, /public\.redeem_event_tickets_with_location\(/);
  assert.match(migration, /public\.complete_booking_with_rewards_request\(/);
  assert.match(migration, /admin_confirm_booking_receipt_request[\s\S]*complete_booking_with_benefits_request/);
  assert.match(migration, /booking_benefit_selections_terminal_status/);
  assert.match(adminOps, /complete_booking_with_benefits_request/);
  assert.match(adminOps, /EVENT_TICKET_DAILY_LIMIT_REACHED/);
});

test('booking selection does not require GPS while direct ticket redemption still validates location', () => {
  const source = read('supabase/functions/_shared/booking-benefits.ts');
  const migration = read('supabase/migrations/20261012133000_booking_selection_without_gps.sql');
  assert.match(source, /selectable: Boolean\(offer\.claimId\) && tierEligible && !usageExhausted && !reservedForOtherBooking && !reservedInSnapshot,/);
  assert.match(source, /const tierEligible=visibility\.tierEligible \|\| receivedAsGift \|\| administratorIssued;/);
  assert.match(source, /selectable: hasTicket && hasEnoughPoints && !reservedForOtherBooking,/);
  assert.match(source, /現場單獨使用需 GPS 定位/);
  assert.doesNotMatch(source, /!offer\.requiresLocation|!reservedForOtherBooking && !locationRestricted/);
  assert.match(migration, /Booking ticket selection expresses reservation intent/);
  assert.match(migration, /if v_event\.requires_location and p_booking_id is null/);
  assert.match(migration, /verify_ticket_redemption_locations/);
});


test('benefit UI uses three grouped entitlement sections and exact selection ids', () => {
  const ui = read('booking/booking-benefits.js');
  const source = read('supabase/functions/_shared/booking-benefits.ts');
  assert.match(ui, /kindOrder = \['calendar', 'points', 'event'\]/);
  assert.match(ui, /booking-benefit-group/);
  assert.match(ui, /dataset\.bookingBenefitKind/);
  assert.match(ui, /dataset\.bookingBenefitId/);
  assert.match(source, /每日最多使用 \$\{pointTicketMaxPerRedemption\} 張/);
  assert.match(source, /會員條件：目前會員階級適用/);
});

test('full E2E creates an owned booking benefit fixture and hands it to paired admin redemption', () => {
  const user = read('user-test-control.js');
  const qaApi = read('supabase/functions/user-test-api/index.ts');
  const admin = read('admin/e2e-control.js');
  assert.match(user, /BOOKING_BENEFIT_REDEMPTION_LIFECYCLE/);
  assert.match(user, /bookingBenefitRedemptionLifecycleCase/);
  assert.match(user, /QA HUMAN E2E BENEFIT/);
  assert.match(user, /persistedPending/);
  assert.match(qaApi, /QA-UI-BOOK-PC-/);
  assert.match(qaApi, /QA 預約自動核銷票券/);
  assert.match(qaApi, /issue_eligible_point_tickets/);
  assert.match(admin, /QA HUMAN E2E\(\?: GROUP\| BENEFIT\)/);
  assert.match(admin, /benefitRedemption/);
  assert.match(admin, /pendingBefore/);
  assert.match(admin, /pendingAfter/);
  assert.match(admin, /待核銷優惠/);
});


test('booking activities are display-only while point and event tickets remain selectable', () => {
  const source = read('supabase/functions/_shared/booking-benefits.ts');
  const ui = read('booking/booking-benefits.js');
  const bookingApi = read('supabase/functions/booking-api/index.ts');
  const groupApi = read('supabase/functions/booking-group-api/index.ts');
  assert.match(source, /kind: 'calendar'[\s\S]*selectable: false, selectionId: ''/);
  assert.match(source, /活動資訊僅供預約參考/);
  assert.match(ui, /selectableKinds = new Set\(\['points', 'event'\]\)/);
  // These independent grants now produce separate conditional phrases. The
  // real DOM grant/revoke cases in feature_dependencies.cjs verify visibility.
  assert.match(ui, /booking-benefit-compact/, 'booking popup uses minimal offer rows');
  assert.match(ui, /ticketRequirementMet\(item\)/, 'server-provided rules still checked at selection time');
  assert.match(ui, /eventTicketRemaining/, 'tier event allowance is read from the server');
  assert.match(ui, /partyRequirementMet/, 'participant-count restrictions remain enforced');
  assert.match(ui, /reservedInSnapshot/, 'tickets reserved in snapshots remain ineligible');
  assert.equal(ui.includes('查看詳情'), false, 'booking must not render a details action');
  assert.equal(ui.includes('booking-benefit-link'), false, 'obsolete details links must be absent');
  assert.equal(ui.includes('function destination('), false, 'obsolete navigation helper must be absent');
  const page = read('booking/index.html');
  assert.ok(page.includes('activity-cards=20261123-1'), 'updated booking assets must be versioned for LINE WebView caches');
  assert.doesNotMatch(bookingApi, /\["points","event","calendar"\]\.includes\(kind\)/);
  assert.doesNotMatch(groupApi, /\["points","event","calendar"\]\.includes\(kind\)/);
});


test('AC-005: single and group reviews share the same read-only benefit summary', () => {
  const app = read('booking/app.js');
  const group = read('booking/group-booking.js');
  const singleReview = app.split('function renderConfirmation(items) {')[1]?.split('function closeConfirmation()')[0];
  const groupReview = group.split('function renderConfirmation() {')[1]?.split('function renderBookingHistoryCard(')[0];
  assert.ok(singleReview && groupReview);
  for (const review of [singleReview, groupReview]) {
    assert.doesNotMatch(review, /booking-confirm-benefits|BookingBenefits\?\.selectionSummary/);
    assert.match(review, /預約/);
  }
  assert.match(app, /renderConfirmation\(items\);[\s\S]*?updateConfirmationAction\(\);/);
  assert.match(app, /BookingBenefits\?\.renderSummary\?\.\(els\.bookingConfirmSummary\)/);
  assert.match(group, /BookingBenefits\?\.renderSummary\?\.\(root\)/);
  assert.match(app, /BookingBenefits\?\.setSelection\?\.\(booking\.benefits \|\| \[\]\)/);
});

test('booking point tickets enforce current balance in UI and database', () => {
  const source = read('supabase/functions/_shared/booking-benefits.ts');
  const ui = read('booking/booking-benefits.js');
  const migration = read('supabase/migrations/20261002151000_booking_point_ticket_balance_guard.sql');
  const bookingApi = read('supabase/functions/booking-api/index.ts');
  const groupApi = read('supabase/functions/booking-group-api/index.ts');

  assert.match(source, /from\('point_balances'\)/);
  assert.match(source, /pointBalance/);
  assert.match(source, /pointCost/);
  assert.match(source, /點數不足/);
  assert.match(ui, /selectedPointSpend/);
  assert.match(ui, /pointBudget/);
  assert.match(ui, /spent \+ cost <= balance/);
  assert.match(migration, /POINT_TICKET_INSUFFICIENT_POINTS/);
  assert.match(migration, /before insert on public\.booking_benefit_selections/);
  assert.match(migration, /for update/);
  assert.match(bookingApi, /POINT_TICKET_INSUFFICIENT_POINTS/);
  assert.match(groupApi, /POINT_TICKET_INSUFFICIENT_POINTS/);
  assert.match(groupApi, /POINT_TICKET_SELECTION_LIMIT_EXCEEDED/);
  assert.match(groupApi, /point_card_settings/);
});

test('booking event tickets are already issued, and server enforces configured selection cap', () => {
  const source = read('supabase/functions/_shared/booking-benefits.ts');
  const common = read('booking/common.js');
  const ui = read('booking/booking-benefits.js');
  const api = read('supabase/functions/api/index.ts');
  const bookingApi = read('supabase/functions/booking-api/index.ts');
  const groupApi = read('supabase/functions/booking-group-api/index.ts');
  assert.match(source, /claimRequired: false/);
  assert.match(source, /Boolean\(offer\.claimId\)/);
  assert.match(source, /eventTicketMaxPerDay/);
  assert.match(common, /user\.booking\.event-ticket\.claim/); // retained only for old-client compatibility
  assert.match(common, /claimEventTicket/);
  assert.doesNotMatch(ui, /勾選並領取|claimEventTicket|claimRequired|領取中/);
  assert.match(ui, /eventLimit !== null && selectedEventCount\(\) >= eventLimit/);
  assert.match(api, /user\.booking\.event-ticket\.claim/); // legacy endpoint denies new claims
  assert.match(bookingApi, /validateBookingBenefitSelectionLimit/);
  assert.match(bookingApi, /EVENT_TICKET_SELECTION_LIMIT_EXCEEDED/);
  assert.match(groupApi, /validateBookingBenefitSelectionLimit/);
  assert.match(groupApi, /EVENT_TICKET_SELECTION_LIMIT_EXCEEDED/);
});

test('snapshot booking contains no claim action and accepts only already-issued claim IDs',()=>{
  const receipt=read('booking/booking-receipt.js');
  assert.doesNotMatch(receipt,/claimEventTicket|snapshot-ticket-claim-button|領取(?:活動票券|票卷)|claimRequired/);
  assert.match(receipt,/&& item\.selectionId\)/);
});

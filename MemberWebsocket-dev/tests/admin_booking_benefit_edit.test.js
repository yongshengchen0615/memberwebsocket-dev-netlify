const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');

test('admin booking ticket edits are atomic and concurrency guarded', () => {
  const migration = read('supabase/migrations/20261003000500_admin_booking_benefit_edit.sql');
  assert.match(migration, /admin_replace_booking_benefit_selections_request/);
  assert.match(migration, /for update/);
  assert.match(migration, /BOOKING_CONFLICT/);
  assert.match(migration, /BOOKING_CANCELLATION_PENDING/);
  assert.match(migration, /replace_booking_benefit_selections_request/);
  assert.match(migration, /BOOKING_BENEFITS_UPDATED/);
  assert.match(migration, /revoke all on function public\.admin_replace_booking_benefit_selections_request/);
  assert.match(migration, /grant execute on function public\.admin_replace_booking_benefit_selections_request[\s\S]*to service_role/);
});

test('admin operations reuse canonical booking benefit eligibility and server-side validation', () => {
  const source = read('supabase/functions/booking-admin-operations/index.ts');
  const shared = read('supabase/functions/_shared/admin-booking-benefits.ts');
  assert.match(source, /import \{ editableBenefitContext, hydrateAdminBooking, validateAdminBenefitChoices \} from "\.\.\/_shared\/admin-booking-benefits\.ts"/);
  assert.match(source, /await editableBenefitContext\(supabase, bookingId, makeBenefitError, mapDatabaseError\)/);
  assert.match(source, /validateAdminBenefitChoices\(requested, context, makeBenefitError\)/);
  assert.match(shared, /loadBookingBenefits/);
  assert.match(source, /admin\.booking\.benefits\.list/);
  assert.match(source, /admin\.booking\.benefits\.update/);
  assert.match(source, /admin_replace_booking_benefit_selections_request/);
  assert.match(source, /BOOKING_BENEFIT_SERVICE_REQUIRED/);
  assert.match(source, /POINT_TICKET_INSUFFICIENT_POINTS/);
  assert.match(source, /booking_benefit_selections_one_pending_ticket_idx/);
  assert.match(shared, /管理端不可代替會員領取/);
  assert.doesNotMatch(shared, /claim_event_ticket\(/);
  assert.doesNotMatch(source, /admin\.booking\.benefits\.update[\s\S]{0,4000}claim_event_ticket/);
});

test('admin booking UI can add, remove and replace already-owned reservation tickets', () => {
  const source = read('admin/booking-panel-core.js');
  assert.match(source, /修改預約票券/);
  assert.match(source, /admin\.booking\.benefits\.list/);
  assert.match(source, /admin\.booking\.benefits\.update/);
  assert.match(source, /尚未領取的活動票券不會由管理端代領/);
  assert.match(source, /BOOKING_BENEFIT_SERVICE_REQUIRED|bookingBenefitServiceBlocked/);
  assert.match(source, /bookingBenefitPointBalance/);
  assert.match(source, /expectedUpdatedAt: freshBooking\.updatedAt/);
});

test('admin booking ticket editor assets are cache-busted', () => {
  assert.match(read('admin/index.html'), /booking-panel\.js\?v=booking-operations-split-20261003-1-ticket-source-20261004-1-ticket-card-ui-20261004-1/);
  const htmlVersion = /booking-panel\.js\?v=([^"']+)/.exec(read('admin/index.html'))?.[1];
  const coreVersion = /booking-panel-core\.js', '([^']+)'/.exec(read('admin/booking-panel.js'))?.[1];
  assert.ok(htmlVersion && coreVersion, 'booking loader versions must be present');
  const params = new URLSearchParams('v='+htmlVersion.replaceAll('&amp;', '&'));
  assert.equal(params.get('v'), coreVersion, 'HTML must load the same booking core version');
  assert.equal(params.get('onsite-female-policy'), '20261209-1', 'HTML must refresh the booking resources loader');
  assert.match(coreVersion, /-controls-20261010-2-snapshot-geofence-20261012-1-release-20261014-1-no-show-history-20261014-1-hide-early-hint-20261015-1-service-ticket-rule-20261015-1-booking-risk-20261021-1-risk-tab-20261023-1-risk-ux-20261023-2-layout-20261028-1-phone-slots-20261029-2-reminder-template-20261102-1-item-prices-20261105-1-end-overrun-20261108-1-overrun-minutes-20261108-1-settlement-detail-20261109-1-occupied-snapshot-20261109-2-settlement-ui-20261109-1-canonical-api-20261110-1-title-tab-exclusive-20261119-1-pending-line-20261120-1-admin-walkin-20261122-1-original-window-inclusive-1-messages-settings-20261122-1-unified-rejection-v1-frontdesk-cancel-20261124-1-holiday-access-20261124-1-type-price-20261125-1-onsite-edit-notice-20261125-1-booking-id-20261125-1-member-reminder-20261125-1-holiday-notice-20261127-1-out-of-range-notice-20261128-1-slot-buffer-20261130-1-admin-rejection-sync-20261130-1-gender-eligibility-20261201-1-grant-catalog-20261201-1-type-order-20261201-1-batch-save-20261201-1-technician-catalog-sync-20261204-1-technician-portal-20261204-1-technician-top-20261204-1-technician-calendar-20261204-1-item-gender-20261204-1-recorded-gender-20261204-1-roster-lifecycle-20261204-1-merchant-technician-grant-20261204-1-calendar-split-20261204-1-primary-leave-20261204-2-roster-hours-admin-20261204-1-review-20261205-1-availability-20261205-1-mobile-caret-20261205-1-leave-toggle-20261205-1-roster-clock-20261205-1-ios-keyboard-20261205-1-manual-booking-20261205-1-booking-gender-20261205-1-technician-clock-policies-20261205-1-snapshot-grants-20261205-1-legacy-holiday-clear-20261205-1-technician-editor-page-20261205-1-admin-feature-order-20261206-1-conflict-cadence-20261206-1-conflict-identity-20261206-1-leave-policy-20261206-1-pending-cap-20261207-1-day-copy-20261207-1-native-20261207-1-disabled-settlement-20261208-1-phone-type-parity-20261208-1-phone-selection-move-20261208-1-root-preconfigure-booking-20261208-1-root-preconfigure-messages-20261208-1-root-preconfigure-risk-20261208-1-root-preconfigure-snapshot-20261208-1-root-preconfigure-type-sort-20261208-1-root-preconfigure-type-form-20261208-1-root-preconfigure-type-removal-20261208-1-root-preconfigure-service-create-20261208-1-root-preconfigure-service-draft-20261208-1-root-preconfigure-existing-services-20261208-1-root-discard-service-draft-20261208-1-root-stage-service-removal-20261208-1-root-preconfigure-price-20261208-1-root-preconfigure-leave-20261208-1-root-preconfigure-shift-20261208-1-root-preconfigure-vacation-20261208-1-root-preconfigure-roster-20261208-1-root-discard-roster-20261208-1-line-assignment-20261209-1-general-booking-collapse-20261210-1-reminder-lead-hours-20261210-1-friend-time-correction-20261210-1-tw-phone-display-20261210-1-store-service-name-20261211-1-admin-register-roster-20261212-1-root-booking-day-copy-20261215-1-root-cancellation-review-20261215-1-root-booking-tech-edit-20261215-1-root-overview-counts-20261222-1-direct-cancel-legacy-link-20261222-1-no-show-review-restore-20261223-1-retired-date-messages-20261224-1-no-show-round3-20261224-1$/, 'latest booking ticket rule assets must not be cached');
});

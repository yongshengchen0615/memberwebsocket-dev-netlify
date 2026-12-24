const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');

test('admin full E2E mutates booking shared settings, verifies cross-end behavior, conflicts and preserves the final mutation', () => {
  const source = read('admin/e2e-control.js');

  assert.match(source, /ADMIN_BOOKING_SHARED_SETTINGS/);
  assert.match(source, /adminBookingSharedSettingsCase/);
  assert.match(source, /if \(normalizedDomain === 'Admin Settings E2E'\) return true;/);
  assert.match(source, /const preflightKeys = new Set\(\['ADMIN_AUTH_READY'\]\)/);
  assert.match(source, /if \(selectedModules\.includes\('booking'\)\) \{\s*preflightKeys\.add\('ADMIN_BOOKING_CONTROLS'\);\s*preflightKeys\.add\('ADMIN_BOOKING_SHARED_SETTINGS'\)/);
  assert.match(source, /remainingAdminDefinitions = allAdminDefinitions\.filter\(\(def\) => !preflightKeys\.has\(def\.key\)\)/);
  for (const id of [
    'bookingAdminSettingsForm',
    'bookingAdminStartTime',
    'bookingAdminEndTime',
    'bookingAdminAdvanceDays',
    'bookingAdminMaxAdvanceDays',
    'bookingAdminStoreServiceMinutes',
    'bookingAdminNotice',
    'bookingAdminSaveSettingsButton'
  ]) {
    assert.match(source, new RegExp(id));
  }

  assert.match(source, /admin\.booking\.manage\.bootstrap/);
  assert.match(source, /admin\.booking\.settings\.save/);
  assert.match(source, /user\.booking\.bootstrap/);
  assert.match(source, /user\.booking\.group\.slots/);
  assert.match(source, /booking-group-slots-api/);
  assert.match(source, /invalidWorkHoursRejected/);
  assert.match(source, /invalidAdvanceRejected/);
  assert.match(source, /invalidStoreMinutesRejected/);
  assert.match(source, /invalidNoticeRejected/);
  assert.match(source, /validMutationSaved/);
  assert.match(source, /mutatedReadback/);
  assert.match(source, /updatedAtChanged/);
  assert.match(source, /staleVersionRejected/);
  assert.match(source, /BOOKING_SETTINGS_CONFLICT/);
  assert.match(source, /userRealtimeSettingsSynced/);
  assert.match(source, /userRealtimeNoticeSynced/);
  assert.match(source, /userBootstrapMatched/);
  assert.match(source, /userStoreMinutesMatched/);
  assert.match(source, /userDateWindowEnforced/);
  assert.match(source, /finalMutationReadback/);
  assert.match(source, /mutationRetainedForInspection/);
  assert.match(source, /retainedSettings/);
  assert.match(source, /retainedBaseNotice/);
  assert.match(source, /QA E2E SHARED/);
  assert.doesNotMatch(source, /restoreFallbackUsed/);
  assert.doesNotMatch(source, /actual\.restoredViaUi/);
  assert.doesNotMatch(source, /actual\.restoreReadback/);
  assert.doesNotMatch(source, /actual\.userRestoreSynced/);
  assert.match(source, /admin\.test-control\.prepare-test-account-consents/);
  assert.match(source, /E2E_TEST_MEMBER_CONSENT_NOT_READY/);
  assert.match(source, /currentConsentCount/);
  assert.match(source, /createPairedSession/);
  assert.match(source, /surfaceLogins/);
  assert.match(source, /reusablePairedSession\(participant, 'booking'\)/);
  assert.match(source, /waitParticipantSurface/);
  assert.match(source, /expectedUpdatedAt/);
  assert.doesNotMatch(source, /semanticValuesUnchanged/);
});

test('booking shared-settings controls are explicit feature and button coverage contracts', () => {
  const source = read('admin/e2e-control.js');

  assert.match(source, /bookingSharedSettings/);
  assert.match(source, /bookingWorkingHours/);
  assert.match(source, /bookingAdvanceMinimum/);
  assert.match(source, /bookingAdvanceMaximum/);
  assert.match(source, /bookingStoreServiceMinutes/);
  assert.match(source, /bookingNotice/);
  assert.match(source, /explicitCaseByButtonId/);
  assert.match(source, /\['bookingAdminSaveSettingsButton', 'ADMIN_BOOKING_SHARED_SETTINGS'\]/);
  assert.match(source, /registeredCaseKeys/);
});

test('booking admin refresh merges the richer admin settings contract', () => {
  const source = read('admin/booking-panel-core.js');
  assert.match(source, /settings:\s*\{\s*\.\.\.\(booking\.settings \|\| \{\}\),\s*\.\.\.\(catalog\.settings \|\| \{\}\),\s*\.\.\.\(resources\.settings \|\| \{\}\)\s*\}/);
});

test('admin entrypoint does not expose the shared-settings E2E controller', () => {
  const html = read('admin/index.html');
  assert.doesNotMatch(html, /\.\/e2e-control\.js\?v=qa-e2e-\d{8}-\d+/);
  assert.match(read('admin/e2e-control-loader.js'), /const E2E_CONTROL_SRC/);
});


test('ticket service requirements replace the global booking switch in both management views', () => {
  const html = read('admin/index.html');
  const core = read('admin/booking-panel-core.js');
  const loader = read('admin/booking-panel.js');
  assert.equal((html.match(/票券使用與預約/g) || []).length, 2);
  assert.match(html, /指定適用服務項目的票券，使用前須有已確認、未完成且符合項目的預約/);
  assert.doesNotMatch(html, /data-open-ticket-booking-policy/);
  assert.doesNotMatch(core, /bookingAdminTicketBookingRequired|bookingAdminTicketPolicyHeading/);
  assert.doesNotMatch(core, /handleTicketBookingPolicyNavigation|ticketBookingRequired:/);
  assert.match(core, /const snapshotLocationRequired = snapshotAllowed \? els\.bookingAdminSnapshotLocationRequired\.checked\s*: state\.booking\.settings\?\.snapshotLocationRequired === true/);
  assert.match(loader, /booking-panel-core\.js', '.*service-ticket-rule-20261015-1-booking-risk-20261021-1-risk-tab-20261023-1-risk-ux-20261023-2-layout-20261028-1-phone-slots-20261029-2-reminder-template-20261102-1-item-prices-20261105-1-end-overrun-20261108-1-overrun-minutes-20261108-1-settlement-detail-20261109-1-occupied-snapshot-20261109-2-settlement-ui-20261109-1-canonical-api-20261110-1-title-tab-exclusive-20261119-1-pending-line-20261120-1-admin-walkin-20261122-1-original-window-inclusive-1-messages-settings-20261122-1-unified-rejection-v1-frontdesk-cancel-20261124-1-holiday-access-20261124-1-type-price-20261125-1-onsite-edit-notice-20261125-1-booking-id-20261125-1-member-reminder-20261125-1-holiday-notice-20261127-1-out-of-range-notice-20261128-1-slot-buffer-20261130-1-admin-rejection-sync-20261130-1-gender-eligibility-20261201-1-grant-catalog-20261201-1-type-order-20261201-1-batch-save-20261201-1-technician-catalog-sync-20261204-1-technician-portal-20261204-1-technician-top-20261204-1-technician-calendar-20261204-1-item-gender-20261204-1-recorded-gender-20261204-1-roster-lifecycle-20261204-1-merchant-technician-grant-20261204-1-calendar-split-20261204-1-primary-leave-20261204-2-roster-hours-admin-20261204-1-review-20261205-1-availability-20261205-1-mobile-caret-20261205-1-leave-toggle-20261205-1-roster-clock-20261205-1-ios-keyboard-20261205-1-manual-booking-20261205-1-booking-gender-20261205-1-technician-clock-policies-20261205-1-snapshot-grants-20261205-1-legacy-holiday-clear-20261205-1-technician-editor-page-20261205-1-admin-feature-order-20261206-1-conflict-cadence-20261206-1-conflict-identity-20261206-1-leave-policy-20261206-1-pending-cap-20261207-1-day-copy-20261207-1-native-20261207-1-disabled-settlement-20261208-1-phone-type-parity-20261208-1-phone-selection-move-20261208-1-root-preconfigure-booking-20261208-1-root-preconfigure-messages-20261208-1-root-preconfigure-risk-20261208-1-root-preconfigure-snapshot-20261208-1-root-preconfigure-type-sort-20261208-1-root-preconfigure-type-form-20261208-1-root-preconfigure-type-removal-20261208-1-root-preconfigure-service-create-20261208-1-root-preconfigure-service-draft-20261208-1-root-preconfigure-existing-services-20261208-1-root-discard-service-draft-20261208-1-root-stage-service-removal-20261208-1-root-preconfigure-price-20261208-1-root-preconfigure-leave-20261208-1-root-preconfigure-shift-20261208-1-root-preconfigure-vacation-20261208-1-root-preconfigure-roster-20261208-1-root-discard-roster-20261208-1-line-assignment-20261209-1-general-booking-collapse-20261210-1-reminder-lead-hours-20261210-1-friend-time-correction-20261210-1-tw-phone-display-20261210-1-store-service-name-20261211-1-admin-register-roster-20261212-1-root-booking-day-copy-20261215-1-root-cancellation-review-20261215-1-root-booking-tech-edit-20261215-1-root-overview-counts-20261222-1-direct-cancel-legacy-link-20261222-1-no-show-review-restore-20261223-1-retired-date-messages-20261224-1-no-show-round3-20261224-1'/);
  assert.match(html, /booking-panel\.js\?v=[^"']*service-ticket-rule-20261015-1/);
});

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const read = (relative) => fs.readFileSync(path.join(ROOT, relative), 'utf8');

test('background admin E2E disables duplicate general realtime and presence polling', () => {
  const app = read('admin/app.js');
  assert.match(app, /function isBackgroundE2ERunner\(/);
  assert.match(app, /if \(!isBackgroundE2ERunner\(\)\) \{[\s\S]*subscribeRealtime/);
  assert.match(app, /async function handleAdminRealtimeUpdate\(context = \{\}\) \{\s*if \(isBackgroundE2ERunner\(\)\) return;/);
  assert.match(app, /function startMemberPresencePolling\(\) \{[\s\S]*if \(isBackgroundE2ERunner\(\)\) return;/);
});

test('background booking panel does not subscribe to duplicate booking realtime refreshes', () => {
  const core = read('admin/booking-panel-core.js');
  const loader = read('admin/booking-panel.js');
  assert.match(core, /function isBackgroundE2ERunner\(/);
  assert.match(core, /function setupRealtime\(\) \{\s*if \(isBackgroundE2ERunner\(\) \|\| state\.realtimeListening\) return;/);
  assert.match(loader, /const result = load\('booking-panel-core\.js', '[^']+technician-calendar-20261204-1-item-gender-20261204-1-recorded-gender-20261204-1-roster-lifecycle-20261204-1-merchant-technician-grant-20261204-1-calendar-split-20261204-1-primary-leave-20261204-2-roster-hours-admin-20261204-1-review-20261205-1-availability-20261205-1-mobile-caret-20261205-1-leave-toggle-20261205-1-roster-clock-20261205-1-ios-keyboard-20261205-1-manual-booking-20261205-1-booking-gender-20261205-1-technician-clock-policies-20261205-1-snapshot-grants-20261205-1-legacy-holiday-clear-20261205-1-technician-editor-page-20261205-1-admin-feature-order-20261206-1-conflict-cadence-20261206-1-conflict-identity-20261206-1-leave-policy-20261206-1-pending-cap-20261207-1-day-copy-20261207-1-native-20261207-1-disabled-settlement-20261208-1-phone-type-parity-20261208-1-phone-selection-move-20261208-1-root-preconfigure-booking-20261208-1-root-preconfigure-messages-20261208-1-root-preconfigure-risk-20261208-1-root-preconfigure-snapshot-20261208-1-root-preconfigure-type-sort-20261208-1-root-preconfigure-type-form-20261208-1-root-preconfigure-type-removal-20261208-1-root-preconfigure-service-create-20261208-1-root-preconfigure-service-draft-20261208-1-root-preconfigure-existing-services-20261208-1-root-discard-service-draft-20261208-1-root-stage-service-removal-20261208-1-root-preconfigure-price-20261208-1-root-preconfigure-leave-20261208-1-root-preconfigure-shift-20261208-1-root-preconfigure-vacation-20261208-1-root-preconfigure-roster-20261208-1-root-discard-roster-20261208-1-line-assignment-20261209-1-general-booking-collapse-20261210-1-reminder-lead-hours-20261210-1-friend-time-correction-20261210-1-tw-phone-display-20261210-1-store-service-name-20261211-1-admin-register-roster-20261212-1-root-booking-day-copy-20261215-1-root-cancellation-review-20261215-1-root-booking-tech-edit-20261215-1-root-overview-counts-20261222-1-direct-cancel-legacy-link-20261222-1-no-show-review-restore-20261223-1-retired-date-messages-20261224-1-no-show-round3-20261224-1'\)/);
});

test('paired E2E uses adaptive booking read budget and next-bucket backoff', () => {
  const runner = read('admin/e2e-control.js');
  assert.match(runner, /const ADMIN_BOOKING_BOOTSTRAP_BASE_INTERVAL_MS = 3500/);
  assert.match(runner, /const ADMIN_BOOKING_BOOTSTRAP_MAX_INTERVAL_MS = 8000/);
  assert.match(runner, /function adminBookingBootstrapIntervalMs\(/);
  assert.match(runner, /ADMIN_BOOKING_BOOTSTRAP_BASE_INTERVAL_MS \+ \(participantCount - 1\) \* 500/);
  assert.match(runner, /'RATE_LIMITED'/);
  assert.match(runner, /Math\.floor\(Date\.now\(\) \/ 60000\) \+ 1/);
  assert.match(runner, /adminBookingBootstrapBackoffUntil/);
});

test('paired E2E starts every configured participant while preserving rate and screenshot budgets', () => {
  const runner = read('admin/e2e-control.js');
  const userRunner = read('user-test-control.js');
  const api = read('supabase/functions/test-control-api/index.ts');
  assert.match(runner, /navigator\?\.hardwareConcurrency|navigator\.hardwareConcurrency/);
  assert.match(runner, /deviceMemory/);
  assert.match(runner, /participantFanout/);
  assert.match(runner, /resourceSuggestedConcurrency/);
  assert.match(runner, /state\.clientConcurrency = normalizedParticipantCount/);
  assert.match(runner, /allParticipantsStartImmediately: true/);
  assert.doesNotMatch(runner, /normalizedParticipantCount >= 3 \|\| participantFanout >= 8/);
  assert.match(runner, /測試用戶 ' \+ \(index \+ 1\) \+ ' \/ ' \+ count/);
  assert.match(api, /clientConcurrency<1\|\|clientConcurrency>10/);
  assert.match(runner, /const FAILURE_SCREENSHOT_BUDGET = 2/);
  assert.match(runner, /reason: 'run-budget'/);
  assert.match(userRunner, /const FAILURE_SCREENSHOT_BUDGET = 1/);
  assert.match(userRunner, /reason: 'surface-budget'/);
});

test('admin rate-budget assets are cache-busted', () => {
  const html = read('admin/index.html');
  assert.match(html, /app\.js\?v=[^"'\\s>]+/);
  assert.doesNotMatch(html, /e2e-control\.js\?v=[^"'\\s>]+/);
  assert.match(read('admin/e2e-control-loader.js'), /const E2E_CONTROL_SRC/);
  assert.match(html, /booking-panel\.js\?v=[^"']+/);
});

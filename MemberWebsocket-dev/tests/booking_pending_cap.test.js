const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const read = path => readFileSync(new URL('../' + path, 'file://' + __filename), 'utf8');

test('shared booking policy renders the pending cap and saves the typed setting', () => {
  const source = read('admin/booking-panel-core.js');
  assert.ok(source.includes('每位用戶待確認預約上限'), 'missing pending cap control');
  assert.match(source, /bookingAdminPendingBookingLimit[\s\S]+pendingBookingLimit/);
  assert.match(source, /manageRequest\('admin\.booking\.settings\.save',[\s\S]+\bpendingBookingLimit,/);
});

test('authorized shared settings read and write the same pending policy', () => {
  const source = read('supabase/functions/booking-admin-api/index.ts');
  assert.match(source, /pendingBookingLimit:\s*Number\(row\?\.pending_booking_limit/);
  assert.match(source, /p_pending_booking_limit:\s*pendingBookingLimit/);
});

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const read = (name) => fs.readFileSync(path.join(root, name), 'utf8');

test('my bookings keeps pending, confirmed and no-show cards, including when a notification link opens', () => {
  const app = read('booking/app.js');
  const ui = read('booking/member-ui.js');
  const page = read('booking/index.html');
  assert.match(app, /dayRecords\.filter\(isActiveBooking\)/);
  assert.match(app, /return status === 'pending' \|\| status === 'confirmed' \|\| status === 'no_show'/);
  assert.match(app, /if \(requestedBooking === String\(booking.bookingId\)\) item.classList.add\('booking-detail-target'\)/);
  assert.doesNotMatch(ui, /bookingHistoryTab-|bookingHistoryPanel-/);
  assert.match(page, /id="myBookingsTitle">我的預約/);
  const memberCopy = page + read('booking/group-booking.js');
  for (const fragment of ['選擇日期後，再挑服務', '只顯示當天待審核', '依項目類型瀏覽', '以所選預約時段為準', '請確認預約項目、時間與受服務對象', '相同類型會集中顯示']) {
    assert.equal(memberCopy.includes(fragment), false, fragment);
  }
  assert.doesNotMatch(page, /id="bookingLinkedRecord"/);
});
test('active booking view keeps booking cancellation and card accordion interfaces intact', () => {
  const app = read('booking/app.js');
  const ui = read('booking/member-ui.js');
  const qa = read('user-test-control.js');
  assert.match(qa, /bookingHistoryTabsCase/);
  assert.match(app, /BookingMemberUI\?\.organizeBookingHistory\?\.\(\)/);
  assert.match(app, /cancelBooking\(booking, cancelButton\)/);
  assert.match(app, /editBooking\(booking\)/);
  assert.match(ui, /bindBookingHistorySummary/);
  assert.match(ui, /boundBookingHistorySummaries = new WeakSet\(\)/);
  assert.doesNotMatch(ui, /handleBookingHistoryClick/, 'history controls must not depend on list bubbling');
  assert.match(ui, /details = document.createElement\('details'\)/);
  assert.match(ui, /const summary = document.createElement\('summary'\)/);
  assert.match(ui, /details.open = expanded/);
  assert.match(ui, /summary.setAttribute\('aria-expanded', String\(expanded\)\)/);
  assert.doesNotMatch(ui, /handleBookingHistoryKeydown/, 'native buttons own keyboard activation');
  assert.match(ui, /syncBookingAccordionState\(bookingList\)/);
  execFileSync(process.execPath, ['--check', path.join(root, 'booking/member-ui.js')], { stdio: 'pipe' });
});

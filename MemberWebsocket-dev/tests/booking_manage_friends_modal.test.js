'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
test('booking UI no longer loads friend controls; the archive only marks previous delegated records', () => {
  assert.doesNotMatch(read('booking/index.html'), /friends\.(?:js|css)/);
  assert.doesNotMatch(read('booking/group-booking.js'), /window\.MemberFriends|friendBookingRecipient/);
  const app = read('booking/app.js');
  assert.match(app,/isDelegatedBooking \|\| booking\?\.serviceRecipientMemberCode/);
  assert.match(app,/代好友預約 · 受服務者/);
  assert.match(app,/cancelBooking\(booking, cancelButton\)/);
});

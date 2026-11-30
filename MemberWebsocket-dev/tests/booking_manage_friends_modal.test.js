'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const bookingSection = js => js.slice(
  js.indexOf('  function install()'),
  js.indexOf('    } else {\n      const modal =', js.indexOf('  function install()'))
);

test('AC-001: booking only exposes the friend selector, not manage or refresh buttons', () => {
  const js = read('friends.js');
  const section = bookingSection(js);
  assert.ok(section.includes('<label for="friendBookingRecipient">選擇好友代約</label>'));
  assert.ok(section.includes('<select id="friendBookingRecipient"'));
  assert.doesNotMatch(section, /id="openBookingFriends"|id="refreshFriends"|id="bookingRecipientActions"/);
  assert.doesNotMatch(js, /id="bookingFriendsModal"|id="closeBookingFriends"/);
  assert.ok(!js.includes('href="../member/#friends"'), 'booking must not redirect from an in-progress draft');
});

test('AC-002: member center retains its independent friend management and refresh controls', () => {
  const js = read('friends.js');
  assert.ok(js.includes('<h3>我的好友</h3><button id="refreshFriends"'));
  assert.ok(js.includes('id="friendList"'));
  assert.ok(js.includes('id="friendListStatus"'));
  assert.ok(js.includes('renderFriendList(result)'));
  assert.ok(js.includes('await request(operation, friend.memberCode)'));
  assert.ok(js.includes("if (!booking) el('refreshFriends').addEventListener"));
});

test('AC-003: booking continues automatic sync with no dependency on removed controls', () => {
  const js = read('friends.js');
  assert.ok(js.includes('const refreshButton = el(\'refreshFriends\');'));
  assert.ok(js.includes('if (refreshButton) refreshButton.disabled = true;'));
  assert.ok(js.includes('if (refreshButton) refreshButton.disabled = false;'));
  assert.ok(js.includes('window.addEventListener(\'focus\''));
  assert.ok(js.includes("booking ? 'booking:refresh'"));
  assert.ok(js.includes('setRecipientReviewRequired(true)'));
  assert.ok(js.includes('syncBookingVisibility();'));
  assert.ok(js.includes('id="bookingRecipientHelp"'));
});

test('AC-004: booking requests the updated selector script, without a new backend contract', () => {
  assert.ok(read('booking/index.html').includes('friends.js?v=booking-manage-friends-20261101-1'));
  assert.ok(read('booking/index.html').includes('&booking-friend-controls=20261130-1'));
  const js = read('friends.js');
  assert.ok(js.includes("'member.friend.' + operation"));
  assert.ok(js.includes('memberCode: code'));
});

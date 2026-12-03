const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

const memberSurfaces = [
  'event/index.html', 'event/app.js', 'event/batch-redemption.js',
  'event/today-usable.js', 'event-ticket-ui.js',
  'member/index.html', 'member/app.js', 'member/monthly-tier-benefits.js',
  'calendar/index.html', 'calendar/app.js',
  'booking/index.html', 'booking/app.js', 'booking/booking-benefits.js',
  'booking/booking-receipt.js', 'booking/booking-accessible.js',
  'booking/common.js', 'ticket-booking-selections.js',
  'user-tour.js', 'member-system.js', 'business-context.js'
];

test('AC-001: member entry and event page consistently display 票卷', () => {
  const entry = read('index.html');
  const event = read('event/index.html');
  assert.match(entry, /<a href="\.\/event\/">[\s\S]*?<strong>票卷<\/strong>/);
  assert.match(entry, /領取會員票卷並查看使用說明/);
  assert.match(event, /<title>會員系統｜票卷<\/title>/);
  assert.match(event, /<h1>票卷<\/h1>/);
});

test('AC-002: member event, calendar, booking and help surfaces use the renamed label', () => {
  for (const file of memberSurfaces) {
    assert.doesNotMatch(read(file), /活動票券/, file);
  }
  assert.match(read('member/app.js'), /'events','event','票卷'/);
  assert.match(read('booking/booking-benefits.js'), /event: '票卷'/);
  assert.match(read('calendar/app.js'), /當日可用的票卷/);
});

test('AC-003: admin terminology and event domain identifiers remain unchanged', () => {
  const entry = read('index.html');
  assert.match(entry, /管理端<\/strong><span>管理會員、集點卡、活動票券/);
  assert.match(read('admin/index.html'), /活動票券/);
  assert.match(read('member-system.js'), /grantedFeatures|events/);
  assert.match(read('business-context.js'), /event:'票卷'/);
  assert.match(read('booking/booking-benefits.js'), /item\.kind === 'event'/, 'event remains the immutable API kind');
});

'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const read = (name) => fs.readFileSync(path.join(root, name), 'utf8');
const html = read('booking/index.html');
const css = read('booking/styles.css');
const app = read('booking/app.js');

test('AC-001: booking hours are directly below the booking notice, before the calendar', () => {
  const start = html.indexOf('<section class="booking-card" data-booking-standard');
  const notice = html.indexOf('id="bookingNotice"', start);
  const banner = html.indexOf('class="booking-availability-banner"', notice);
  const badge = html.indexOf('id="workHoursBadge"', banner);
  const calendar = html.indexOf('class="calendar-shell"', badge);
  assert.ok(start >= 0 && start < notice && notice < banner && banner < badge && badge < calendar);
  assert.equal(html.split('id="workHoursBadge"').length - 1, 1, 'renderSettings must still have one unique target');
  assert.match(html.slice(notice, calendar), /<strong class="booking-availability-title">預約時間與開放範圍<\/strong>/);
  assert.match(html.slice(notice, calendar), /id="workHoursBadge"[^>]*aria-live="polite"/);
});

test('AC-002: banner has theme-aware emphasis and text can wrap on small screens', () => {
  assert.match(css, /\.booking-availability-banner\s*\{[^}]*border-left:\s*4px solid var\(--theme-accent\)/);
  assert.match(css, /\.booking-availability-banner\s*\{[^}]*background:\s*var\(--theme-accent-soft\)/);
  assert.match(css, /\.booking-availability-details\s*\{[^}]*font-size:\s*clamp\(16px,/);
  assert.match(css, /\.booking-availability-details\s*\{[^}]*white-space:\s*normal/);
  assert.match(css, /\.booking-availability-details\s*\{[^}]*overflow-wrap:\s*anywhere/);
  assert.match(html, /styles\.css\?v=[^"']+booking-hours-banner=20261130-1/);
});

test('AC-003: existing hours and advance-day calculations remain intact', () => {
  assert.match(app, /settings\.workStartTime && settings\.workEndTime/);
  assert.match(app, /if \(advanceDays > 0\) labels\.push\(`提前 \$\{advanceDays\} 天`\)/);
  assert.match(app, /if \(maxAdvanceDays > 0\) labels\.push\(`可預約 \$\{maxAdvanceDays\} 天內`\)/);
  assert.match(app, /els\.workHoursBadge\.textContent = labels\.join\(' · '\)/);
});

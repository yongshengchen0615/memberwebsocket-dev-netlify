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

test('AC-002: compact summary uses neutral theme colors and wraps on small screens', () => {
  const banner = css.match(/\.booking-availability-banner\s*\{([^}]*)\}/)?.[1] || '';
  const title = css.match(/\.booking-availability-title\s*\{([^}]*)\}/)?.[1] || '';
  const details = css.match(/\.booking-availability-details\s*\{([^}]*)\}/)?.[1] || '';
  assert.match(banner, /background:\s*var\(--theme-surface-muted\)/);
  assert.match(banner, /flex-wrap:\s*wrap/);
  assert.match(banner, /max-width:\s*100%/);
  assert.doesNotMatch(banner, /border-left|--theme-accent/);
  assert.match(title, /color:\s*var\(--theme-text-muted\)/);
  assert.match(title, /font-size:\s*12px/);
  assert.match(details, /font-size:\s*14px/);
  assert.match(details, /font-weight:\s*650/);
  assert.match(details, /white-space:\s*normal/);
  assert.match(details, /overflow-wrap:\s*anywhere/);
  assert.match(html, /styles\.css\?v=[^"']+booking-hours-banner=20261130-2/);
});

test('AC-003: existing hours and advance-day calculations remain intact', () => {
  assert.match(app, /settings\.workStartTime && settings\.workEndTime/);
  assert.match(app, /if \(advanceDays > 0\) labels\.push\(`提前 \$\{advanceDays\} 天`\)/);
  assert.match(app, /if \(maxAdvanceDays > 0\) labels\.push\(`可預約 \$\{maxAdvanceDays\} 天內`\)/);
  assert.match(app, /els\.workHoursBadge\.textContent = labels\.join\(' · '\)/);
});

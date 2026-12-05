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

test('AC-003: the explanation shows hours, lead time and maximum advance days', () => {
  assert.match(app, /settings\.workStartTime && settings\.workEndTime/);
  assert.match(app, /if \(advanceDays > 0\) labels\.push/);
  assert.match(app, /if \(maxAdvanceDays > 0\) labels\.push/);
  assert.match(app, /可預約 \$\{maxAdvanceDays\} 天內/);
  assert.match(app, /els\.workHoursBadge\.textContent = labels\.join/);
});


test('AC-004: roster scheduling does not show legacy shop hours; older merchants retain them', () => {
  const vm = require('node:vm');
  const source = app.slice(app.indexOf('  function renderSettings()'), app.indexOf('  function renderServices()'));
  const settings = {workStartTime:'18:00',workEndTime:'02:00',minAdvanceDays:1,maxAdvanceDays:7};
  const rendered = (enabled,calendarRosterHours) => {
    const els = {workHoursBadge:{textContent:''}};
    vm.runInNewContext(source+'\nrenderSettings()', {els,calendarRosterHours,state:{data:{settings:{...settings,technicianHoursEnabled:enabled}}}});
    return els.workHoursBadge.textContent;
  };
  assert.equal(rendered(false),'18:00–02:00 · 隔日結束 · 提前 1 天 · 可預約 7 天內');
  assert.equal(rendered(true),'依技師上班時間開放 · 提前 1 天 · 可預約 7 天內');
  assert.equal(rendered(true,{source:'roster',startTime:'01:00',endTime:'05:00'}),'01:00～05:00 · 提前 1 天 · 可預約 7 天內');
  assert.match(html, /&roster-hours=20261204-1&roster-clock=20261205-1/);
});

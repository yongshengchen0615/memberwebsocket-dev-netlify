'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const read = (name) => fs.readFileSync(path.join(root, name), 'utf8');
const html = read('booking/index.html');
const css = read('booking/styles.css');
const calendarFlow = read('booking/calendar-flow.js');
const calendarApi = read('supabase/functions/booking-calendar-api/index.ts');

test('AC-001: booking hours appear at the top of the expanded date rather than below the general notice', () => {
  const list = html.indexOf('id="bookingDateList"');
  const day = html.indexOf('id="bookingDayModal"');
  const banner = html.indexOf('id="bookingDayAvailability"',day);
  const badge = html.indexOf('id="bookingDayAvailabilityDetails"',banner);
  const records = html.indexOf('id="myBookingsTitle"',badge);
  assert.ok(list >= 0 && list < day && day < banner && banner < badge && badge < records);
  assert.equal(html.split('id="bookingDayAvailability"').length - 1,1);
  assert.match(html.slice(day,records), /<strong class="booking-availability-title">預約時間與開放範圍<\/strong>/);
  assert.match(html.slice(day,records), /id="bookingDayAvailabilityDetails"[^>]*aria-live="polite"/);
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

function renderDate(date,hours,legacyHours,reason='') {
  const vm=require('node:vm');
  const source=calendarFlow.slice(calendarFlow.indexOf('  function renderDayAvailability'),calendarFlow.indexOf('  function updateDayAction'));
  const els={bookingDayAvailability:{hidden:true},bookingDayAvailabilityDetails:{textContent:''}};
  const state={hoursByDate:new Map(hours),legacyHours,minAdvanceDays:1,maxAdvanceDays:7};
  vm.runInNewContext(source+'\nrenderDayAvailability(date,reason)',{els,state,date,reason});
  return {hidden:els.bookingDayAvailability.hidden,label:els.bookingDayAvailabilityDetails.textContent};
}

test('AC-003: the selected date shows its hours, lead time and maximum advance days', () => {
  const day='2026-12-05',late='2026-12-06';
  const hours=[[day,{startTime:'01:00',endTime:'05:00'}],[late,{startTime:'22:00',endTime:'02:00',endsNextDay:true}]];
  assert.deepEqual(renderDate(day,hours),{hidden:false,label:'01:00～05:00 · 提前 1 天 · 可預約 7 天內 · 實際時段依服務與空位為準'});
  assert.match(renderDate(late,hours).label,/^22:00～隔日 02:00 ·/);
  assert.deepEqual(renderDate('2026-12-07',hours),{hidden:true,label:''});
  assert.deepEqual(renderDate(day,hours,null,'休假日'),{hidden:true,label:''});
});


test('AC-004: roster scheduling does not show legacy shop hours; older merchants retain them', () => {
  const day='2026-12-05';
  const shared={startTime:'18:00',endTime:'02:00',endsNextDay:true};
  assert.match(renderDate(day,[],shared).label,/^18:00～隔日 02:00 ·/);
  assert.deepEqual(renderDate(day,[],null),{hidden:true,label:''});
  assert.match(calendarApi,/technician_hours_enabled === true \? \{rosterHours:leave\.rosterHours\} : \{\s+legacyHours/);
  assert.match(html,/calendar-flow\.js\?v=[^"]+&day-envelope=20261205-2&pending-limit-ui=20261207-3&amp;dated-staff=20261209-1&amp;working-roster=20261209-1&amp;tw-phone-display=20261210-1&amp;monthly-technician-leave=20261212-1&amp;pending-record-cards=20261223-1&amp;calendar-month-limit=20261223-1&amp;time-status=20261223-2&amp;technician-filter-ui=20261223-3&amp;retired-date-messages=20261224-1&amp;member-primary-preference=20261224-1&amp;no-show-round3=20261224-3&amp;linked-focus=20261224-1&amp;activity-exclusive-date=20261226-1&amp;exclusive-hints=20261226-1&amp;native-booking-practice=20261226-2&amp;native-entry=20261226-1&amp;practice-roster=20261226-1&amp;exclusive-benefit-hint=20261227-3&amp;date-filter-focus=20261228-1&amp;technician-reader-focus=20261230-1"/);
  assert.match(html,/calendar-flow\.css\?v=[^"]+&amp;technician-reader-focus=20261230-1"/);
});

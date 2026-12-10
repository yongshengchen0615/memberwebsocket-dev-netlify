'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const { overlapsWithBookingBuffer, localRange } = require('../supabase/functions/_shared/booking-hours.ts');

const mins = (value) => Date.parse('2026-12-12T00:00:00Z') + value * 60_000;
const range = (start, end) => ({ start: mins(start), end: mins(end) });

test('AC-001: no buffer preserves original overlap semantics and exact boundaries', () => {
  const booked = range(9 * 60, 10 * 60 + 10); // 09:00–10:10, 70 minutes
  assert.equal(overlapsWithBookingBuffer(range(10 * 60 + 10, 11 * 60 + 20), booked, 0), false);
  assert.equal(overlapsWithBookingBuffer(range(10 * 60 + 9, 11 * 60 + 19), booked, 0), true);
  assert.equal(overlapsWithBookingBuffer(range(7 * 60 + 50, 9 * 60), booked, 0), false);
});

test('AC-002: 70+10 means a 10-minute gap before and after a booking, not an extended booking', () => {
  const booked = range(9 * 60, 10 * 60 + 10);
  assert.equal(overlapsWithBookingBuffer(range(10 * 60 + 19, 11 * 60 + 29), booked, 10), true);
  assert.equal(overlapsWithBookingBuffer(range(10 * 60 + 20, 11 * 60 + 30), booked, 10), false);
  assert.equal(overlapsWithBookingBuffer(range(7 * 60 + 40, 8 * 60 + 51), booked, 10), true);
  assert.equal(overlapsWithBookingBuffer(range(7 * 60 + 40, 8 * 60 + 50), booked, 10), false);
  const { occupiedDatePaddingDays } = require('../supabase/functions/_shared/booking-hours.ts');
  assert.equal(occupiedDatePaddingDays(0), 1);
  assert.equal(occupiedDatePaddingDays(10), 2);
  assert.equal(occupiedDatePaddingDays(120), 2);
  assert.deepEqual(booked, range(9 * 60, 10 * 60 + 10), 'buffer must not mutate the stored range');
});

test('AC-003: after-midnight and neighboring-day ranges use timestamps, not time-only values', () => {
  const original = localRange('2026-12-31', 23 * 60 + 30, 70);
  assert.equal(overlapsWithBookingBuffer(localRange('2027-01-01', 49, 70), original, 10), true);
  assert.equal(overlapsWithBookingBuffer(localRange('2027-01-01', 50, 70), original, 10), false);
});

test('AC-004: bad buffer values fail closed at the scheduling boundary', () => {
  for (const invalid of [-1, 121, 0.25, NaN, Infinity, undefined]) {
    assert.throws(() => overlapsWithBookingBuffer(range(100, 160), range(170, 190), invalid), /INVALID_BOOKING_SLOT_BUFFER/);
  }
});

test('AC-005: the technician setting owns the booking gap; former store settings are preserved', () => {
  const admin = read('admin/booking-panel-core.js');
  const api = read('supabase/functions/booking-admin-api/index.ts');
  const member = read('supabase/functions/booking-api/index.ts');
  const technician = read('technician/index.html');
  const roster = read('supabase/functions/_shared/booking-roster-slots.ts');
  assert.doesNotMatch(admin, /id="bookingAdminSlotBufferMinutes"/);
  assert.match(technician, /id="bookingBufferMinutes"[^>]*min="0" max="120" step="1"/);
  assert.match(roster, /bookingBufferMinutes/);
  assert.match(api, /const slotBufferMinutes = usesRoster \? null : body\.slotBufferMinutes/);
  assert.match(api, /slotBufferMinutes: Number\(row\?\.slot_buffer_minutes \?\? 0\)/);
  assert.match(api, /save_booking_shared_settings_v13/);
  assert.match(require('node:fs').readFileSync(require('node:path').resolve(__dirname,
    '../supabase/migrations/20261210222057_booking_store_service_name.sql'), 'utf8'), /FROM public\.save_booking_shared_settings_v11\(/);
  assert.match(api, /p_slot_buffer_minutes: slotBufferMinutes/);
  assert.match(api, /INVALID_BOOKING_SLOT_BUFFER/);
  assert.match(member, /slotBufferMinutes: Number\(row\?\.slot_buffer_minutes \?\? 0\)/);
});

test('AC-006: member-only slot APIs use one gap rule, phone booking and persisted durations remain unchanged', () => {
  const solo = read('supabase/functions/booking-api/index.ts');
  const group = read('supabase/functions/booking-group-slots-api/index.ts');
  const legacyGroup = read('supabase/functions/booking-group-api/index.ts');
  const ui = read('booking/app.js');
  const adminLoader = read('admin/booking-panel.js');
  const adminHtml = read('admin/index.html');
  const memberHtml = read('booking/index.html');
  assert.match(solo, /member \? Number\(settings\.slot_buffer_minutes \?\? 0\) : 0/);
  assert.match(solo, /overlapsWithBookingBuffer\(candidate, range, slotBufferMinutes\)/);
  assert.match(solo, /occupiedDatePaddingDays\(slotBufferMinutes\)/);
  assert.match(solo, /addDays\(date, -occupiedPaddingDays\)/);
  assert.match(group, /occupiedDatePaddingDays\(slotBufferMinutes\)/);
  assert.match(legacyGroup, /occupiedDatePaddingDays\(slotBufferMinutes\)/);
  assert.match(group, /overlapsWithBookingBuffer\(candidate, occupied, slotBufferMinutes\)/);
  assert.match(group, /overlapsWithBookingBuffer\(\{ start: candidate\.start, end: participantEnd \}, occupied, slotBufferMinutes\)/);
  assert.match(legacyGroup, /overlapsWithBookingBuffer\(candidate,x,slotBufferMinutes\)/);
  assert.match(legacyGroup, /overlapsWithBookingBuffer\(\{start:candidate\.start,end:localRange/);
  assert.match(ui, /for \(const slot of slots\) \{[\s\S]*?if \(slot\.available !== true\) continue/);
  assert.match(adminLoader, /slot-buffer-20261130-1/);
  assert.match(adminHtml, /slot-buffer-20261130-1/);
  assert.match(memberHtml, /slot-buffer=20261130-1/);
  assert.match(solo, /endTime: clockTime\(candidateEnd\)/);
  assert.doesNotMatch(solo, /p_duration_minutes:.*slotBufferMinutes/);
  assert.doesNotMatch(group, /totalDurationMinutes:\s*group\.totalDurationMinutes\s*\+\s*slotBufferMinutes/);
});

test('AC-007: migration covers tenant isolation, new merchants, range, CAS, audit and service-only RPC', () => {
  const sql = read('supabase/migrations/20261130023350_booking_slot_buffer_minutes_20261130.sql');
  assert.match(sql, /slot_buffer_minutes integer not null default 0/);
  assert.match(sql, /slot_buffer_minutes between 0 and 120/);
  assert.match(sql, /platform_private\.business_templates/);
  assert.match(sql, /install_booking_slot_buffer/);
  assert.match(sql, /platform_provision_business_before_booking_slot_buffer/);
  assert.match(sql, /save_booking_shared_settings_v10\(/);
  assert.match(sql, /p_expected_updated_at/);
  assert.match(sql, /BOOKING_SLOT_BUFFER_UPDATED/);
  assert.match(sql, /revoke all on function public\.save_booking_shared_settings_v11/);
  assert.match(sql, /grant execute on function public\.save_booking_shared_settings_v11[\s\S]+to service_role/);
});

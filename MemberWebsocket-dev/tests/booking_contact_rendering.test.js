const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const bookingDir = path.join(__dirname, '../booking');
const html = fs.readFileSync(path.join(bookingDir, 'index.html'), 'utf8');
const typography = fs.readFileSync(path.join(bookingDir, 'booking-typography.css'), 'utf8');

test('booking contact block renders before service selection content', () => {
  const contact = html.indexOf('class="booking-contact-fieldset"');
  const servicePicker = html.indexOf('class="service-picker-fieldset"');
  const slot = html.indexOf('class="slot-fieldset"');

  assert.notEqual(contact, -1);
  assert.notEqual(servicePicker, -1);
  assert.notEqual(slot, -1);
  assert.ok(contact < servicePicker, 'contact block must appear before service picker');
  assert.ok(contact < slot, 'contact block must appear before slot selection');
});

test('contact component stylesheet loads after booking typography', () => {
  const typographyLink = html.indexOf('./booking-typography.css');
  const contactLink = html.indexOf('./contact-details.css');

  assert.notEqual(typographyLink, -1);
  assert.notEqual(contactLink, -1);
  assert.ok(typographyLink < contactLink, 'contact component styles must load after typography');
});

test('booking typography does not override contact component-specific rules', () => {
  assert.doesNotMatch(typography, /\.booking-contact-option\s+strong\s*\{/);
  assert.doesNotMatch(typography, /\.booking-contact-option\s+small\s*\{/);
  assert.doesNotMatch(typography, /\.booking-contact-fieldset\s+legend\s*\{/);
});


test('AC-001: member contact is automatic and the booking contact chooser is not displayed', () => {
  const contactFieldset = html.match(/<fieldset class="booking-contact-fieldset"[^>]*>/)?.[0] || '';
  assert.match(contactFieldset, /hidden/);
  assert.doesNotMatch(html, /name="bookingContactSource" value="custom"/);
  assert.match(html, /name="bookingContactSource" value="member" checked/);
  assert.doesNotMatch(html, /本次重新填寫/);
  const contactJs = fs.readFileSync(path.join(bookingDir, 'contact-details.js'), 'utf8');
  assert.doesNotMatch(contactJs, /window\.MemberFriends/);
  assert.doesNotMatch(contactJs, /改選「本次重新填寫」/);
});

test('AC-002: new bookings do not offer a friend selector, and old delegated phone numbers stay masked', () => {
  const html = fs.readFileSync(path.join(bookingDir, 'index.html'), 'utf8');
  const group = fs.readFileSync(path.join(bookingDir, 'group-booking.js'), 'utf8');
  const groupApi = fs.readFileSync(path.join(bookingDir, '..', 'supabase/functions/booking-group-api/index.ts'), 'utf8');
  const contactApi = fs.readFileSync(path.join(bookingDir, '..', 'supabase/functions/booking-contact-api/booking.ts'), 'utf8');
  assert.doesNotMatch(html, /friends\.(?:js|css)/);
  assert.doesNotMatch(group, /window\.MemberFriends|friendBookingRecipient/);
  assert.match(group, /contactSource: 'member'/);
  assert.match(groupApi, /contactPhone:r\.service_recipient_member_id\s*\?\s*""/);
  assert.match(contactApi, /contactClient\(row, true\)/);
  const contactProjection = fs.readFileSync(path.join(bookingDir, '..', 'supabase/functions/_shared/admin-booking-contact.ts'), 'utf8');
  assert.match(contactProjection, /redactFriendPhone && row\.service_recipient_member_id/);
});

test('AC-004: retired delegated flows cannot create or modify a booking, but historical records keep their marker', () => {
  const groupApi = fs.readFileSync(path.join(bookingDir, '..', 'supabase/functions/booking-group-api/index.ts'), 'utf8');
  const updateSection = groupApi.slice(groupApi.indexOf('async function updateBooking('), groupApi.indexOf('async function adminBootstrap('));
  assert.match(groupApi, /BOOKING_DELEGATION_DISABLED/);
  assert.doesNotMatch(groupApi, /create_friend_booking_with_reminder|member_friendships/);
  assert.match(groupApi, /isDelegatedBooking:Boolean\(b\.service_recipient_member_id\)/);
  assert.match(updateSection, /if \(existing\.data\.service_recipient_member_id\)/);
  assert.match(updateSection, /existing\.data\.contact_source === "custom"/);
});

test('AC-005: legacy single-booking API cannot override authenticated member contact', () => {
  const legacyApi = fs.readFileSync(path.join(bookingDir, '..', 'supabase/functions/booking-contact-api/index.ts'), 'utf8');
  assert.match(legacyApi, /const contact = requestContact\(\{ contactSource: "member" \}\);/);
  assert.doesNotMatch(legacyApi, /const contact = requestContact\(body\);/);
});

test('AC-006: delegated member LINE notices are redacted only for the verified recipient, not administrators', () => {
  const root = path.join(bookingDir, '..', 'supabase/functions');
  const dispatcher = fs.readFileSync(path.join(root, 'booking-line-notifications/index.ts'), 'utf8');
  const delivery = fs.readFileSync(path.join(root, 'booking-line-notifications/delivery.ts'), 'utf8');
  assert.match(dispatcher, /service_recipient_member_id/);
  assert.match(dispatcher, /redactFriendPhone:/);
  assert.match(delivery, /redactFriendPhone\?: boolean/);
  assert.match(delivery, /job\.channel === 'member' && job\.redactFriendPhone === true/);
});

test('AC-007: international phones and legacy non-friend snapshots remain usable', () => {
  const group = fs.readFileSync(path.join(bookingDir, '..', 'supabase/functions/booking-group-api/index.ts'), 'utf8');
  const update = group.slice(group.indexOf('async function updateBooking('), group.indexOf('async function adminBootstrap('));
  assert.match(update, /contact_source/);
  assert.match(update, /contact_surname/);
  assert.match(update, /contact_phone/);
  assert.match(update, /existing\.data\.contact_source === "custom"/);
});

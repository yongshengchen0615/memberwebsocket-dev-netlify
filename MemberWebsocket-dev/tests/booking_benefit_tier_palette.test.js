const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

test('AC-001: booking server uses lowest eligible tier style for event tickets and activities', () => {
  const source = read('supabase/functions/_shared/booking-benefits.ts');
  assert.match(source, /select\('tier_key,style_key'\)/);
  assert.match(source, /select\('point_tickets_per_use,event_tickets_per_day'\)/);
  assert.match(source, /const lowest = tierOrder\.find\(key => !allowed\.length \|\| allowed\.includes\(key\)\)/);
  assert.match(source, /tierStyleKey: styleForLowestEligibleTier\(offer\.allowedTierKeys\)/);
  assert.match(source, /tierStyleKey: styleForLowestEligibleTier\(item\.allowed_tier_keys\)/);
  assert.match(source, /tierSettings\.data\?\.point_tickets_per_use/);
  assert.match(source, /tierSettings\.data\?\.event_tickets_per_day/);
});

test('AC-002: inline booking form applies the shared membership palette to activities and event tickets', () => {
  const ui = read('booking/booking-benefits.js');
  const css = read('booking/booking-benefits.css');
  const eventUI = read('event-ticket-ui.js');
  assert.match(ui, /window\.EventTicketUI\.applyTierCardStyle\(card, item\)/, 'compact event/calendar rows preserve tier style');
  assert.match(ui, /if \(item\.kind === 'event'\) card\.classList\.add\('event-ticket'\)/);
  assert.match(eventUI, /tierCardStyles\.has\(styleKey\)/);
  assert.match(css, /\.booking-benefit\.event-ticket\[data-tier-card-style\] \{ background: var\(--ticket-card-background\)/);
  assert.match(css, /\.booking-benefit\[data-benefit-kind="calendar"\]\[data-tier-card-style\]/);
  assert.match(css, /\.booking-benefit\.is-selected:not\(\.event-ticket, \[data-tier-card-style\], \[data-card-style\]\)/);
});

test('AC-003: benefit styling does not change booking selection or redemption eligibility', () => {
  const ui = read('booking/booking-benefits.js');
  const source = read('supabase/functions/_shared/booking-benefits.ts');
  assert.match(ui, /const selectableKinds = new Set\(\['points', 'event'\]\)/);
  assert.match(source, /selectable: false, selectionId: ''/);
  assert.match(ui, /ticketRequirementMet\(item\)/);
  assert.match(ui, /item\.selectable !== true/, 'unavailable offers are completely hidden');
  assert.match(ui, /!ticketRequirementMet\(item\)/, 'service, amount and party rules still apply');
  assert.match(ui, /input\.dataset\.bookingBenefitId = selectionId/);
  const html = read('booking/index.html');
  assert.match(html, /tier-palette=20261130-1/);
});


test('AC-004: calendar benefit cards use the same ten palette variables as tickets', () => {
  const palette = read('event-ticket-ui.css');
  const names = ['forest', 'midnight', 'ocean', 'sunset', 'lavender', 'rose', 'gold', 'platinum', 'mint', 'cherry'];
  for (const style of names) {
    assert.ok(palette.includes('.booking-benefit[data-benefit-kind="calendar"][data-tier-card-style="' + style + '"] {'), 'missing activity palette ' + style);
    assert.ok(palette.includes('.event-ticket[data-tier-card-style="' + style + '"]'), 'missing ticket palette ' + style);
  }
});


test('AC-005: event and activity benefits do not inherit the neutral point-ticket shell', () => {
  const ui = read('booking/booking-benefits.js');
  const bookingStyles = read('booking/booking-benefits.css');
  const calendarStyles = read('calendar/styles.css');
  const ticketStyles = read('event-ticket-ui.css');
  assert.match(ui, /card\.className = 'booking-benefit booking-benefit-compact'/);
  assert.match(ui, /if \(item\.kind === 'points'\) \{/);
  assert.match(ui, /card\.classList\.add\('ui-ticket'\)/);
  assert.match(ui, /window\.EventTicketUI\.applyTierCardStyle\(card, item\)/);
  assert.doesNotMatch(ui, /card\.classList\.add\('booking-benefit', 'ui-ticket'\)/);
  assert.match(bookingStyles, /border-left: 4px solid var\(--ticket-card-accent\)/);
  assert.match(bookingStyles, /\.booking-benefit-meta \{[\s\S]*?background: var\(--ticket-card-accent\)/);
  assert.match(calendarStyles, /\.calendar-detail-item\.is-tier-style \{ background: var\(--tier-card-background\)/);
  assert.match(ticketStyles, /\.event-ticket\[data-tier-card-style\]/);
  const html = read('booking/index.html');
  assert.match(html, /palette-parity=20261130-2/);
});

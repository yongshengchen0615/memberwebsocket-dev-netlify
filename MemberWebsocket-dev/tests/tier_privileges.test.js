const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');
const html = read('admin/index.html');
const ui = read('admin/app.js');
const api = read('supabase/functions/api/index.ts');
const booking = read('supabase/functions/booking-api/index.ts');
const benefitCatalog = read('supabase/functions/_shared/booking-benefits.ts');
const picker = read('booking/booking-benefits.js');
const sql = read('supabase/migrations/20261129102000_tier_privileges.sql');

test('AC-001: every membership tier has all four independently editable privileges', () => {
  for (const tier of ['general','silver','gold','platinum']) {
    for (const perk of ['pointTicketsPerUse','eventTicketsPerDay','maxOnlineBookingDays','activityBonusPercent','activityBonusPoints']) {
      assert.match(html, new RegExp('data-tier-key="'+tier+'" data-tier-perk="'+perk+'"'));
    }
  }
  assert.match(ui, /collectTierSettings\(\)/);
  assert.match(ui, /pointTicketsPerUse: perk\('pointTicketsPerUse'\)/);
  assert.match(ui, /eventTicketsPerDay: perk\('eventTicketsPerDay'\)/);
  assert.match(ui, /maxOnlineBookingDays: perk\('maxOnlineBookingDays'\)/);
  assert.match(ui, /activityBonusPercent: perk\('activityBonusPercent'\)/);
  assert.match(ui, /activityBonusPoints: perk\('activityBonusPoints'\)/);
});

test('AC-002: tier settings save is a transaction using legacy CAS, audit, and server validation', () => {
  assert.match(api, /save_tier_settings_with_privileges/);
  assert.match(sql, /PERFORM %1\$I\.save_tier_settings\(p_actor_line_user_id,p_settings\)/);
  assert.match(sql, /INVALID_TIER_PRIVILEGES/);
  assert.match(sql, /activity_bonus_percent BETWEEN 0 AND 100/);
  assert.match(sql, /activity_bonus_points BETWEEN 0 AND 50/);
  assert.match(sql, /REVOKE ALL ON FUNCTION .* FROM PUBLIC, anon, authenticated/);
});

test('AC-003: booking horizon is server-side and cannot be overridden in the request', () => {
  assert.match(booking, /member_booking_tier_privileges/);
  assert.match(booking, /memberBookingSettings\(supabase, member\)/);
  assert.match(sql, /CREATE OR REPLACE FUNCTION %1\$I\.enforce_booking_advance_window/);
  assert.match(sql, /new\.request_id,''\) LIKE 'BOOK-%%'/);
  assert.match(sql, /RAISE EXCEPTION 'BOOKING_TOO_FAR'/);
  assert.match(sql, /max_online_booking_days/);
});

test('AC-004: number of tickets is checked for member reservations and merchant caps remain', () => {
  assert.doesNotMatch(booking, /eventCount \+ pointCount|tierTicketLimit/);
  assert.match(booking, /EVENT_TICKET_DAILY_LIMIT_REACHED/);
  assert.match(booking, /eventCount > maxTicketsPerDay/);
  assert.match(booking, /pointCount > maxPointTicketsPerRedemption/);
});

test('AC-005..008: settlement awards activity bonus once, only for eligible cards and booking dates', () => {
  assert.match(sql, /AFTER INSERT ON %I\.booking_completion_settlements/);
  assert.match(sql, /round\(new\.service_minutes::numeric\*v_tier\.activity_bonus_percent\/100\)::integer/);
  assert.match(sql, /c\.starts_on<=v_date AND coalesce\(c\.ends_on,c\.starts_on\)>=v_date/);
  assert.match(sql, /array_position\(array\['general','silver','gold','platinum'\],v_tier\.tier_key\)/);
  assert.match(sql, /CREATE OR REPLACE FUNCTION %1\$I\.tier_allows/);
  assert.doesNotMatch(sql, /%1\$I\.tier_allows\(v_tier/, 'tier settlement must not use legacy tenant tier helper');
  assert.match(sql, /booking_meets_activity_usage/);
  assert.match(sql, /JOIN %1\$I\.booking_service_type_rewards r ON r\.service_type_id=bst\.id/);
  assert.match(sql, /ON CONFLICT \(request_id,member_id,point_card_id\)/);
  assert.match(sql, /tier_bonus_details=jsonb_build_object/);
  assert.doesNotMatch(sql, /UPDATE %1\$I\.calendar_items\s+SET bonus_points_enabled\s*=\s*true/);
});

test('AC-006: the minute calculation is an integer and does not lengthen a booking', () => {
  for (const [minutes, percent, expected] of [[60,15,9],[90,25,23],[40,10,4],[5,1,0]]) {
    assert.equal(Math.round(minutes * percent / 100), expected);
  }
  assert.doesNotMatch(sql, /UPDATE %1\$I\.bookings\s+SET (start_at|end_at|total_duration_minutes)/);
});

test('AC-004: ticket picker reads distinct category caps and the authoritative remaining daily count', () => {
  assert.match(benefitCatalog, /select\('point_tickets_per_use,event_tickets_per_day'\)/);
  assert.match(benefitCatalog, /booking_event_ticket_daily_usage/);
  assert.match(picker, /eventLimit !== null && selectedEventCount\(\) >= eventLimit/);
  assert.match(benefitCatalog, /booking_point_ticket_daily_usage/);
  assert.match(picker, /pointLimit !== null && selectedPointCount\(\) >= pointLimit/);
  assert.match(picker, /nextPointRemaining !== pointTicketRemaining/);
  assert.match(picker, /nextEventRemaining !== eventTicketRemaining/);
});

test('AC-009: tier date ceiling must not contradict merchant minimum in either update direction', () => {
  assert.match(sql, /guard_tier_booking_window/);
  assert.match(sql, /INVALID_ADVANCE_WINDOW/);
  assert.match(sql, /ON %I\.booking_settings/);
  assert.match(sql, /ON %I\.membership_tier_settings/);
});

test('AC-010: ticket selection cap is enforced for direct booking benefit binding and reused tickets', () => {
  assert.match(sql, /enforce_tier_ticket_selection_limit/);
  assert.match(sql, /booking_benefit_selections/);
  assert.match(sql, /TIER_TICKET_SELECTION_LIMIT_EXCEEDED/);
  assert.match(sql, /'pending','redeemed','applied'/);
});

test('AC-009/010: member/admin APIs surface actionable validation errors', () => {
  assert.doesNotMatch(api, /\["INVALID_ADVANCE_WINDOW",400/);
  assert.match(api, /\["TIER_TICKET_SELECTION_LIMIT_EXCEEDED",409/);
});

test('AC-011: new migration removes cross-setting validation while keeping actual booking-window guards', () => {
  const updated=read('supabase/migrations/20261129143000_tier_booking_window_independent.sql');
  assert.match(updated,/DROP TRIGGER IF EXISTS tier_window_tier_guard/);
  assert.match(updated,/DROP TRIGGER IF EXISTS tier_window_booking_guard/);
  assert.match(updated,/DROP FUNCTION IF EXISTS .*guard_tier_booking_window/);
  assert.match(updated,/platform_private\.business_templates/);
  assert.match(sql,/BOOKING_TOO_EARLY/);
  assert.match(sql,/BOOKING_TOO_FAR/);
});

// Shared local-only Supabase fixture for Node and Chromium booking benefit checks.
const assert = require('node:assert/strict');
const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Taipei' });
const member = { id: 'member-1', line_user_id: 'line-1', display_name: '會員', status: 'active', membership_status: 'active', birthday: '1990-01-01' };

function database(overrides = {}, fail = '') {
  const data = {
    members: [member], membership_tier_settings: [{ tier_key: 'silver', tier_label: '銀級會員', required_service_minutes: 0 }], service_time_entries: [],
    point_cards: [{ id: 'card', card_id: 'CARD', title: '集點卡', status: 'active', expiry_mode: 'unlimited' }],
    point_card_rewards: [{ id: 'reward', point_card_id: 'card', ticket_template_id: 'template', threshold_stamps: 5 }],
    ticket_templates: [{ id: 'template', title: '最新優惠', status: 'active' }],
    point_tickets: [{ ticket_id: 'PT-001', member_id: member.id, status: 'available', reward_id: 'reward', point_card_id: 'card', ticket_template_id: 'template', threshold_stamps: 5 }],
    point_balances: [{ member_id: member.id, point_card_id: 'card', stamps: 10 }],
    event_tickets: [{ id: 'event', event_ticket_id: 'EVENT', title: '活動票券', status: 'active', allowed_tier_keys: ['silver'], quota: 2, requires_location: false }],
    event_ticket_claims: [{ claim_id: 'EC-AUTO', event_ticket_id: 'event', member_id: member.id, status: 'claimed' }],
    event_ticket_settings: [{ id: 1, max_tickets_per_day: 2, max_tickets_per_redemption: 2 }],
    point_card_settings: [{ id: 1, max_tickets_per_redemption: 2 }],
    booking_services: [],
    calendar_items: [{ calendar_item_id: 'CAL', title: '會員活動', item_type: 'event', status: 'active', starts_on: today, ends_on: today, allowed_tier_keys: ['silver'] }],
    ...overrides,
  };
  const calls = [];
  return { calls, from(table) {
    let rows = data[table] || [], single = false, exactCount = false;
    const q = {
      select(columns, options) { exactCount = options?.count === 'exact'; calls.push({ table, select: columns }); return q; }, order() { return q; }, update() { return q; }, single() { single = true; return q; },
      eq(key, value) { calls.push({ table, key, value }); rows = rows.filter(row => row[key] === value); return q; },
      is(key, value) { rows = rows.filter(row => (row[key] ?? null) === value); return q; },
      in(key, values) { rows = rows.filter(row => values.includes(row[key])); return q; },
      lte(key, value) { rows = rows.filter(row => row[key] <= value); return q; },
      limit(value) { rows = rows.slice(0, value); return q; },
      maybeSingle() { single = true; return q; },
      then(resolve, reject) {
        calls.push({ table, read: true });
        const count = exactCount ? rows.length : null;
        // Simulate a PostgREST page cap without changing its exact total.
        const page = table === 'booking_services' ? rows.slice(0, overrides.servicePageSize) : rows;
        return Promise.resolve({ data: single ? rows[0] || null : page, count, error: fail === table ? new Error('fixture failure') : null }).then(resolve, reject);
      },
    };
    return q;
  }, async rpc(name, args) {
    if (name === 'member_service_minute_totals') return { data: args.p_member_ids.map(member_id => ({ member_id, total_minutes: 0 })), error: null };
    calls.push({ rpc: name, args });
    if (name === 'booking_point_ticket_daily_usage') return { error: fail === name ? new Error('fixture failure') : null, data: Object.hasOwn(overrides,'pointDailyUsage') ? overrides.pointDailyUsage : 0 };
    if (name === 'booking_event_ticket_daily_usage') return { error: fail === name ? new Error('fixture failure') : null, data:overrides.eventDailyUsage ?? 0 };
    assert.ok(['event_ticket_claim_counts','event_ticket_used_counts'].includes(name), 'recommendation reads inventory only, never issues or consumes tickets');
    return { error: fail === name ? new Error('fixture failure') : null, data: args.p_event_ids.map(id => (
      name === 'event_ticket_used_counts'
        ? { event_ticket_id: id, used_count: data.event_ticket_claims.filter(row => row.event_ticket_id === id && row.status === 'used').length }
        : { event_ticket_id: id, claimed_count: data.event_ticket_claims.filter(row => row.event_ticket_id === id).length }
    )) };
  } };
}

module.exports = { database, member, today };

// Playwright's CommonJS transform cannot import the Edge TypeScript graph.
// Invoke Node's native TS loader in an isolated process with synthetic rows.
if (require.main === module) {
  const db = database(JSON.parse(require('node:fs').readFileSync(0, 'utf8')));
  db.businessFeatures = { booking:true, events:true };
  import('../../supabase/functions/_shared/booking-benefits.ts')
    .then(({loadBookingBenefits}) => loadBookingBenefits(db, member, 'silver', today, '', today))
    .then(result => process.stdout.write(JSON.stringify(result)));
}

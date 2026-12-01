const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('./helpers/edge-test-fs.cjs');
const path = require('node:path');
const vm = require('node:vm');
const { stripTypeScriptTypes } = require('node:module');
const source = fs.readFileSync(path.join(__dirname, '../supabase/functions/api/index.ts'), 'utf8')
  .replace(/^import .*\n/gm, '').replace(/^export default .*;\s*$/gm, '');
function api() {
  const requireActiveAdminContract = async ({ supabase, identity, createError }) => {
    const result = await supabase.from('admins').select('*').eq('line_user_id', identity.lineUserId).maybeSingle();
    if (result.error) throw createError(500, 'DATABASE_ERROR', 'admin lookup failed');
    if (!result.data || result.data.role !== 'admin' || result.data.status !== 'active') {
      throw createError(403, 'ADMIN_PENDING', 'admin authorization required');
    }
    return result.data;
  };
  const verifyLineIdTokenContract = async ({ idToken, createError }) => {
    if (!idToken) throw createError(401, 'AUTH_REQUIRED', 'login required');
    return identity;
  };
  const context = vm.createContext({
    Deno: { serve() {}, env: { get() { return ''; } } },
    Date, Intl, Set, Map, console, crypto: require('node:crypto').webcrypto, TextEncoder,
    requireActiveAdminContract, verifyLineIdTokenContract,
    hasCurrentTermsConsent: async () => true,
  });
  vm.runInContext(stripTypeScriptTypes(fs.readFileSync(path.join(__dirname,'../supabase/functions/_shared/tier-visibility.ts'),'utf8').replace(/^import .*\n/gm,'').replace(/^export /gm,'')),context);
  const usage=fs.readFileSync(path.join(__dirname,'../supabase/functions/_shared/booking-ticket-usage.ts'),'utf8').replace(/^export /gm,'');
  vm.runInContext(stripTypeScriptTypes(usage),context);
  vm.runInContext(stripTypeScriptTypes(fs.readFileSync(path.join(__dirname,'../supabase/functions/_shared/booking-selection-context.ts'),'utf8').replace(/^import .*\n/gm,'').replace(/^export /gm,'')),context);
  // Execute the actual operations overview helper in the same VM as the API.
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../supabase/functions/_shared/admin-overview-stats.mjs'), 'utf8').replace(/^export /gm, ''), context);
  // API imports are intentionally stripped by this test harness. Execute the
  // real shared colour resolver to retain production behavior in the VM.
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../supabase/functions/_shared/offer-accent.mjs'), 'utf8').replace(/^export /gm, ''), context);
  vm.runInContext(stripTypeScriptTypes(source), context); return context;
}
const member = { id: 'member-A', line_user_id: 'line-A', display_name: 'Fixture', membership_status: 'active', status: 'active', is_test_account: false };
const identity = { lineUserId: member.line_user_id, displayName: member.display_name };
const card = { id: 'card-uuid', card_id: 'CARD', title: 'Card', status: 'active' };
const event = { id: 'event-uuid', event_ticket_id: 'EVENT', title: 'Event', status: 'active', quota: 3, allowed_tier_keys: ['general'] };
const fixture = {
  members: [member], admins: [{ line_user_id: 'line-A', role: 'admin', status: 'active', display_name: 'Fixture' }],
  membership_tier_settings: [{ tier_key: 'general', tier_label: '一般會員', required_service_minutes: 0 }],
  service_time_entries: [{ member_id: member.id, minutes: 40 }, { member_id: member.id, minutes: 10 }, { member_id: 'other', minutes: 999 }],
  point_cards: [card], point_balances: [{ member_id: member.id, point_card_id: card.id, stamps: 5 }],
  point_tickets: [{ member_id: member.id, point_card_id: card.id, ticket_id: 'AVAILABLE', status: 'available' }, { member_id: member.id, point_card_id: card.id, ticket_id: 'USED', status: 'used', points_spent: 2 }],
  event_tickets: [event], event_ticket_claims: [
    { member_id: 'other', event_ticket_id: event.id, claim_id: 'OTHER', status: 'available' },
    { member_id: member.id, event_ticket_id: 'archived-event', claim_id: 'HISTORY', status: 'used', event_tickets: { event_ticket_id: 'OLD' } },
  ],
};
function database({ rows = {}, errorTable, hold = () => false, calendarResultId = 'CAL-SAVED', rowLimit = Infinity } = {}) {
  const calls = [], releases = [], writes = [];
  const data = { ...fixture, ...rows };
  const client = { calls, releases, writes, from(table) {
    const filters = [], equalities = []; let single = false, options, columns;
    const q = { select(value, opts) { columns = value; options = opts; return q; },
      eq(key, value) { equalities.push([key, value]); filters.push(row => row[key] === value); return q; },
      in(key, values) { filters.push(row => values.includes(row[key])); return q; },
      is(key, value) { filters.push(row => value === null ? row[key] == null : row[key] === value); return q; },
      single() { single = true; return q; }, maybeSingle() { single = true; return q; },
      insert() { writes.push(table); return q; }, update() { writes.push(table); return q; },
      then(resolve, reject) {
        const selected = (data[table] || []).filter(row => filters.every(filter => filter(row))).slice(0, rowLimit);
        calls.push({ table, columns, equalities, returnedRows: selected.length, returnedBytes: Buffer.byteLength(JSON.stringify(selected)) });
        const result = { data: options?.head ? null : single ? selected[0] || null : selected, count: selected.length, error: table === errorTable ? { message: 'fixture database failure' } : null };
        const promise = hold(table, columns) ? new Promise(done => releases.push(() => done(result))) : Promise.resolve(result);
        return promise.then(resolve, reject);
      },
    };
    for (const method of ['order', 'range', 'gte', 'gt', 'lt', 'or', 'limit']) q[method] = () => q;
    return q;
  }, rpc(name, args) {
    calls.push({ table: name, args });
    if (name === 'apply_calendar_batch') return Promise.resolve({ data: [{ calendarItemId: calendarResultId }], error: name === errorTable ? { message: 'fixture database failure' } : null });
    if (name === 'member_ticket_booking_options') return Promise.resolve({data: data.bookingOptions || {points:{},event:{}}, error:name===errorTable?{message:'fixture database failure'}:null});
    if (name === 'member_service_minute_totals') {
      const totals = args.p_member_ids.map(member_id => ({ member_id, total_minutes: (data.service_time_entries || []).filter(row => row.member_id === member_id).reduce((sum, row) => sum + row.minutes, 0) }));
      const result = { data: totals, error: name === errorTable ? { message: 'fixture database failure' } : null };
      return hold(name) ? new Promise(resolve => releases.push(() => resolve(result))) : Promise.resolve(result);
    }
    if (name === 'event_ticket_claim_counts') {
      const counts = new Map();
      for (const claim of data.event_ticket_claims || []) {
        if (args.p_event_ids.includes(claim.event_ticket_id)) counts.set(claim.event_ticket_id, (counts.get(claim.event_ticket_id) || 0) + 1);
      }
      return Promise.resolve({ data: [...counts].map(([event_ticket_id, claimed_count]) => ({ event_ticket_id, claimed_count })), error: null });
    }
    return hold(name) ? new Promise(resolve => releases.push(() => resolve({ error: null }))) : Promise.resolve({ error: null });
  } }; return client;
}
const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

const calendarRow = (id, extra = {}) => ({
  calendar_item_id: id, title: `Activity ${id}`, item_type: 'activity',
  description: 'saved description', starts_on: '2026-11-27', ends_on: '2026-11-28',
  status: 'active', accent: '#123456', allowed_tier_keys: ['gold'], visibility_policy: 'all_members',
  link_label: 'Details', link_url: 'https://example.test/activity',
  created_at: '2026-11-26T01:00:00Z', updated_at: '2026-11-27T02:00:00Z', ...extra,
});

const activityRule = {
  itemType: 'event', title: 'Activity rule validation', requiredServiceIds: [],
  requiredServiceMatchMode: 'any', requiredServiceGroups: [],
  minBookingAmountMode: 'none', minBookingAmount: 0, minBookingServiceIds: [],
  minBookingPartySize: 0, maxBookingPartySize: 0,
};
const activitySaveShapes = [
  ['single', item => ['admin.calendar-items.save', { calendarItem: item }]],
  ['batch wrapped', item => ['admin.calendar-items.batch', { calendarItemOperations: [{ action: 'save', calendarItem: item }] }]],
  ['batch operation alias', item => ['admin.calendar-items.batch', { calendarItemOperations: [{ operation: 'save', calendarItem: item }] }]],
  ['batch default action', item => ['admin.calendar-items.batch', { calendarItemOperations: [{ calendarItem: item }] }]],
  ['batch empty action alias', item => ['admin.calendar-items.batch', { calendarItemOperations: [{ action: '', operation: 'save', calendarItem: item }] }]],
  ['batch flat', item => ['admin.calendar-items.batch', { calendarItemOperations: [{ action: 'save', ...item }] }]],
  ['batch flat default', item => ['admin.calendar-items.batch', { calendarItemOperations: [item] }]],
];
for (const [name, build] of activitySaveShapes) {
  for (const invalid of ['unknown selected service', 'unsupported party range']) test(`USAGE AC-004 ${name}: validates supplied rules even without requiredServiceIds (${invalid})`, async () => {
    const item = { ...activityRule };
    delete item.requiredServiceIds;
    if (invalid === 'unknown selected service') Object.assign(item, {
      minBookingAmountMode: 'selected_services', minBookingAmount: 500,
      minBookingServiceIds: ['00000000-0000-4000-8000-000000000099'],
    });
    else Object.assign(item, { minBookingPartySize: 2, maxBookingPartySize: 3 });
    const [action, payload] = build(item);
    const db = database();
    await assert.rejects(api().handleAction(db, identity, action, payload), {
      code: invalid === 'unknown selected service' ? 'INVALID_REQUIRED_SERVICE_IDS' : 'INVALID_BOOKING_PARTY_SIZE_RULE',
    });
    assert.equal(db.calls.some(call => call.table === 'apply_calendar_batch'), false, 'invalid conditions must not reach the write');
  });
}

test('USAGE AC-004 partial valid rules preserve the saved service and party conditions', async () => {
  const serviceId = '00000000-0000-4000-8000-000000000001';
  const row = calendarRow('CAL-SAVED', { item_type: 'event', required_service_ids: [serviceId], required_service_match_mode: 'all',
    required_service_groups: [], min_booking_amount_mode: 'total', min_booking_amount: 400,
    min_booking_service_ids: [], min_booking_party_size: 2, max_booking_party_size: 2 });
  const db = database({ rows: { calendar_items: [row], booking_services: [{ id: serviceId, title: '按摩', is_active: true }] } });
  await api().handleAction(db, identity, 'admin.calendar-items.save', {
    calendarItem: { calendarItemId: 'CAL-SAVED', itemType: 'event', title: row.title, minBookingAmountMode: 'total', minBookingAmount: 500 },
  });
  const item = db.calls.find(call => call.table === 'apply_calendar_batch').args.p_operations[0].calendarItem;
  assert.ok(Array.isArray(item.requiredServiceIds), 'partial updates must retain saved service conditions');
  assert.deepEqual(Array.from(item.requiredServiceIds), [serviceId]);
  assert.equal(item.requiredServiceMatchMode, 'all');
  assert.equal(item.minBookingPartySize, 2);
  assert.equal(item.maxBookingPartySize, 2);
  assert.equal(item.minBookingAmount, 500);
  assert.equal(db.calls.find(call => call.table === 'apply_calendar_batch').args.p_operations[0].expectedUpdatedAt, row.updated_at,
    'merging a partial usage snapshot must protect that snapshot with optimistic concurrency');
});

test('USAGE AC-004 a partial grouped condition retains its stored group and validates without itemType', async () => {
  const serviceId = '00000000-0000-4000-8000-000000000001';
  const row = calendarRow('CAL-SAVED', { item_type: 'event', required_service_groups: [[serviceId]],
    min_booking_amount_mode: 'total', min_booking_amount: 400, min_booking_party_size: 2, max_booking_party_size: 2 });
  const db = database({ rows: { calendar_items: [row], booking_services: [{ id: serviceId, title: '按摩' }] } });
  await api().handleAction(db, identity, 'admin.calendar-items.batch', {
    calendarItemOperations: [{ operation: 'save', calendarItem: { calendarItemId: 'CAL-SAVED', minBookingAmount: 500 } }],
  });
  const operation = db.calls.find(call => call.table === 'apply_calendar_batch').args.p_operations[0];
  assert.deepEqual(JSON.parse(JSON.stringify(operation.calendarItem.requiredServiceGroups)), [[serviceId]]);
  assert.equal(operation.calendarItem.itemType, 'event');
  assert.equal(operation.calendarItem.minBookingPartySize, 2);
  assert.equal(operation.expectedUpdatedAt, row.updated_at);
});

test('USAGE AC-004 partial usage read failure never reaches a write', async () => {
  const db = database({ errorTable: 'calendar_items' });
  await assert.rejects(api().handleAction(db, identity, 'admin.calendar-items.save', {
    calendarItem: { calendarItemId: 'CAL-SAVED', minBookingAmount: 500 },
  }), { code: 'DATABASE_ERROR' });
  assert.equal(db.calls.some(call => call.table === 'apply_calendar_batch'), false);
});

test('USAGE AC-004 complete editor payload retains the one-row readback without a pre-read', async () => {
  const db = database({ rows: { calendar_items: [calendarRow('CAL-SAVED')] } });
  await api().handleAction(db, identity, 'admin.calendar-items.save', {
    calendarItem: { ...activityRule, calendarItemId: 'CAL-SAVED' },
  });
  assert.equal(db.calls.filter(call => call.table === 'calendar_items').length, 1);
  assert.equal(db.calls.find(call => call.table === 'calendar_items').returnedRows, 1);
});

test('USAGE AC-004 legacy metadata saves omit usage defaults and keep saved conditions', async () => {
  const row = calendarRow('CAL-SAVED', { item_type: 'event', min_booking_party_size: 2, max_booking_party_size: 2 });
  const db = database({ rows: { calendar_items: [row] } });
  const result = await api().handleAction(db, identity, 'admin.calendar-items.save', {
    calendarItem: { calendarItemId: 'CAL-SAVED', itemType: 'event', title: 'Updated title' },
  });
  const item = db.calls.find(call => call.table === 'apply_calendar_batch').args.p_operations[0].calendarItem;
  assert.equal(Object.hasOwn(item, 'minBookingPartySize'), false);
  assert.equal(db.calls.some(call => call.table === 'booking_services'), false);
  assert.equal(result.calendarItem.minBookingPartySize, 2);
  assert.equal(result.calendarItem.maxBookingPartySize, 2);
});
for (const mode of ['create', 'update']) test(`CRUD AC-003 calendar ${mode}: return the committed row beyond the list limit without loading unrelated rows`, async () => {
  const row = calendarRow('CAL-SAVED');
  const db = database({ rows: { calendar_items: [...Array.from({ length: 1000 }, (_, i) => calendarRow(`CAL-${i}`)), row] }, rowLimit: 1000 });
  const result = await api().handleAction(db, identity, 'admin.calendar-items.save', {
    calendarItem: { title: row.title, ...(mode === 'update' ? { calendarItemId: 'CAL-SAVED' } : {}) },
    expectedUpdatedAt: mode === 'update' ? '2026-11-26T01:00:00Z' : '',
  });
  assert.equal(result.calendarItem?.calendarItemId, 'CAL-SAVED');
  assert.equal(result.calendarItem?.title, row.title);
  assert.deepEqual(Array.from(result.calendarItem.allowedTierKeys), ['gold']);
  assert.equal(result.calendarItem.visibilityPolicy, 'all_members');
  assert.equal(result.calendarItem.linkUrl, row.link_url);
  assert.equal(result.calendarItem.updatedAt, row.updated_at);
  const query = db.calls.find(call => call.table === 'calendar_items');
  assert.deepEqual(query.equalities, [['calendar_item_id', 'CAL-SAVED']]);
  assert.equal(query.returnedRows, 1);
  assert.equal(query.returnedBytes, Buffer.byteLength(JSON.stringify([row])));
  const mutation = db.calls.find(call => call.table === 'apply_calendar_batch');
  assert.equal(mutation.args.p_actor_line_user_id, identity.lineUserId);
  assert.equal(mutation.args.p_operations[0].action, 'save');
  assert.equal(mutation.args.p_operations[0].calendarItem.bonusPointsEnabled, false);
});
test('CRUD AC-003 calendar list and batch retain all mapped records', async () => {
  const rows = [calendarRow('CAL-A'), calendarRow('CAL-B', { status: 'draft' })];
  for (const [action, payload] of [['admin.calendar-items.list', {}], ['admin.calendar-items.batch', { calendarItemOperations: [] }]]) {
    const db = database({ rows: { calendar_items: rows } });
    const result = await api().handleAction(db, identity, action, payload);
    assert.deepEqual(Array.from(result.calendarItems, row => row.calendarItemId), ['CAL-A', 'CAL-B']);
    assert.deepEqual(db.calls.find(call => call.table === 'calendar_items').equalities, []);
  }
});
test('CRUD AC-003 calendar missing committed ID never falls back to a full read', async () => {
  for (const calendarResultId of ['', 'CAL-NOT-FOUND']) {
    const db = database({ calendarResultId, rows: { calendar_items: [calendarRow('CAL-OTHER')] } });
    const result = await api().handleAction(db, identity, 'admin.calendar-items.save', { calendarItem: { calendarItemId: 'untrusted-input-id' } });
    assert.equal(result.calendarItem, null);
    assert.deepEqual(db.calls.find(call => call.table === 'calendar_items').equalities, [['calendar_item_id', calendarResultId]]);
  }
});
test('CRUD AC-003 calendar save propagates mutation/read failure and rejects unauthorized writes', async () => {
  for (const errorTable of ['apply_calendar_batch', 'calendar_items']) {
    const db = database({ errorTable });
    await assert.rejects(api().handleAction(db, identity, 'admin.calendar-items.save', { calendarItem: { title: 'Activity' } }), { code: 'DATABASE_ERROR' });
    if (errorTable === 'apply_calendar_batch') assert.equal(db.calls.some(call => call.table === 'calendar_items'), false);
  }
  const denied = database({ rows: { admins: [] } });
  await assert.rejects(api().handleAction(denied, identity, 'admin.calendar-items.save', {}), { code: 'ADMIN_PENDING' });
  assert.equal(denied.calls.some(call => call.table === 'apply_calendar_batch' || call.table === 'calendar_items'), false);
});

test('profile reads start together, retain member isolation and produce correct totals', async () => {
  const db = database({ hold: () => true }); const pending = api().profileFor(db, member);
  await flush(); assert.deepEqual(db.calls.map(c => c.table).sort(), ['member_service_minute_totals', 'membership_tier_settings']);
  db.releases.forEach(release => release()); const profile = await pending;
  assert.equal(profile.serviceMinutesTotal, 50); assert.equal(profile.lineUserId, 'line-A');
});
test('admin bootstrap queries tiers once and returns all required sections', async () => {
  const db = database(); const result = await api().handleAction(db, identity, 'admin.bootstrap', {});
  assert.equal(db.calls.filter(c => c.table === 'membership_tier_settings').length, 1);
  for (const key of ['members', 'tierSettings', 'cards', 'tickets', 'eventTickets', 'calendarItems', 'messagePresets']) assert.ok(Array.isArray(result[key]), key);
  assert.equal(result.members[0].serviceMinutesTotal, 50); assert.equal(result.role, 'Admin');
  assert.ok(result.memberPage); assert.ok(result.stats);
});
test('AC-016: admin bootstrap reuses one tier query for legacy ticket and calendar colour projection', async () => {
  const db = database({rows:{
    membership_tier_settings: [
      {tier_key:'general',tier_label:'銅級會員',required_service_minutes:0,style_key:'forest'},
      {tier_key:'silver',tier_label:'銀級會員',required_service_minutes:60,style_key:'rose'}
    ],
    calendar_items: [calendarRow('OLD-SILVER',{item_type:'event',accent:'#e3e3e3',allowed_tier_keys:['silver','gold']})]
  }});
  const result = await api().handleAction(db,identity,'admin.bootstrap',{});
  assert.equal(db.calls.filter(c=>c.table==='membership_tier_settings').length,1);
  assert.equal(result.eventTickets[0].accentMode,'lowest_tier');
  assert.equal(result.eventTickets[0].tierStyleKey,'forest');
  assert.equal(result.calendarItems[0].accentMode,'lowest_tier');
  assert.equal(result.calendarItems[0].tierStyleKey,'rose');
  assert.equal(result.calendarItems[0].accent,'#e891ab', 'old HEX is replaced on read without modifying stored row');
  assert.equal(db.writes.length,0,'bootstrap does not write member or calendar data');
});
test('point balance and ticket reads wait for issuance, then start together', async () => {
  const db = database({ hold: table => ['issue_eligible_point_tickets_for_member', 'point_balances', 'point_tickets'].includes(table) });
  const pending = api().pointBootstrap(db, member); await flush();
  assert.equal(db.calls.filter(c => c.table === 'issue_eligible_point_tickets_for_member').length, 1);
  assert.equal(db.calls.filter(c => ['point_balances', 'point_tickets'].includes(c.table)).length, 0);
  db.releases.shift()(); await flush();
  assert.equal(db.calls.filter(c => ['point_balances', 'point_tickets'].includes(c.table)).length, 2);
  db.releases.forEach(release => release()); const result = await pending;
  assert.equal(result.cards[0].stamps, 5); assert.equal(result.cardDetails.CARD.tickets[0].ticketId, 'AVAILABLE');
  assert.equal(result.history[0].ticketId, 'USED'); assert.equal(result.history[0].cardTitle, 'Card'); assert.equal(result.history[0].pointsSpent, 2);
});
test('empty active cards skip identity lookup and issuance', async () => {
  const db = database({ rows: { point_cards: [{ ...card, status: 'draft' }] } });
  const result = await api().pointBootstrap(db, member);
  assert.equal(result.cards.length, 0); assert.equal(result.historyTotal, 0);
  assert.equal(db.calls.filter(c => c.table === 'point_cards').length, 1);
  assert.equal(db.calls.filter(c => c.table === 'issue_eligible_point_tickets_for_member').length, 0);
});
test('event bootstrap counts issued stock and never advertises an unissued claim', async () => {
  const withoutClaim = await api().eventBootstrap(database(), member);
  assert.equal(withoutClaim.offers.length, 0, 'unissued templates are not visible');
  const rows = { event_ticket_claims: [
    ...fixture.event_ticket_claims,
    { member_id: member.id, event_ticket_id: event.id, claim_id: 'ISSUED', status: 'claimed', ticket_type: 'coupon', ticket_title: 'Event' }
  ] };
  const result = await api().eventBootstrap(database({ rows }), member);
  assert.equal(result.offers.length, 1);
  assert.equal(result.offers[0].claim.claimId, 'ISSUED');
  assert.equal(result.offers[0].canClaim, false);
  assert.equal(result.offers[0].ticket.claimedCount, 2);
  assert.equal(result.usedTicketCount, 1);
  assert.equal(result.usedTickets[0].claim.claimId, 'HISTORY');
  assert.equal(result.usedTickets[0].ticket.eventTicketId, 'OLD');
});
test('AC-TICKET-STYLE-007: previously used custom-colour ticket inherits its campaign lowest eligible card style', async () => {
  const historyClaim = {
    member_id:member.id,event_ticket_id:'archived-event',
    claim_id:'HISTORY-SILVER',status:'used',ticket_title:'歷史銀級券',
    ticket_type:'coupon',ticket_description:'保留當時的票券說明',
    event_tickets:{event_ticket_id:'OLD-SILVER',allowed_tier_keys:['silver','gold'],accent:'#e3e3e3'}
  };
  const db = database({rows:{
    membership_tier_settings:[
      {tier_key:'general',required_service_minutes:0,style_key:'sunset'},
      {tier_key:'silver',required_service_minutes:60,style_key:'platinum'},
      {tier_key:'gold',required_service_minutes:150,style_key:'gold'}
    ],
    event_ticket_claims:[historyClaim]
  }});
  const result = await api().eventBootstrap(db,member);
  const used = result.usedTickets.find(row=>row.claim?.claimId==='HISTORY-SILVER');
  assert.ok(used,'history claim is retained');
  assert.equal(used.ticket.tierStyleKey,'platinum');
  assert.equal(used.ticket.accent,'#b8cadc');
  assert.equal(used.ticket.accentMode,'lowest_tier');
  assert.equal(used.ticket.description,'保留當時的票券說明','usage snapshot content stays unchanged');
  assert.equal(used.canUse,false,'a used ticket does not become redeemable');
  assert.equal(db.writes.length,0,'no history data is changed to restyle its card');
});

test('event bootstrap exposes fixed tickets only to members who own the issued claim', async () => {
  const issued = { ...event, id: 'fixed-issued', event_ticket_id: 'FIXED-ISSUED', title: 'Issued Fixed', fixed_ticket_template_id: 'template-A' };
  const unissued = { ...event, id: 'fixed-unissued', event_ticket_id: 'FIXED-UNISSUED', title: 'Unissued Fixed', fixed_ticket_template_id: 'template-B' };
  const rows = {
    event_tickets: [event, issued, unissued],
    event_ticket_claims: [
      { member_id: member.id, event_ticket_id: issued.id, claim_id: 'FIXED-CLAIM', status: 'claimed', ticket_type: 'coupon', ticket_title: 'Issued Fixed' },
      { member_id: member.id, event_ticket_id: 'archived-event', claim_id: 'HISTORY', status: 'used', event_tickets: { event_ticket_id: 'OLD' } },
    ],
  };
  const result = await api().eventBootstrap(database({ rows }), member);
  assert.deepEqual(result.offers.map(offer => offer.ticket.eventTicketId), ['FIXED-ISSUED']);
  assert.equal(result.offers[0].claim.claimId, 'FIXED-CLAIM');
  assert.equal(result.offers.some(offer => offer.ticket.eventTicketId === 'FIXED-UNISSUED'), false);
});
test('transferred-out physical ticket moves to sender history with recipient and date, not active offers', async () => {
  const transferred = {
    event_ticket_id:event.id,claim_id:'SENT-CLAIM',sender_member_id:member.id,
    receiver_member_id:'member-B',receiver:{display_name:'好友小明'},
    created_at:'2026-11-26T09:20:00Z',event_tickets:event,
  };
  const otherSender = { ...transferred,claim_id:'NOT-MINE',sender_member_id:'other' };
  const db = database({ rows: { event_ticket_transfers:[transferred,otherSender] } });
  const result = await api().eventBootstrap(db,member);
  assert.equal(result.offers.length,0,'sender no longer has an actionable ticket');
  assert.equal(result.usedTicketCount,2,'existing used history plus exactly one sent gift');
  const archived = result.usedTickets.find(offer => offer.claim?.claimId === 'SENT-CLAIM');
  assert.ok(archived,'the real sender-scoped transfer remains in persistent history');
  assert.equal(archived.transferredOut,true);
  assert.equal(archived.history,true);
  assert.equal(archived.claim.status,'transferred');
  assert.equal(archived.transferredToDisplayName,'好友小明');
  assert.equal(archived.transferredAt,'2026-11-26T09:20:00Z');
  assert.equal(archived.canUse,false);
  assert.equal(archived.ticket.eventTicketId,'EVENT');
  assert.equal(result.usedTickets.some(x => x.claim?.claimId === 'NOT-MINE'),false,'other senders are isolated');
  assert.equal(db.calls.filter(c => c.table === 'event_ticket_transfers').length,2);
  assert.match(db.calls.find(c => c.table==='event_ticket_transfers' && c.columns?.includes('receiver:members'))?.columns || '',/event_tickets\(\*\)/);
});

test('a distinct physical claim stays active when an older claim of the same event was transferred',async()=>{
  const sent = { event_ticket_id:event.id,claim_id:'OLDER-SENT',sender_member_id:member.id,
    receiver:{display_name:'好友'},created_at:'2026-11-26T09:20:00Z',event_tickets:event };
  const owned = { member_id:member.id,event_ticket_id:event.id,claim_id:'NEW-OWNED',status:'claimed',ticket_type:'coupon' };
  const result = await api().eventBootstrap(database({rows:{
    event_ticket_transfers:[sent],
    event_ticket_claims:[...fixture.event_ticket_claims,owned],
  }}),member);
  assert.equal(result.offers.length,1);
  assert.equal(result.offers[0].claim.claimId,'NEW-OWNED');
  assert.equal(result.offers[0].transferredOut,false);
  assert.equal(result.usedTickets.some(offer=>offer.claim?.claimId==='OLDER-SENT'),true);
});

test('received gold-only ticket is visible and usable for a general-tier member, but cannot be re-gifted', async () => {
  const goldEvent = { ...event, allowed_tier_keys: ['gold'] };
  const claim = { member_id: member.id, event_ticket_id: event.id, claim_id:'GIFT-CLAIM', status:'claimed', ticket_type:'coupon', ticket_title:'Gifted Gold' };
  const rows = {
    event_tickets:[goldEvent],
    event_ticket_claims:[claim],
    event_ticket_transfers:[{ event_ticket_id:event.id, claim_id:'GIFT-CLAIM', receiver_member_id:member.id }],
    bookingOptions:{points:{},event:{'GIFT-CLAIM':[{bookingId:'BOOK-1'}]}}
  };
  const result = await api().eventBootstrap(database({rows}),member);
  assert.equal(result.offers.length,1);
  assert.equal(result.offers[0].receivedAsGift,true);
  assert.equal(result.offers[0].tierEligible,true);
  assert.equal(result.offers[0].locked,false);
  assert.equal(result.offers[0].canUse,true);
  assert.equal(result.offers[0].canClaim,false);
});
test('an owned non-gifted gold-only ticket retains tier restrictions', async () => {
  const result = await api().eventBootstrap(database({rows:{
    event_tickets:[{...event,allowed_tier_keys:['gold']}],
    event_ticket_claims:[{member_id:member.id,event_ticket_id:event.id,claim_id:'NOT-GIFT',status:'claimed'}],
    bookingOptions:{points:{},event:{'NOT-GIFT':[{bookingId:'BOOK-1'}]}}
  }}),member);
  assert.equal(result.offers.length,1);
  assert.equal(result.offers[0].receivedAsGift,false);
  assert.equal(result.offers[0].tierEligible,false);
  assert.equal(result.offers[0].canUse,false);
});
test('event transfer action ignores caller-supplied sender and forwards verified identity', async () => {
  const db = database();
  await api().handleAction(db, identity, 'user.event.ticket.transfer', {
    claimId: 'CLAIM', receiverMemberCode: 'MEMBERB1', requestId: 'TRANSFER123456',
    lineUserId: 'forged-owner', memberId: 'forged-member'
  });
  const rpc = db.calls.find(c => c.table === 'transfer_event_ticket_to_friend');
  assert.ok(rpc, 'the transfer must run the SQL guard');
  assert.equal(rpc.args.p_actor_line_user_id, identity.lineUserId);
  assert.equal(rpc.args.p_claim_id, 'CLAIM');
  assert.equal(rpc.args.p_receiver_member_code, 'MEMBERB1');
});

test('no active events still returns historical tickets and skips active-claim queries', async () => {
  const db = database({ rows: { event_tickets: [] } }); const result = await api().eventBootstrap(db, member);
  assert.equal(result.offers.length, 0); assert.equal(result.usedTicketCount, 1);
  assert.equal(db.calls.filter(c => c.table === 'event_ticket_claims').length, 1);
});
for (const [fn, table] of [['profileFor', 'membership_tier_settings'], ['profileFor', 'member_service_minute_totals'], ['pointBootstrap', 'point_balances'], ['pointBootstrap', 'point_tickets'], ['eventBootstrap', 'event_tickets'], ['eventBootstrap', 'event_ticket_claims'], ['pointBootstrap', 'member_ticket_booking_options'], ['eventBootstrap', 'member_ticket_booking_options']]) {
  test(`${fn}: ${table} failure rejects instead of returning partial success`, async () => {
    await assert.rejects(api()[fn](database({ errorTable: table }), member), { code: 'DATABASE_ERROR' });
  });
}
test('unauthorized admin and disabled member cannot start optimized bootstrap queries', async () => {
  const context = api();
  const adminDb = database({ rows: { admins: [{ line_user_id: 'line-A', role: 'none', status: 'pending' }] } });
  await assert.rejects(context.handleAction(adminDb, identity, 'admin.bootstrap', {}), { code: 'ADMIN_PENDING' });
  assert.deepEqual(adminDb.calls.map(c => c.table), ['admins']);
  const memberDb = database({ rows: { members: [{ ...member, status: 'disabled' }] } });
  await assert.rejects(context.handleAction(memberDb, identity, 'user.pointcard.bootstrap', {}), { code: 'MEMBER_DISABLED' });
  // ensureMember also updates last_login_at before checking active membership.
  assert.ok(memberDb.calls.every(c => c.table === 'members'));
});

test('ticket eligibility options stay scoped to the authenticated member',async()=>{
  const db=database({rows:{bookingOptions:{points:{AVAILABLE:[{bookingId:'qa-booking'}]},event:{}}}});const result=await api().pointBootstrap(db,member);
  assert.equal(result.cardDetails.CARD.tickets[0].eligibleBookings[0].bookingId,'qa-booking');
  assert.equal(db.calls.find(c=>c.table==='member_ticket_booking_options').args.p_member_id,member.id);
});
for(const [action,refField,ref,kind]of [['user.pointcard.ticket.redeem','ticketId','AVAILABLE','points'],['user.event.ticket.redeem','claimId','OWNED','event']])test(action+' uses authenticated identity and selected booking, rejecting missing booking before mutation',async()=>{
  const context=api(),db=database({rows:{event_ticket_claims:[{member_id:member.id,event_ticket_id:event.id,claim_id:'OWNED',status:'claimed',event_tickets:event}]}});
  await assert.rejects(context.handleAction(db,identity,action,{[refField]:ref}),{code:'BOOKING_TICKET_CONFIRMATION_REQUIRED'});
  assert.equal(db.calls.some(c=>c.table==='redeem_member_tickets_for_booking_request'),false);
  const bookingId='10000000-0000-4000-8000-000000000001';
  await context.handleAction(db,identity,action,{[refField]:ref,bookingId,requestId:'QA-USE-123456',lineUserId:'forged-owner',memberId:'forged-member'});
  const args=db.calls.find(c=>c.table==='redeem_member_tickets_for_booking_request').args;
  assert.equal(args.p_line_user_id,identity.lineUserId);assert.equal(args.p_booking_id,bookingId);assert.equal(args.p_kind,kind);assert.equal(args.p_request_id,'QA-USE-123456');assert.deepEqual(Array.from(args.p_refs),[ref]);
});

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('./helpers/edge-test-fs.cjs');
const path = require('node:path');
const vm = require('node:vm');
const { stripTypeScriptTypes } = require('node:module');
const source = fs.readFileSync(path.join(__dirname, '../supabase/functions/api/index.ts'), 'utf8')
  .replace(/^import .*\n/gm, '').replace(/^export default .*;\s*$/gm, '');
function api(scopedBusiness = null) {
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
    ...require('../supabase/functions/_shared/member-birthday.ts'),
    Deno: { serve() {}, env: { get() { return ''; } } },
    Date, Intl, Set, Map, console, crypto: require('node:crypto').webcrypto, TextEncoder,
    requireActiveAdminContract, verifyLineIdTokenContract,
    ...require('../supabase/functions/_shared/offer-usable-dates.mjs'),
    hasCurrentTermsConsent: async () => true,
    ...(scopedBusiness ? { businessContext: () => scopedBusiness } : {}),
  });
  vm.runInContext(stripTypeScriptTypes(fs.readFileSync(path.join(__dirname,'../supabase/functions/_shared/tier-visibility.ts'),'utf8').replace(/^import .*\n/gm,'').replace(/^export /gm,'')),context);
  const usage=fs.readFileSync(path.join(__dirname,'../supabase/functions/_shared/booking-ticket-usage.ts'),'utf8').replace(/^export /gm,'');
  vm.runInContext(stripTypeScriptTypes(usage),context);
  vm.runInContext(stripTypeScriptTypes(fs.readFileSync(path.join(__dirname,'../supabase/functions/_shared/booking-selection-context.ts'),'utf8').replace(/^import .*\n/gm,'').replace(/^export /gm,'')),context);
  // Execute the actual operations overview helper in the same VM as the API.
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../supabase/functions/_shared/admin-overview-stats.mjs'), 'utf8').replace(/^export /gm, ''), context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../supabase/functions/_shared/admin-point-settings.mjs'), 'utf8').replace(/^export /gm, ''), context);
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
        let selected = (data[table] || []).filter(row => filters.every(filter => filter(row))).slice(0, rowLimit);
        // Do not let the full fixture mask a column missing from the wallet projection.
        if (table === 'membership_tier_settings' && columns !== '*') {
          selected = selected.map(row => Object.fromEntries(columns.split(',').map(key => [key, row[key]])));
        }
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
    if (name === 'member_friend_referral_coupon_sources') return Promise.resolve({data:data.friendCouponSources || {},error:name===errorTable?{message:'fixture database failure'}:null});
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

test('AC449-POINTS: a rejected tier privilege edit is a form error, not a session or database error', async () => {
  const db = database();
  let saves = 0;
  db.rpc = async (name, args) => {
    assert.equal(name, 'save_tier_settings_with_privileges');
    assert.equal(args.p_actor_line_user_id, identity.lineUserId);
    saves++;
    return { error: { message: 'INVALID_TIER_PRIVILEGES' } };
  };
  const handler = api({features:{membership:true,points:false}});
  await assert.rejects(handler.handleAction(db, identity, 'admin.member-tiers.save', {
    tierSettings:[{tierKey:'silver', activityBonusPoints:5}],
  }), {status:400, code:'INVALID_TIER_PRIVILEGES'});
  assert.equal(saves,1);
});

const calendarRow = (id, extra = {}) => ({
  calendar_item_id: id, title: `Activity ${id}`, item_type: 'activity',
  description: 'saved description', starts_on: '2026-11-27', ends_on: '2026-11-28',
  status: 'active', accent: '#123456', allowed_tier_keys: ['gold'], visibility_policy: 'all_members',
  link_label: 'Details', link_url: 'https://example.test/activity',
  created_at: '2026-11-26T01:00:00Z', updated_at: '2026-11-27T02:00:00Z', ...extra,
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
test('AC-455-POINT-01: one point-card read supplies active issuance IDs, balances and history without leaking row IDs', async () => {
  const second = { ...card, id:'row-B', card_id:'SECOND', title:'Second' };
  const rows = {
    point_cards: [second, { ...card, id:'row-draft', card_id:'DRAFT', status:'draft' }, card],
    point_balances: [...fixture.point_balances, {member_id:member.id, point_card_id:second.id, stamps:14}],
    point_tickets: [...fixture.point_tickets,
      {member_id:member.id, point_card_id:second.id, ticket_id:'HISTORY-B', status:'used'},
      {member_id:member.id, point_card_id:'row-draft', ticket_id:'DRAFT-ONLY', status:'used'},
      {member_id:'other', point_card_id:second.id, ticket_id:'OTHER-MEMBER', status:'available'}],
  };
  const db = database({rows});
  const result = await api().handleAction(db,identity,'user.pointcard.bootstrap',{memberId:'other'});
  const issued = db.calls.filter(c => c.table === 'issue_eligible_point_tickets_for_member');
  assert.equal(issued.length,1);
  assert.equal(issued[0].args.p_member_id,member.id);
  assert.deepEqual(Array.from(issued[0].args.p_point_card_ids),[second.id,card.id]);
  assert.deepEqual(Array.from(result.cards, c => [c.cardId,c.stamps]),[['SECOND',14],['CARD',5]]);
  assert.equal(result.cardDetails.CARD.tickets[0].ticketId,'AVAILABLE');
  assert.equal(result.cardDetails.SECOND.tickets.length,0);
  assert.deepEqual(Array.from(result.history, t => [t.ticketId,t.cardTitle]),[['USED','Card'],['HISTORY-B','Second']]);
  assert.doesNotMatch(JSON.stringify(result),/card-uuid|row-B|row-draft|DRAFT-ONLY|OTHER-MEMBER/);
  assert.equal(db.calls.filter(c => c.table === 'point_cards').length,1);
});
test('AC-455-POINT-02: detail keeps the original card identity for this read and reloads it on the next request', async () => {
  const context = api(),cards = [card];
  const rows = {point_cards:cards, point_balances:[...fixture.point_balances,
    {member_id:member.id,point_card_id:'replacement',stamps:32}]};
  const fetched = Promise.withResolvers();
  const db = database({rows,hold:(table,columns) => {
    if (table !== 'point_cards' || columns !== '*') return false;
    fetched.resolve();
    return true;
  }});
  const detail = client => context.handleAction(client,identity,'user.pointcard.detail',{cardId:'CARD'});
  const first = detail(db);
  await fetched.promise;
  cards.splice(0,1,{...card,id:'replacement',title:'Replacement'});
  db.releases.shift()();
  const a = await first,b = await detail(database({rows}));
  assert.deepEqual([a.detail.card.title,a.detail.card.stamps],['Card',5]);
  assert.deepEqual([b.detail.card.title,b.detail.card.stamps],['Replacement',32]);
  assert.equal(db.calls.filter(c => c.table === 'point_cards').length,1);
});
test('AC-455-POINT-03: same public code stays local to each concurrent shop and admin still sees drafts', async () => {
  const context = api(),shops = ['east','west'].map((id,i) => database({rows:{
    point_cards:[{...card,id,title:id},{...card,id:id+'-draft',card_id:'HIDDEN',status:'draft'}],
    point_balances:[{member_id:member.id,point_card_id:id,stamps:i+1}],
  }}));
  const results = await Promise.all(shops.map(db => context.pointBootstrap(db,member)));
  for (const [i,db] of shops.entries()) {
    const issued = db.calls.find(c => c.table === 'issue_eligible_point_tickets_for_member');
    assert.deepEqual(Array.from(issued.args.p_point_card_ids),[i===0?'east':'west']);
    assert.equal(results[i].cardDetails.CARD.card.stamps,i+1);
    assert.equal(results[i].cards.length,1);
    const settings = await context.adminCards(db);
    assert.deepEqual(Object.keys(settings).sort(),['cards','tickets']);
    assert.deepEqual(Array.from(settings.cards,c=>c.status),['active','draft']);
    assert.equal(db.calls.filter(c => c.table === 'point_cards').length,2);
  }
});
test('AC-455-POINT-04: no issuance after a failed settings read or a disabled detail request',async()=>{
  const context = api();
  for (const errorTable of ['point_cards','point_card_rewards','ticket_templates']){
    const db = database({errorTable});
    await assert.rejects(context.pointBootstrap(db,member),{code:'DATABASE_ERROR'});
    assert.equal(db.calls.some(c=>c.table==='issue_eligible_point_tickets_for_member'),false);
  }
  const db=database({rows:{members:[{...member,status:'disabled'}]}});
  await assert.rejects(context.handleAction(db,identity,'user.pointcard.detail',{cardId:'CARD'}),{code:'MEMBER_DISABLED'});
  assert.ok(db.calls.every(c=>c.table==='members'));
});
test('AC-455-EVENT-01: one projected tier read covers the member, owned, used and transferred tickets', async () => {
  const tiers = [
    {tier_key:'general',tier_label:'一般',required_service_minutes:0,style_key:'rose',event_tickets_per_day:4},
    {tier_key:'silver',tier_label:'銀級',required_service_minutes:60,style_key:'mint',max_online_booking_days:15},
  ];
  const db = database({rows:{
    membership_tier_settings:tiers,
    event_ticket_claims:[
      {member_id:member.id,event_ticket_id:event.id,claim_id:'MINE',status:'available'},
      {member_id:member.id,event_ticket_id:'old',claim_id:'USED',status:'used',event_tickets:{...event,allowed_tier_keys:['silver']}},
      {member_id:'other',event_ticket_id:event.id,claim_id:'OTHER',status:'available'},
    ],
    event_ticket_transfers:[{sender_member_id:member.id,claim_id:'SENT',event_ticket_id:event.id,
      created_at:'2026-12-25T12:30:00Z',event_tickets:event}],
  }});
  const result = await api().handleAction(db,identity,'user.event.bootstrap',{memberId:'other'});
  const reads = db.calls.filter(c => c.table === 'membership_tier_settings');
  assert.equal(reads.length,1);
  assert.equal(reads[0].columns,'tier_key,tier_label,required_service_minutes,style_key');
  assert.ok(reads[0].returnedBytes < Buffer.byteLength(JSON.stringify(tiers)));
  assert.equal(result.profile.tier,'一般');
  assert.equal(result.profile.tierProgress.nextTierLabel,'銀級');
  assert.equal(result.profile.tierProgress.remainingServiceMinutes,10);
  assert.equal(result.profile.tierStyleKey,'rose');
  assert.equal(result.offers.length,1);
  assert.equal(result.offers[0].claim.claimId,'MINE');
  assert.equal(result.offers[0].ticket.tierStyleKey,'rose');
  assert.equal(result.usedTickets.find(t=>t.claim.claimId==='USED').ticket.tierStyleKey,'mint');
  assert.equal(result.usedTickets.find(t=>t.claim.claimId==='SENT').ticket.tierStyleKey,'rose');
  assert.ok(result.usedTickets.every(t=>!t.canUse));
  assert.deepEqual(db.calls.filter(c=>c.table==='issue_member_tier_event_tickets').map(c=>c.args.p_member_id),[member.id]);
  assert.deepEqual(db.writes,['members']);
});

test('AC-455-EVENT-02: concurrent shops and a subsequent ticket detail each read their own current tiers',async()=>{
  const context=api();
  const tier={tier_key:'general',tier_label:'一般',required_service_minutes:0,style_key:'ocean'};
  const wallet=row=>database({rows:{membership_tier_settings:[row],event_tickets:[]}});
  const a=wallet(tier),b=wallet({...tier,style_key:'rose'});
  const read=db=>context.handleAction(db,identity,'user.event.bootstrap',{});
  const [first,second]=await Promise.all([read(a),read(b)]);
  assert.equal(first.usedTickets[0].ticket.tierStyleKey,'ocean');
  assert.equal(second.usedTickets[0].ticket.tierStyleKey,'rose');
  for(const db of [a,b])assert.equal(db.calls.filter(c=>c.table==='membership_tier_settings').length,1);
  // A shop's next read must reflect new settings even if the client object is reused.
  tier.style_key='mint';
  const detail=await context.handleAction(a,identity,'user.event.ticket.detail',{eventTicketId:'OLD'});
  assert.equal(detail.offer.ticket.tierStyleKey,'mint');
  assert.equal(a.calls.filter(c=>c.table==='membership_tier_settings').length,2);
  const empty=database({rows:{event_tickets:[],event_ticket_claims:[]}});
  assert.equal((await read(empty)).usedTicketCount,0);
  assert.equal(empty.calls.filter(c=>c.table==='membership_tier_settings').length,1);
});

test('AC-455-EVENT-03: authorization and issuance gate the read, and tier failure never returns a partial wallet',async()=>{
  const context=api();
  const read=db=>context.handleAction(db,identity,'user.event.bootstrap',{});
  const disabled=database({rows:{members:[{...member,status:'disabled'}]}});
  await assert.rejects(read(disabled),{code:'MEMBER_DISABLED'});
  const noConsent=database();
  context.hasCurrentTermsConsent=async()=>false;
  await assert.rejects(read(noConsent),{code:'TERMS_RECONSENT_REQUIRED'});
  context.hasCurrentTermsConsent=async()=>true;
  const issuance=database(),rpc=issuance.rpc;
  issuance.rpc=(name,args)=>name==='issue_member_tier_event_tickets'?Promise.resolve({error:{message:'offline'}}):rpc(name,args);
  await assert.rejects(read(issuance),{code:'DATABASE_ERROR'});
  for(const db of [disabled,noConsent,issuance])assert.ok(db.calls.every(c=>c.table==='members'));
  const failed=database({errorTable:'membership_tier_settings'});
  await assert.rejects(read(failed),{code:'DATABASE_ERROR'});
  assert.equal(failed.calls.filter(c=>c.table==='membership_tier_settings').length,1);
  assert.equal(failed.calls.some(c=>c.table==='event_ticket_claim_counts'),false);
});

test('AC-455-EVENT-04: the wallet projection does not narrow administrator tier settings',async()=>{
  const db=database({rows:{membership_tier_settings:[{tier_key:'general',tier_label:'一般',required_service_minutes:0,
    point_tickets_per_use:0,event_tickets_per_day:3,max_online_booking_days:17,show_monthly_privileges:false}]}});
  const result=await api().handleAction(db,identity,'admin.bootstrap',{});
  assert.deepEqual(db.calls.filter(c=>c.table==='membership_tier_settings').map(c=>c.columns),['*']);
  const [tier]=result.tierSettings;
  assert.equal(tier.pointTicketsPerUse,0);
  assert.equal(tier.eventTicketsPerDay,3);
  assert.equal(tier.maxOnlineBookingDays,17);
  assert.equal(tier.showMonthlyPrivileges,false);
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
test('event wallet labels only physical administrator issues and preserves other validity gates', async () => {
  const claim = {member_id:member.id,event_ticket_id:event.id,status:'claimed'};
  const result = await api().eventBootstrap(database({rows:{
    event_tickets:[{...event,allowed_tier_keys:['gold']}],
    event_ticket_claims:[
      {...claim,claim_id:'EXPIRED-AWARD',administrator_issued:true,expires_at:'2000-01-01T00:00:00Z'},
      {...claim,claim_id:'ADMIN-AWARD',administrator_issued:true},
      {...claim,claim_id:'ORDINARY-CLAIM'},
      {...claim,claim_id:'OTHER-MEMBER-AWARD',member_id:'other',administrator_issued:true},
    ],
    bookingOptions:{points:{},event:Object.fromEntries(['ADMIN-AWARD','ORDINARY-CLAIM','EXPIRED-AWARD'].map(id=>[id,[{bookingId:'BOOK-1'}]]))},
  }}),member);
  const byClaim = new Map(result.offers.map(offer=>[offer.claim.claimId,offer]));
  assert.equal(byClaim.size,3);
  assert.equal(byClaim.get('ADMIN-AWARD').claim.sourceLabel,'管理員發放');
  assert.equal(byClaim.get('ADMIN-AWARD').canUse,true);
  assert.equal(byClaim.get('ORDINARY-CLAIM').claim.sourceLabel,undefined);
  assert.equal(byClaim.get('ORDINARY-CLAIM').canUse,false);
  assert.equal(byClaim.get('EXPIRED-AWARD').canUse,false);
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

test('AC-003: only owned referral claims receive private friendship provenance in current or used tickets',async()=>{
  const current={...event,id:'ref-now',event_ticket_id:'REF-NOW',ticket_type:'referral',referral_source_event_ticket_id:'campaign'};
  const history={...current,id:'ref-used',event_ticket_id:'REF-USED'};
  const rows={event_tickets:[current,history,event],friendCouponSources:{
    'REF-CLAIM':'陳○（BBBB）','REF-USED-CLAIM':'林○（CCCC）','NON-REF':'不應顯示','OTHER-OWNER':'不應顯示',
  },event_ticket_claims:[
    {member_id:member.id,event_ticket_id:current.id,claim_id:'REF-CLAIM',status:'claimed',ticket_type:'referral'},
    {member_id:member.id,event_ticket_id:history.id,claim_id:'REF-USED-CLAIM',status:'used',ticket_type:'referral',event_tickets:history},
    {member_id:member.id,event_ticket_id:event.id,claim_id:'NON-REF',status:'claimed',ticket_type:'coupon'},
    {member_id:'other',event_ticket_id:current.id,claim_id:'OTHER-OWNER',status:'claimed',ticket_type:'referral'},
  ]};
  const db=database({rows});
  const result=await api({entitlements:{}}).eventBootstrap(db,member);
  const sources=(offers)=>Object.fromEntries(offers.map(o=>[o.claim?.claimId,o.friendCouponSource]));
  assert.deepEqual(sources(result.offers),{'REF-CLAIM':'陳○','NON-REF':undefined});
  assert.deepEqual(sources(result.usedTickets),{'REF-USED-CLAIM':'林○'});
  assert.deepEqual(db.calls.filter(c=>c.table==='member_friend_referral_coupon_sources').map(c=>c.args.p_member_id),[member.id]);
  const unavailable=database({rows,errorTable:'member_friend_referral_coupon_sources'});
  const fallback=await api({entitlements:{}}).eventBootstrap(unavailable,member);
  assert.equal(fallback.offers.length,result.offers.length);
  assert.equal(fallback.offers.find(o=>o.claim?.claimId==='REF-CLAIM').friendCouponSource,undefined);
});

test('AC447-002: admin settings retain an explicit zero, and member selection edits read the booking day from the owner row', async () => {
  const handler = api();
  const settings = handler.tierSettingsClient([
    {point_tickets_per_use:0, event_tickets_per_day:null},
    {point_tickets_per_use:null, event_tickets_per_day:0},
  ]);
  assert.deepEqual(Array.from(settings, row => [row.pointTicketsPerUse, row.eventTicketsPerDay]), [[0,null],[null,0]]);
  const bookingId = 'dab12859-aafe-4b17-84db-f0d28a0d0b3f';
  const db = database({rows:{bookings:[{
    id:bookingId, member_id:member.id, status:'confirmed', booking_date:'2030-01-03',
    start_time:'10:00', end_time:'10:30',
  }]}});
  handler.loadBookingBenefits = async (client,owner,tier,today,exclude,date) => ({owner:owner.id,exclude,date});
  const response = await handler.handleAction(db,identity,'user.pointcard.booking-selections.detail',
    {bookingId,bookingDate:'2099-12-31',memberId:'other'});
  assert.deepEqual(response.options,{owner:member.id,exclude:bookingId,date:'2030-01-03'});
  const rejection = handler.mapDatabaseError({message:'POINT_TICKET_DAILY_LIMIT_REACHED'});
  assert.equal(rejection.status,409);
  assert.equal(rejection.code,'POINT_TICKET_DAILY_LIMIT_REACHED');
});

test('AC447-003: point ticket allowance uses authenticated member and Taipei day, with no usage read for unlimited tickets', async () => {
  const js = fs.readFileSync(path.join(__dirname,'../supabase/functions/pointcard-extension-api/index.ts'),'utf8');
  const {remainingTicketCount} = await import('../supabase/functions/_shared/tier-ticket-category-limits.mjs');
  const db = database({rows:{point_card_settings:[{id:1,max_tickets_per_redemption:5}]}});
  let cap=2, used=1;
  const reads=[];
  db.rpc = async (key, params) => {
    reads.push([key, params]);
    if(key==='member_ticket_category_caps') return {data:{pointTicketsPerUse:cap}};
    assert.equal(key,'booking_point_ticket_daily_usage');
    return {data:used};
  };
  const ctx = vm.createContext({
    db:()=>db, memberIdentity:async()=>identity, consumeRateLimit:async()=>{}, json:(_,payload)=>payload.data,
    bookingTicketUsageError:()=>null, remainingTicketCount, Date:class extends Date {constructor(){super('2026-12-31T16:01:00Z');}},
    ApiError:class extends Error{constructor(status,code,message){super(message);this.status=status;this.code=code;}},
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../supabase/functions/_shared/admin-point-settings.mjs'),'utf8').replace(/^export /gm,''),ctx);
  vm.runInContext(stripTypeScriptTypes(js.slice(js.indexOf('async function globalSetting('),js.indexOf('async function redeemTickets('))),ctx);
  const get = () => ctx.memberSetting(null,{memberId:'other',bookingDate:'2099-12-31'});
  const allowance=await get();
  assert.equal(allowance.maxTicketsPerRedemption,2);
  assert.equal(allowance.pointTicketRemaining,1);
  assert.deepEqual(JSON.parse(JSON.stringify(reads)),[
    ['member_ticket_category_caps',{p_member_id:member.id}],
    ['booking_point_ticket_daily_usage',{p_member_id:member.id,p_booking_date:'2027-01-01',p_exclude_booking_id:null}],
  ]);
  used=3;
  assert.equal((await get()).pointTicketRemaining,0);
  used=null;
  await assert.rejects(get(),{code:'DATABASE_ERROR'});
  cap=0;
  reads.length=0;
  assert.equal((await get()).pointTicketRemaining,null);
  assert.equal(reads.length,1);
  const rejection=ctx.mapRpcError({message:'POINT_TICKET_DAILY_LIMIT_REACHED'});
  assert.equal(rejection.status,409);
  assert.equal(rejection.code,'POINT_TICKET_DAILY_LIMIT_REACHED');
});

test('AC447-05-edge: point ticket retries reach the idempotent RPC after a lower cap, new batches still obey SQL limits', async () => {
  const setting = {id:1, max_tickets_per_redemption:2};
  const ticketIds = ['PT-9','PT-10'];
  const client = database({rows:{
    point_card_settings:[setting],
    point_tickets:ticketIds.map(ticket_id=>({ticket_id,member_id:member.id,status:'used'})),
  }});
  const calls = [];
  let rpcResult = {data:{alreadyApplied:false,globalMaxTicketsPerRedemption:2}};
  client.rpc = async (name,args) => {
    if (name==='consume_api_rate_limit') return {data:true};
    calls.push([name,args]);
    return rpcResult;
  };
  let handle;
  const ctx = vm.createContext({
    Deno:{serve:fn=>{handle=fn;},env:{get:()=>''}}, Response, TextEncoder, crypto:require('node:crypto').webcrypto,
    hasCurrentTermsConsent:async()=>true,
  });
  const usage = fs.readFileSync(path.join(__dirname,'../supabase/functions/_shared/booking-ticket-usage.ts'),'utf8');
  const edge = fs.readFileSync(path.join(__dirname,'../supabase/functions/pointcard-extension-api/index.ts'),'utf8');
  vm.runInContext(stripTypeScriptTypes(usage.replace(/^export /gm,'')),ctx);
  vm.runInContext(stripTypeScriptTypes(edge.replace(/^import .*\n/gm,''),{mode:'transform'}),ctx);
  ctx.db = () => client;
  ctx.memberIdentity = async () => identity;
  const redeem = async (requestId='POINT-DAY-DIRECT',ids=ticketIds) => {
    const body = JSON.stringify({operation:'member.redeem',bookingId:'no-booking',requestId,ticketIds:ids});
    const response = await handle(new Request('https://test.invalid/',{method:'POST',body}));
    const result = await response.json();
    assert.equal(response.status,result.status);
    return result;
  };
  assert.equal((await redeem()).data.alreadyApplied,false);
  setting.max_tickets_per_redemption = 1;
  rpcResult = {data:{alreadyApplied:true,globalMaxTicketsPerRedemption:2}};
  const replay = await redeem();
  assert.equal(replay.status,200);
  assert.equal(replay.data.alreadyApplied,true);
  assert.equal(replay.data.maxTicketsPerRedemption,2);
  assert.deepEqual(replay.data.tickets.map(t=>t.ticketId),ticketIds);
  const expected = ['redeem_member_tickets_for_booking_request',{
    p_line_user_id:identity.lineUserId,p_booking_id:null,p_kind:'points',p_refs:ticketIds,p_request_id:'POINT-DAY-DIRECT',p_location:null,
  }];
  assert.deepEqual(JSON.parse(JSON.stringify(calls)),[expected,expected]);
  for (const [code,ids] of [['TICKET_BATCH_LIMIT_EXCEEDED',['PT-11','PT-12']],['POINT_TICKET_DAILY_LIMIT_REACHED',['PT-11']]]) {
    rpcResult = {error:{message:code}};
    const fresh = await redeem('FRESH-'+code,ids);
    assert.equal(fresh.status,409);
    assert.equal(fresh.error.code,code);
    assert.equal(calls.at(-1)[1].p_request_id,'FRESH-'+code);
  }
  assert.equal(calls.length,4);
});

test('AC-455-CALENDAR-01: profile-only calendar requests read only profile tier fields',async()=>{
  const tiers=[{tier_key:'general',tier_label:'銅級',required_service_minutes:0,style_key:'forest',event_tickets_per_day:3},
    {tier_key:'silver',tier_label:'銀級',required_service_minutes:60,style_key:'rose',max_online_booking_days:30}];
  const db=database({rows:{membership_tier_settings:tiers}});
  const result=await api().handleAction(db,identity,'user.calendar.bootstrap',{view:'member-profile-only'});
  const reads=db.calls.filter(c=>c.table==='membership_tier_settings');
  assert.equal(reads.length,1);
  assert.equal(reads[0].columns,'tier_key,tier_label,required_service_minutes,style_key');
  assert.ok(reads[0].returnedBytes<Buffer.byteLength(JSON.stringify(tiers)));
  assert.equal(result.profile.tier,'銅級');
  assert.equal(result.profile.tierProgress.nextTierLabel,'銀級');
  assert.equal(result.profile.tierProgress.remainingServiceMinutes,10);
  assert.ok(!db.calls.some(c=>c.table==='calendar_items'));
});

test('AC-455-CALENDAR-02: fallback calendar reuses the projected tier list for eligibility and event accent',async()=>{
  const db=database({rows:{membership_tier_settings:[{tier_key:'general',tier_label:'銅級',required_service_minutes:0,style_key:'forest'},
    {tier_key:'silver',tier_label:'銀級',required_service_minutes:60,style_key:'rose',event_tickets_per_day:2}],
    event_ticket_settings:[{id:1,visibility_policy:'higher_preview'}],
    calendar_items:[calendarRow('ONLY-SILVER',{item_type:'event',allowed_tier_keys:['silver']}),calendarRow('CLOSED',{status:'draft',item_type:'event',allowed_tier_keys:['general']})]}});
  const result=await api().handleAction(db,identity,'user.calendar.bootstrap',{});
  const reads=db.calls.filter(c=>c.table==='membership_tier_settings');
  assert.equal(reads.length,1);
  assert.equal(reads[0].columns,'tier_key,tier_label,required_service_minutes,style_key');
  assert.equal(result.profile.tierStyleKey,'forest');
  assert.equal(result.items.length,1);
  assert.equal(result.items[0].calendarItemId,'ONLY-SILVER');
  assert.equal(result.items[0].tierStyleKey,'rose');
  assert.equal(result.items[0].locked,true);
  assert.equal(result.items[0].tierEligible,false);
});

test('AC-455-CALENDAR-03: calendar reads remain request-local and deny disabled members',async()=>{
  const context=api();
  const makeDb=style=>database({rows:{membership_tier_settings:[{tier_key:'general',tier_label:'銅級',required_service_minutes:0,style_key:style}],
    calendar_items:[calendarRow('EVENT',{item_type:'event',allowed_tier_keys:['general']})]}});
  const a=makeDb('forest'),b=makeDb('rose');
  const call=db=>context.handleAction(db,identity,'user.calendar.bootstrap',{});
  const [first,second]=await Promise.all([call(a),call(b)]);
  assert.equal(first.profile.tierStyleKey,'forest');assert.equal(first.items[0].tierStyleKey,'forest');
  assert.equal(second.profile.tierStyleKey,'rose');assert.equal(second.items[0].tierStyleKey,'rose');
  for(const db of [a,b])assert.equal(db.calls.filter(c=>c.table==='membership_tier_settings').length,1);
  const denied=database({rows:{members:[{...member,status:'disabled'}]}});
  await assert.rejects(call(denied),{code:'MEMBER_DISABLED'});
  assert.ok(denied.calls.every(c=>c.table==='members'));
  const bad=database({errorTable:'membership_tier_settings'});
  await assert.rejects(call(bad),{code:'DATABASE_ERROR'});
});

test('AC449: event list and detail remove direct use outside the Taipei date and use booking dates independently without extra reads', async () => {
  const handler = api();
  const booking = {bookingId:'BOOK-1',bookingDate:'2028-02-29'};
  const wrongDay = {bookingId:'BOOK-2',bookingDate:'2028-03-02'};
  const direct = {bookingId:'no-booking'};
  const dates = ['2028-02-29'];
  const offers = [
    {key:'DIRECT', options:[direct]},
    {key:'BOTH', options:[booking,direct]},
    {key:'BOOK', options:[booking], ticket:{min_booking_amount_mode:'total',min_booking_amount:200}},
    {key:'LEGACY', options:[direct], ticket:{usable_dates:null}},
    {key:'GIFT', options:[direct], ticket:{allowed_tier_keys:['gold'],ticket_type:'lottery'}},
    {key:'LOCKED', options:[direct], ticket:{allowed_tier_keys:['gold']}},
    {key:'EXPIRED', options:[direct], claim:{expires_at:'2000-01-01T00:00:00Z'}},
    {key:'RESERVED', options:[]},
  ];
  const rows = {
    event_tickets:offers.map(({key,ticket})=>({...event,id:key,event_ticket_id:key,ticket_type:'coupon',usable_dates:dates,...ticket})),
    event_ticket_claims:[...fixture.event_ticket_claims,...offers.map(({key,claim})=>({
      member_id:member.id,event_ticket_id:key,claim_id:key,status:'claimed',...claim
    }))],
    booking_benefit_selections:[{member_id:member.id,benefit_kind:'event',benefit_ref:'RESERVED',status:'pending'}],
    event_ticket_transfers:[{event_ticket_id:'GIFT',claim_id:'GIFT',receiver_member_id:member.id}],
    bookingOptions:{points:{},event:Object.fromEntries(offers.map(({key,options})=>[key,options]))},
  };
  let now = Date.parse('2028-02-28T15:59:59.999Z');
  handler.Date = class extends Date { constructor(...args) { super(...(args.length ? args : [now])); } static now(){return now;} };
  const list = async () => {
    const db = database({rows});
    const result = await handler.handleAction(db,identity,'user.event.bootstrap',{today:'2028-02-29',memberId:'other',usableDatesEnabled:true});
    assert.ok(result.usedTickets.some(t=>t.claim.claimId==='HISTORY' && !t.canUse));
    assert.deepEqual(db.writes,['members']);
    assert.deepEqual(db.calls.filter(c=>c.table==='member_ticket_booking_options').map(c=>c.args.p_member_id),[member.id]);
    assert.ok(result.offers.every(o=>!('usableDates' in o.ticket) && !('usable_dates' in o.ticket)));
    return {byId:Object.fromEntries(result.offers.map(o=>[o.claim.claimId,o])),calls:db.calls.map(c=>c.table)};
  };
  assert.equal(handler.usableDatesEnabled,true);
  handler.usableDatesEnabled = false; // Prior release, with no columns in its catalog.
  const before = await list();
  assert.equal(before.byId.DIRECT.canUse,true);
  assert.ok(!('directUseDateBlocked' in before.byId.DIRECT));
  handler.usableDatesEnabled = true;
  const {byId,calls} = await list();
  assert.deepEqual(calls,before.calls);
  for(const id of ['DIRECT','BOTH','GIFT']) {
    assert.equal(byId[id].canUse,false,id);
    assert.equal(byId[id].availability,'active');
    assert.equal(byId[id].directUseDateBlocked,true);
    assert.match(byId[id].usageDisabledReason,/今天.*指定使用日/);
    assert.ok(!byId[id].eligibleBookings.some(b=>b.bookingId==='no-booking'));
  }
  assert.equal(byId.GIFT.receivedAsGift,true);
  assert.equal(byId.GIFT.tierEligible,true);
  assert.deepEqual(Array.from(byId.BOTH.eligibleBookings),[booking]);
  assert.deepEqual(byId.BOOK,before.byId.BOOK);
  assert.equal(byId.BOOK.canUse,true);
  assert.deepEqual(byId.LEGACY,before.byId.LEGACY);
  assert.equal(byId.RESERVED.reservedForBooking,true);
  assert.equal(byId.EXPIRED.availability,'expired');
  assert.equal(byId.LOCKED.tierEligible,false);
  for(const id of ['LOCKED','EXPIRED','RESERVED']) {
    assert.equal(byId[id].canUse,false);
    assert.ok(!byId[id].directUseDateBlocked);
  }
  handler.offerDateWritesEnabled = false; // Pausing editors must preserve existing constraints.
  assert.deepEqual(await list(),{byId,calls});
  const detail = await handler.handleAction(database({rows}),identity,'user.event.ticket.detail',{eventTicketId:'DIRECT'});
  assert.equal(detail.offer.directUseDateBlocked,true);
  now++;
  const allowed = await list();
  assert.deepEqual(allowed,before);
  rows.bookingOptions.event.BOOK=[wrongDay,{bookingId:'missing-day'}];
  rows.bookingOptions.event.BOTH=[wrongDay,direct];
  const serviceDayRestricted=await list();
  assert.equal(serviceDayRestricted.byId.BOOK.canUse,false);
  assert.deepEqual(Array.from(serviceDayRestricted.byId.BOOK.eligibleBookings),[]);
  assert.deepEqual(Array.from(serviceDayRestricted.byId.BOTH.eligibleBookings),[direct]);
  assert.equal(serviceDayRestricted.byId.BOTH.canUse,true);
  assert.ok(!serviceDayRestricted.byId.BOTH.directUseDateBlocked);
  rows.bookingOptions.event.BOOK=[booking];
  rows.bookingOptions.event.BOTH=[booking,direct];
  now+=86400000;
  assert.deepEqual(await list(),{byId,calls});
});

const offerDateShop={slug:'synthetic-offer',features:{booking:true,events:true,calendar:true}};
test('AC449-LIVE-09 date edits require a current merchant, booking, technician and full offer permissions',async()=>{
  for(const [feature,action,field,offer] of [
    ['calendar','admin.calendar-items','calendarItems',{calendarItem:{itemType:'event',startsOn:'2028-02-29',usableDates:['2028-02-29']}}],
    ['events','admin.event-tickets','eventTickets',{eventTicket:{ticketType:'coupon',usableDates:null}}],
  ]){
    const features=offerDateShop.features;
    for(const shop of [null,{...offerDateShop,features:{...features,booking:false}},
      {...offerDateShop,features:{...features,technician:false}},
      {...offerDateShop,features:{...features,[feature]:false}},
      {...offerDateShop,operatorActionGrants:[feature+'.tiers']}]){
      const handler=api(shop),dates=['2026-11-27'];
      const db=database({rows:{event_tickets:[{...event,ticket_type:'coupon',usable_dates:dates}],
        calendar_items:[calendarRow('CAL-ACTIVE',{item_type:'event',usable_dates:dates})]}});
      const response=await handler.handleAction(db,identity,action+'.list',{usableDatesEnabled:true});
      assert.equal(response.usableDatesEnabled,undefined);
      assert.equal(response[field][0].usableDates,undefined);
      await assert.rejects(handler.handleAction(db,identity,action+'.save',{...offer,usableDatesEnabled:true}),{code:'OFFER_DATES_DISABLED'});
      assert.equal(db.calls.some(c=>c.table==='apply_calendar_batch'),false);
      assert.deepEqual(db.writes,[]);
    }
    const allowed=api({...offerDateShop,operatorActionGrants:[feature+'.manage']});
    assert.equal((await allowed.handleAction(database(),identity,action+'.list',{})).usableDatesEnabled,true);
  }
});

test('AC449: disabled date selection is rejected before any calendar or ticket mutation, even on batch saves', async () => {
  const item = { itemType:'event', title:'A', startsOn:'2028-02-29', usableDates:['2028-02-29'] };
  for (const [action, payload] of [
    ['admin.calendar-items.save', { calendarItem:item }],
    ['admin.calendar-items.batch', { calendarItemOperations:[{action:'save',calendarItem:item}] }],
    ['admin.event-tickets.save', { eventTicket:{ticketType:'coupon', usableDates:null} }],
  ]) {
    const db = database();
    const handler=api(offerDateShop);
    handler.offerDateWritesEnabled=false;
    await assert.rejects(handler.handleAction(db, identity, action, { ...payload, usableDatesEnabled:true, offerDateWritesEnabled:true }),
      {code:'OFFER_DATES_DISABLED'});
    assert.equal(db.calls.some(c=>c.table==='apply_calendar_batch'||c.table==='event_tickets'),false);
  }
});

test('AC449-LIVE-02 admin editor capability and date lists require an active admin and can be paused without exposing saved fields',async()=>{
  const handler=api(offerDateShop);
  const dates=['2026-11-27'];
  const rows={event_tickets:[{...event,ticket_type:'coupon',usable_dates:dates}],
    calendar_items:[calendarRow('CAL-ACTIVE',{item_type:'event',usable_dates:dates})]};
  for (const [action,field] of [['admin.calendar-items.list','calendarItems'],['admin.event-tickets.list','eventTickets']]){
    const read=(items=rows)=>handler.handleAction(database({rows:items}),identity,action,{});
    await assert.rejects(read({...rows,admins:[]}),{code:'ADMIN_PENDING'});
    const active=await read();
    assert.equal(active.usableDatesEnabled,true);
    assert.deepEqual(active[field][0].usableDates,dates);
    handler.offerDateWritesEnabled=false;
    const paused=await read();
    assert.equal(paused.usableDatesEnabled,undefined);
    assert.equal(paused[field][0].usableDates,undefined);
    handler.offerDateWritesEnabled=true;
  }
});

test('AC449: isolated calendar editor forwards dates in the original transaction and returns only its own row',async()=>{
  const handler=api(offerDateShop);
  assert.equal(handler.offerDateWritesEnabled,true);
  const usableDates=['2026-11-27'];
  const row=calendarRow('CAL-SAVED',{item_type:'event',usable_dates:usableDates});
  const db=database({rows:{calendar_items:[calendarRow('NOT-MINE'),row]}});
  const item={calendarItemId:row.calendar_item_id,itemType:'event',startsOn:row.starts_on,endsOn:row.ends_on,usableDates};
  const save=(calendarItem,expectedUpdatedAt)=>handler.handleAction(db,identity,'admin.calendar-items.save',{calendarItem,expectedUpdatedAt});
  await assert.rejects(save(item),{code:'CONFLICT'});
  await assert.rejects(save({...item,usableDates:[]},row.updated_at),{code:'INVALID_OFFER_DATES'});
  const saved=await save(item,row.updated_at);
  assert.deepEqual(saved.calendarItem.usableDates,usableDates);
  const writes=db.calls.filter(c=>c.table==='apply_calendar_batch');
  assert.equal(writes.length,1);
  assert.deepEqual(writes[0].args.p_operations[0].calendarItem.usableDates,usableDates);
  assert.equal(writes[0].args.p_operations[0].expectedUpdatedAt,row.updated_at);
  assert.equal(handler.calendarClient(row).usableDates,undefined);
  assert.equal(handler.eventTicketClient({...event,ticket_type:'coupon',usable_dates:usableDates}).usableDates,undefined);
});

test('AC449: restricted ticket updates compare the original version at write time, older tabs omit date changes',async()=>{
  const handler=api(offerDateShop);
  assert.equal(handler.offerDateWritesEnabled,true);
  const version='2026-11-20T00:00:00Z';
  const row={...event,ticket_type:'coupon',updated_at:version,usable_dates:['2026-11-27']};
  const db=database({rows:{event_tickets:[row]}});
  const original=db.from;
  const payloads=[];
  db.from=table=>{
    const q=original(table);
    if(table==='event_tickets')q.update=payload=>{payloads.push(payload);return q;};
    return q;
  };
  const input={eventTicketId:'EVENT',ticketType:'coupon',status:'draft',title:'A',description:'B',usageMethod:'C',
    usageInstructions:'D',allowedTierKeys:['general'],minBookingAmountMode:'none',requiredServiceIds:[],
    minBookingPartySize:0,maxBookingPartySize:0};
  const save=(data,expectedUpdatedAt)=>handler.saveEventTicket(db,identity.lineUserId,{eventTicket:{...input,...data},expectedUpdatedAt});
  const selected={usableDates:row.usable_dates};
  await assert.rejects(save(selected),{code:'CONFLICT'});
  await assert.rejects(save(selected,'2026-11-15T00:00:00Z'),{code:'CONFLICT'});
  assert.equal(payloads.length,0);
  const result=await save(selected,version);
  assert.deepEqual(payloads[0].usable_dates,row.usable_dates);
  assert.deepEqual(result.eventTicket.usableDates,row.usable_dates);
  assert.ok(db.calls.some(c=>c.table==='event_tickets'&&c.equalities.some(([k,v])=>k==='updated_at'&&v===version)));
  await save({},version);
  assert.equal(Object.hasOwn(payloads[1],'usable_dates'),false);
  await save({usableDates:null},version);
  assert.equal(payloads[2].usable_dates,null);
});

test('AC449: legacy batch shapes cannot carry the new dates outside the validated editor path',async()=>{
  const item={itemType:'event',startsOn:'2028-01-01',usableDates:['2028-01-01']};
  for(const op of [item,{calendarItem:item},{operation:'save',calendarItem:item},{action:'save',...item}]){
    const db=database();
    await assert.rejects(api().handleAction(db,identity,'admin.calendar-items.batch',{calendarItemOperations:[op]}),{code:'INVALID_CALENDAR_BATCH'});
    assert.equal(db.calls.some(c=>c.table==='apply_calendar_batch'),false);
  }
});
test('AC449: an updated leave roster or a closed feature is an actionable save error',async()=>{
  const handler=api(offerDateShop);
  assert.equal(handler.offerDateWritesEnabled,true);
  for(const [message,code,status] of [['PLATFORM_INVALID_INPUT','INVALID_OFFER_DATES',400],['PLATFORM_FEATURE_DISABLED','OFFER_DATES_DISABLED',403]]){
    const db=database();
    const original=db.rpc;
    db.rpc=(name,args)=>name==='apply_calendar_batch'?Promise.resolve({error:{message}}):original(name,args);
    const calendarItem={itemType:'event',startsOn:'2028-01-01',usableDates:['2028-01-01']};
    await assert.rejects(handler.handleAction(db,identity,'admin.calendar-items.save',{calendarItem}),{code,status});
  }
});

test('AC449-read-04 event activity read keeps joined member and terms checks without bootstrap issuance',async()=>{
 const action='user.event.member-activities';
 const shop={id:'11111111-1111-4111-8111-111111111111',slug:'fixture-shop',status:'active',runtime_schema:'business_'+'1'.repeat(32),features:{events:true,calendar:true}};
 const body={business:shop.slug,action,view:'member-profile-only',clientType:'event'};
 const context=api(shop),db=database();
 assert.equal(context.clientTypeForAction(action),'event');
 const {profile}=await context.handleAction(db,identity,action,body);
 assert.equal(profile.lineUserId,identity.lineUserId);
 assert.deepEqual(Object.keys(profile).sort(),['birthday','lineUserId','tierKey']);
 assert.deepEqual(db.writes,[]);
 const unknown=database({rows:{members:[]}});
 await assert.rejects(context.handleAction(unknown,identity,action,body),{code:'MEMBERSHIP_REQUIRED'});
 assert.deepEqual(unknown.writes,[]);
 const inactive=database({rows:{members:[{...member,status:'disabled'}]}});
 await assert.rejects(context.handleAction(inactive,identity,action,body),{code:'MEMBER_DISABLED'});
 assert.deepEqual(inactive.writes,[]);
 assert.equal(db.calls.filter(c=>c.table==='membership_tier_settings').length,1);
 assert.ok(!db.calls.some(c=>['event_tickets','event_ticket_claims','calendar_items'].includes(c.table)||(c.args&&c.table!=='member_service_minute_totals')));
 for(const change of [{slug:'other'},{features:{events:true}},{features:{calendar:true}}]){
   const rejectDb=database();
   await assert.rejects(api({...shop,...change}).handleAction(rejectDb,identity,action,body),{code:'FEATURE_DISABLED'});
   assert.equal(rejectDb.calls.length,0);
 }
 const rejectDb=database();
 context.hasCurrentTermsConsent=async()=>false;
 await assert.rejects(context.handleAction(rejectDb,identity,action,body),{code:'TERMS_RECONSENT_REQUIRED'});
 assert.ok(!rejectDb.calls.some(c=>c.table==='membership_tier_settings'));
});

test('AC449-read-05 only a current dual-feature merchant advertises an activity tab without an extra read',async()=>{
 const command='user.event.bootstrap',business='fixture-shop';
 const request={business,clientType:'event',features:{events:true,calendar:true}};
 for (const [scope,available] of [
   [{slug:business,features:{events:true,calendar:true}},true],
   [{slug:business,features:{events:true}},false],
   [{slug:business,features:{calendar:true}},false],
   [{slug:'other',features:{events:true,calendar:true}},false],
   [null,false],
 ]){
   const db=database();
   const response=await api(scope).handleAction(db,identity,command,request);
   assert.equal(response.memberActivitiesAvailable,available?true:undefined);
   // Merchant snapshots also read the existing friend-coupon sources. Compare
   // against the same shop's unmodified eventBootstrap, plus its join checks.
   const base=database();
   await api(scope).eventBootstrap(base,member);
   assert.deepEqual(db.calls.map(c=>c.table),['members','members',...base.calls.map(c=>c.table)]);
 }
});

test('AC449-REWARD: ordinary admin settings require a live admin, scope and release gate before the single settings RPC',async()=>{
 const {PlatformError}=require('../supabase/functions/_shared/platform-policy.mjs');
 const policy=require('../supabase/functions/_shared/membership-reward-settings.mjs');
 const features={membership:true,points:true};
 const h=api({features});Object.assign(h,policy,{PlatformError});
 const input={requestId:crypto.randomUUID(),expectedVersion:0,setting:{source:'referral',enabled:true,serviceMinutes:30}};
 const result={settings:[{source:'membership_join',enabled:false,version:0},{...input.setting,version:1}],alreadyApplied:false};
 const db=database(),calls=[];
 let response={data:result};
 db.rpc=async(name,args)=>{calls.push([name,args]);return response;};
 const read='admin.membership-rewards.get',save='admin.membership-rewards.save';
 await assert.rejects(h.handleAction(db,identity,read,{membershipRewardsEnabled:true}),{status:403});
 await assert.rejects(h.handleAction(db,identity,save,input),{status:403});
 assert.equal(calls.length,0);
 h.membershipRewardInput=policy.normalizeMembershipReward;
 await assert.rejects(h.handleAction(db,{lineUserId:'other'},save,input),{status:403});
 await assert.rejects(h.handleAction(db,identity,save,{...input,expectedVersion:'0'}),{status:400});
 assert.equal(calls.length,0);
 assert.deepEqual(await h.handleAction(db,identity,read,{}),result);
 const saved=await h.handleAction(db,identity,save,{...input,actor:'other',p_tenant_id:'other'});
 await h.emitRealtime({from:()=>assert.fail('SQL already publishes admin changes')},save);
 assert.deepEqual(saved,result);
 assert.deepEqual(JSON.parse(JSON.stringify(calls)),[{},input].map(p_input=>[
  'platform_admin_membership_reward_settings',{p_actor:identity.lineUserId,p_input}
 ]));
 response={error:{message:'PLATFORM_CONFLICT'}};
 await assert.rejects(h.handleAction(db,identity,save,input),{status:409,code:'PLATFORM_CONFLICT'});
 response={data:{settings:[]}};
 await assert.rejects(h.handleAction(db,identity,save,input),{status:503,code:'API_RESPONSE_UNCERTAIN'});
});

test('AC449-read-10 core fallback groups eligible activity dates and reads linked ticket dates only once per list', async()=>{
 const handler=api();
 const dates=['2028-02-29','2028-03-01','2028-03-03'];
 const common={item_type:'event',allowed_tier_keys:['general'],starts_on:'2028-02-27',ends_on:'2028-03-05'};
 const activity=calendarRow('ACT',{...common,usable_dates:dates});
 const linked=calendarRow('LINK',{...common,source_event_ticket_id:event.id});
 const legacy=calendarRow('LEGACY',{...common,link_url:'?source=event-ticket-calendar&eventTicketId=EVENT'});
 const ticket={...event,usable_dates:['2028-02-28']};
 const load=async(calendar_items,action='user.calendar.bootstrap',extra={})=>{
  const db=database({rows:{calendar_items,event_tickets:[ticket]}});
  const result=await handler.handleAction(db,identity,action,extra);
  return {periods:Array.from(result.items,i=>[i.calendarItemId,i.startsOn,i.endsOn]),
    reads:db.calls.filter(c=>c.table==='event_tickets')};
 };
 assert.equal(handler.usableDatesEnabled,true);
 handler.usableDatesEnabled=false;
 const old=await load([activity,linked],'user.calendar.bootstrap',{usableDatesEnabled:true});
 assert.equal(old.reads.length,0);
 assert.deepEqual(old.periods,[['ACT',common.starts_on,common.ends_on],['LINK',common.starts_on,common.ends_on]]);
 handler.usableDatesEnabled=true;
 const manual=await load([activity]);
 assert.deepEqual(manual.periods,[['ACT','2028-02-29','2028-03-01'],['ACT','2028-03-03','']]);
 assert.equal(manual.reads.length,0);
 const all=await load([activity,linked,legacy]);
 assert.deepEqual(all.periods,[...manual.periods,['LINK','2028-02-28',''],['LEGACY','2028-02-28','']]);
 assert.equal(all.reads.length,1);
 assert.equal(all.reads[0].columns,'id,event_ticket_id,allowed_tier_keys,visibility_policy,usable_dates,fixed_ticket_template_id');
 const unavailable=await load([{...linked,source_event_ticket_id:'missing'},
   {...legacy,source_event_ticket_id:'stale'}, {...legacy,link_url:'?source=event-ticket-calendar&eventTicketId=retired'}]);
 assert.deepEqual(unavailable.periods,[]);
 assert.equal(unavailable.reads.length,1);
 ticket.allowed_tier_keys=['platinum'];
 ticket.visibility_policy='eligible_only';
 assert.deepEqual((await load([linked,legacy])).periods,[]);
 ticket.visibility_policy='higher_preview';
 const restricted=await handler.handleAction(database({rows:{calendar_items:[linked],event_tickets:[ticket]}}),
    identity,'user.calendar.bootstrap',{});
 assert.equal(restricted.items.length,1);
 assert.equal(restricted.items[0].tierEligible,false);
 assert.equal(restricted.items[0].locked,true);
 const holiday=calendarRow('REST',{item_type:'holiday',starts_on:'2028-02-28',ends_on:'2028-02-28'});
 assert.deepEqual((await load([holiday,linked])).periods,[['REST','2028-02-28','2028-02-28']]);
 assert.deepEqual((await load([activity,linked,legacy],'user.calendar.date.details',{date:'2028-03-02'})).periods,[]);
 const error=database({rows:{calendar_items:[linked]},errorTable:'event_tickets'});
 await assert.rejects(handler.handleAction(error,identity,'user.calendar.bootstrap',{}),{code:'DATABASE_ERROR'});
});

test('AC451: event ticket policy round trips in member and admin views, and refuses ambiguous toggles',async()=>{
  const context=api();
  const ticket={...event,ticket_type:'coupon',allow_transfer:false};
  for (const admin of [false,true]) {
    assert.equal(context.eventTicketClient(ticket,1,admin).allowTransfer,false);
    assert.equal(context.eventTicketClient(event,1,admin).allowTransfer,true);
  }
  for (const allowTransfer of ['false',0,null]) {
    await assert.rejects(context.saveEventTicket(database(),identity.lineUserId,
      {eventTicket:{ticketType:'coupon',status:'draft',allowTransfer}}),{code:'INVALID_TRANSFER_POLICY'});
  }
  const {nativeOfferInput,nativeOfferOutput}=await import('../supabase/functions/_shared/native-offer-settings.mjs');
  const input=allowTransfer=>nativeOfferInput({action:'admin.event-tickets.save',requestId:'test',
    eventTicket:{ticketType:'coupon',allowTransfer}},{record:x=>!!x,uuid:/^test$/});
  assert.equal(input(false).offer.definition.allowTransfer,false);
  assert.throws(()=>input('false'),{code:'PLATFORM_INVALID_INPUT'});
  assert.equal(nativeOfferOutput('admin.event-tickets.list',{offers:[ticket],bookingServices:[]}).eventTickets[0].allowTransfer,false);
});

test('AC449-read-14 direct calendar retains published fixed tickets by UUID without publishing other allocations',async()=>{
 const context=api();
 const template='e0000000-1111-4000-8000-000000000001';
 const make=(id,extra={})=>({...event,id:template.slice(0,-1)+id,event_ticket_id:'C'+id,fixed_ticket_template_id:template,...extra});
 const tickets=[make(1),make(2,{status:'inactive'}),make(3,{deleted_at:'2026-10-20'}),make(4),make(5)];
 const published=tickets.slice(0,3).map(t=>calendarRow(t.event_ticket_id,{item_type:'event',
  allowed_tier_keys:['general'],source_event_ticket_id:t.id}));
 const linkOnly=calendarRow('LINK',{item_type:'event',allowed_tier_keys:['general'],
  link_url:'?source=event-ticket-calendar&eventTicketId=C4'});
 for(const action of ['user.calendar.bootstrap','user.calendar.date.details']){
  const db=database({rows:{calendar_items:[...published,linkOnly],event_tickets:tickets}});
  const {items}=await context.handleAction(db,identity,action,{date:'2026-11-27'});
  assert.deepEqual(Array.from(items,i=>i.calendarItemId),['C1']);
  assert.equal(db.calls.filter(c=>c.table==='event_tickets').length,1);
 }
});

test('AC450 member identity comes from checked LINE membership and only confirmed receipts report success',async()=>{
 const shop={features:{points:true,membership:true,booking:true},entitlements:{membershipTiers:['platinum'],membershipTierEnabled:true}};
 const context=api(shop),action='user.pointcard.platinum.exchange';
 const input={requestId:crypto.randomUUID(),cardId:'CARD',expectedVersion:1,expectedCount:0};
 const body={...input,actor:'other',memberId:'other',minutes:1,points:100,tenantId:'other'};
 const db=database(),original=db.rpc.bind(db),submitted=[];
 const receipt={requestId:input.requestId,cardId:'CARD',minutes:60,points:2,alreadyApplied:false};
 let result={data:receipt};
 db.rpc=(name,args)=>{
  if(name!=='platform_member_platinum_exchange')return original(name,args);
  submitted.push(args);
  return Promise.resolve(result);
 };
 assert.equal(context.clientTypeForAction(action),'points');
 const run=()=>context.handleAction(db,identity,action,body);
 assert.equal((await run()).points,2);
 assert.deepEqual(structuredClone(submitted),[{p_member_id:member.id,p_actor:identity.lineUserId,p_input:input}]);
 for(const bad of [null,{}, {...receipt,cardId:'X'},{...receipt,minutes:0},{...receipt,requestId:crypto.randomUUID()}]){
  result={data:bad};
  await assert.rejects(run(),{code:'API_RESPONSE_UNCERTAIN'});
 }
 for(const [code,status] of [['PLATINUM_WEEKLY_LIMIT',409],['PLATFORM_CONFLICT',409],['PLATINUM_CARD_UNAVAILABLE',409],['PLATINUM_MINUTES_SHORT',409],['PLATINUM_ONLY',403],['BUSINESS_FORBIDDEN',403]]){
  result={error:{message:code}};
  await assert.rejects(run(),{code,status});
 }
 const disabled=database({rows:{members:[{...member,status:'disabled'}]}});
 await assert.rejects(context.handleAction(disabled,identity,action,body),{code:'MEMBER_DISABLED'});
 assert.equal(disabled.calls.some(c=>c.table==='platform_member_platinum_exchange'),false);
});

test('AC450 optional wallet data cannot disrupt the existing point-card surface',async()=>{
 const shop={features:{points:true,membership:true,booking:true},entitlements:{membershipTiers:['platinum']}};
 const context=api(shop);
 const inputs=[];
 for(const tier of ['gold','platinum']){
  const db=database({rows:{membership_tier_settings:[{tier_key:tier,tier_label:'Example',required_service_minutes:0}]}});
  const base=db.rpc.bind(db);
  let data={enabled:true,version:1,minutes:30,points:1,weeklyLimit:2,count:0,remainingPoints:2,availableMinutes:40,missingMinutes:0,adjustmentMinutes:0,cards:[{cardId:'CARD',title:'Foot'}]};
  db.rpc=(name,args)=>{
   if(name!=='platform_member_platinum_exchange')return base(name,args);
   inputs.push(args);
   if(data===undefined)throw new Error('Connection lost');
   return data?Promise.resolve({data}):Promise.resolve({error:{message:'DATABASE_UNAVAILABLE'}});
  };
  const first=await context.pointBootstrap(db,member);
  assert.equal(first.platinumExchange?.enabled,tier==='platinum'?true:undefined);
  assert.equal(first.cards[0].cardId,'CARD');
  data=null;
  const next=await context.pointBootstrap(db,member);
  assert.equal(next.cards[0].cardId,'CARD');
  assert.equal(next.platinumExchange?.enabled,undefined);
  data=undefined;
  const disconnected=await context.pointBootstrap(db,member);
  assert.equal(disconnected.cards[0].cardId,'CARD');
  assert.equal(disconnected.platinumExchange,undefined);
 }
 assert.equal(inputs.length,3);
 assert.deepEqual(structuredClone(inputs[0]),{p_actor:member.line_user_id,p_member_id:member.id,p_input:{}});
});

test('AC450 admin scope strips caller identity and separates payment, configuration and reads',async()=>{
 const context=api(),db=database(),captured=[];
 const setting={enabled:true,minutes:60,points:2,weeklyLimit:4,cardIds:['CARD']};
 const payment={bookingId:crypto.randomUUID(),participantId:crypto.randomUUID(),revision:crypto.randomUUID(),minutes:60,paid:true};
 const input={requestId:crypto.randomUUID(),expectedVersion:1};
 const snapshot={...setting,version:2,alreadyApplied:false,cards:[{cardId:'CARD',title:'Test'}],pending:[],hasMore:false};
 db.rpc=async(name,args)=>{
  assert.equal(name,'platform_admin_platinum_exchange');
  captured.push(structuredClone(args));
  return {data:{...snapshot,version:args.p_input.setting?2:1,requestId:args.p_input.requestId??null}};
 };
 for(const [action,projected] of [['admin.platinum.get',{}],['admin.platinum.save',{...input,setting}],['admin.platinum.confirm',{...input,payment}]]){
  const result=await context.handleAction(db,identity,action,{...input,setting,payment,memberId:'other',actor:'other',business:'override'});
  assert.equal(result.enabled,true);
  assert.deepEqual(captured.at(-1),{p_actor:member.line_user_id,p_input:projected});
 }
 const confirm=body=>context.handleAction(db,identity,'admin.platinum.confirm',body);
 await assert.rejects(confirm({}),{code:'INVALID_PLATINUM_EXCHANGE'});
 db.rpc=async()=>({data:snapshot});
 await assert.rejects(confirm({...input,payment}),{code:'API_RESPONSE_UNCERTAIN'});
});

test('AC518: shop administrator cannot submit an actor, an extra grant or an invalid preference list',async()=>{
 const {PlatformError}=require('../supabase/functions/_shared/platform-policy.mjs');
 const policy=require('../supabase/functions/_shared/member-join-settings.mjs');
 const h=api({features:{membership:true,booking:true}});Object.assign(h,policy,{PlatformError});
 const id=crypto.randomUUID(),input={requestId:crypto.randomUUID(),expectedVersion:0,setting:{enabled:true,visibleTechnicianIds:[id]}};
 const result={enabled:true,version:1,alreadyApplied:false,technicians:[{technicianId:id,name:'10 號',visible:true,exclusive:true}]};
 const db=database(),calls=[];
 let response={data:result};
 db.rpc=async(name,args)=>{calls.push([name,args]);return response;};
 const read='admin.member-join-technicians.get',save='admin.member-join-technicians.save';
 await assert.rejects(h.handleAction(db,{lineUserId:'other'},read,{}),{status:403});
 for(const setting of [{enabled:'false'},{enabled:true,visibleTechnicianIds:[id,id]},{enabled:false,visibleTechnicianIds:[]},
     {enabled:true,visibleTechnicianIds:[],membership:true},{enabled:true,visibleTechnicianIds:['bad']}]){
  await assert.rejects(h.handleAction(db,identity,save,{...input,setting}),{status:400});
 }
 assert.equal(calls.length,0);
 assert.deepEqual(await h.handleAction(db,identity,read,{}),result);
 assert.deepEqual(await h.handleAction(db,identity,save,{...input,actor:'other',p_tenant_id:'other'}),result);
 await h.emitRealtime({from:()=>assert.fail('published by SQL')},save);
 assert.deepEqual(JSON.parse(JSON.stringify(calls)),[{},input].map(p_input=>[
   'platform_admin_member_join_technicians',{p_actor:identity.lineUserId,p_input}
 ]));
 response={error:{message:'PLATFORM_CONFLICT'}};
 await assert.rejects(h.handleAction(db,identity,save,input),{status:409,code:'PLATFORM_CONFLICT'});
 response={data:{...result,technicians:[]}};
 await assert.rejects(h.handleAction(db,identity,save,input),{status:503,code:'API_RESPONSE_UNCERTAIN'});
});

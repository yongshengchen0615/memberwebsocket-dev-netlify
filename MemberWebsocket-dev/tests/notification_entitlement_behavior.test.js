const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const root = path.resolve(__dirname, '..');
const offers = import(pathToFileURL(path.join(root, 'supabase/functions/_shared/latest-available-offers.ts')));
const benefits = import(pathToFileURL(path.join(root, 'supabase/functions/booking-line-notifications/benefits.ts')));

test('AC-002: booking notifications omit disabled entitlement categories and never issue disabled point tickets',async()=>{
 const {loadBookingConfirmationBenefits}=await benefits,{db,calls}=fixture();
 db.businessFeatures={booking:true};
 const result=await loadBookingConfirmationBenefits(db,{booking_id:'booking-1',recipient:'LINE-1'});
 assert.deepEqual([result.pointTickets,result.eventTickets,result.tierActivities],[[],[],[]]);
 assert.equal(calls.some(call=>call.rpc==='issue_eligible_point_tickets_for_member'),false);
});

function fixture(overrides = {}, fail = '') {
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Taipei' });
  const tables = {
    bookings: [{ id: 'booking-1', member_id: 'member-1' }],
    members: [{ id: 'member-1', line_user_id: 'LINE-1', status: 'active', membership_status: 'active', birthday: '1990-01-01' }],
    membership_tier_settings: [{ tier_key: 'silver', tier_label: '銀級會員' }],
    point_cards: [{ id: 'card-1', title: '集點卡', status: 'active', expiry_mode: 'unlimited' }],
    point_tickets: [{ member_id: 'member-1', status: 'available', point_card_id: 'card-1', ticket_title: '集點券' }],
    point_card_rewards: [], ticket_templates: [],
    event_tickets: [{ id: 'event-1', title: '活動券', status: 'active', allowed_tier_keys: ['silver'], quota: 1 }],
    event_ticket_claims: [{ member_id: 'member-1', event_ticket_id: 'event-1', ticket_title: '活動券', status: 'claimed', event_tickets: { status: 'active', allowed_tier_keys: ['silver'] } }],
    calendar_items: [{ id: 'calendar-1', title: '銀級活動', item_type: 'event', status: 'active', starts_on: today, allowed_tier_keys: ['silver'] }],
    ...overrides,
  };
  const calls = [];
  const db = {
    from(table) {
      let rows = tables[table] || [];
      let single = false;
      const query = {
        select(columns) { calls.push({ table, columns }); return query; },
        eq(key, value) { calls.push({ table, key, value }); rows = rows.filter((row) => row[key] === value); return query; },
        is(key, value) { rows = rows.filter((row) => (row[key] ?? null) === value); return query; },
        in(key, values) { rows = rows.filter((row) => values.includes(row[key])); return query; },
        lte(key, value) { rows = rows.filter((row) => row[key] <= value); return query; },
        order() { return query; }, limit(value) { rows = rows.slice(0, value); return query; },
        maybeSingle() { single = true; return query; },
        then(resolve, reject) { return Promise.resolve({ data: single ? rows[0] || null : rows, error: fail === table ? new Error('fixture') : null }).then(resolve, reject); },
      };
      return query;
    },
    async rpc(name, args) {
      calls.push({ rpc: name, args });
      if (name === 'current_tier_key') return { data: 'silver', error: null };
      if (name === 'event_ticket_claim_counts') return { data: [{ event_ticket_id: 'event-1', claimed_count: 1 }], error: fail === name ? new Error('fixture') : null };
      return { data: null, error: null };
    },
  };
  return { db, calls };
}

test('database claimed tickets stay usable even after inventory sells out', async () => {
  const { selectLatestEventOffers } = await offers;
  assert.deepEqual(selectLatestEventOffers([{ id: 'event', title: '已領券', quota: 1 }], [
    { event_ticket_id: 'event', member_id: 'member', status: 'claimed' },
  ], 'member'), [{
    eventId: 'event',
    title: '已領券',
    claimed: true,
    requiredServiceIds: [],
    requiredServiceMatchMode: 'any',
  }]);
});

test('used and cancelled claims cannot be advertised as claimable again', async () => {
  const { selectLatestEventOffers } = await offers;
  for (const status of ['used', 'cancelled']) {
    assert.deepEqual(selectLatestEventOffers([{ id: 'event', quota: 0 }], [
      { event_ticket_id: 'event', member_id: 'member', status },
    ], 'member'), []);
  }
});

test('cancelled claims still consume inventory consistently with the canonical SQL count', async () => {
  const { selectLatestEventOffers } = await offers;
  assert.deepEqual(selectLatestEventOffers([{ id: 'event', quota: 1 }], [
    { event_ticket_id: 'event', member_id: 'other', status: 'cancelled' },
  ], 'member'), []);
});

test('server-issued fixed tickets are only shown to their owner', async () => {
  const { selectLatestEventOffers } = await offers;
  const events = [{ id: 'event', title: '固定票券', quota: 0, fixed_ticket_template_id: 'fixed' }];
  const claims = [{ event_ticket_id: 'event', member_id: 'owner', status: 'claimed' }];
  assert.equal(selectLatestEventOffers(events, claims, 'owner').length, 1);
  assert.deepEqual(selectLatestEventOffers(events, claims, 'other'), []);
});

test('aggregate inventory counts prevent overselling without downloading other members claims', async () => {
  const { selectLatestEventOffers, buildLatestAvailableOffersSection } = await offers;
  assert.deepEqual(selectLatestEventOffers([{ id: 'event', quota: 1 }], [], 'member', [
    { event_ticket_id: 'event', claimed_count: 1 },
  ]), []);
  const { db, calls } = fixture();
  const section = await buildLatestAvailableOffersSection(db, 'member-1', 'silver', { strict: true });
  assert.match(section, /（已領取）/);
  assert.ok(calls.some((call) => call.table === 'event_ticket_claims' && call.key === 'member_id' && call.value === 'member-1'));
  assert.ok(calls.some((call) => call.rpc === 'event_ticket_claim_counts'));
});

test('deleted, ineligible, future and expired event offers are excluded', async () => {
  const { buildLatestAvailableOffersSection } = await offers;
  for (const patch of [{ deleted_at: '2026-01-01' }, { allowed_tier_keys: [] }, { allowed_tier_keys: ['gold'] }, { starts_on: '9999-01-01' }, { ends_on: '2000-01-01' }]) {
    const { db } = fixture({ event_tickets: [{ id: 'event-1', title: '不可用', status: 'active', quota: 0, allowed_tier_keys: ['silver'], ...patch }] });
    assert.equal(await buildLatestAvailableOffersSection(db, 'member-1', 'silver', { strict: true }), '');
  }
});

test('AC-TIER-004: tier-off merchant retains high-tier claimed ticket and activity in scheduled and booking LINE summaries', async () => {
  const { buildLatestAvailableOffersSection, loadLatestEventOffers } = await offers;
  const overrides = {
    event_tickets: [{ id: 'event-1', title: '白金限定已領券', status: 'active', quota: 0, allowed_tier_keys: ['platinum'] }],
    event_ticket_claims: [{ member_id: 'member-1', event_ticket_id: 'event-1', ticket_title: '白金限定已領券', status: 'claimed', event_tickets: { status: 'active', allowed_tier_keys: ['platinum'] } }],
    calendar_items: [{ id: 'calendar-1', title: '白金限定活動', item_type: 'event', status: 'active', allowed_tier_keys: ['platinum'] }],
  };
  const { db } = fixture(overrides);
  const ranked = await buildLatestAvailableOffersSection(db, 'member-1', 'silver', { strict: true });
  assert.doesNotMatch(ranked, /白金限定已領券/);
  db.businessEntitlements = { membershipTierEnabled: false };
  const scheduled = await buildLatestAvailableOffersSection(db, 'member-1', 'silver', { strict: true });
  assert.match(scheduled, /白金限定已領券/);
  const preview = await loadLatestEventOffers(db, 'member-1', 'silver', true, true);
  assert.equal(preview.length, 1, 'tier-off only exposes the real owned claim, never synthetic previews');
  const { loadBookingConfirmationBenefits } = await benefits;
  const confirmed = await loadBookingConfirmationBenefits(db, { booking_id: 'booking-1', recipient: 'LINE-1' });
  assert.equal(confirmed.eventTickets.length, 1);
  assert.equal(confirmed.tierActivities.length, 1);
  assert.match(confirmed.tierActivities[0], /白金限定活動/);
});

test('strict scheduled messages fail instead of announcing stale inventory after a count error', async () => {
  const { buildLatestAvailableOffersSection } = await offers;
  const { db } = fixture({}, 'event_ticket_claim_counts');
  await assert.rejects(buildLatestAvailableOffersSection(db, 'member-1', 'silver', { strict: true }));
});

test('booking benefits include all three current entitlement categories', async () => {
  const { loadBookingConfirmationBenefits } = await benefits;
  const { db } = fixture();
  const result = await loadBookingConfirmationBenefits(db, { booking_id: 'booking-1', recipient: 'LINE-1' });
  assert.equal(result.pointTickets.length, 1);
  assert.equal(result.eventTickets.length, 1);
  assert.equal(result.tierActivities.length, 1);
  assert.equal(result.tierLabel, '銀級會員');
});

test('disabled accounts and unjoined memberships receive no usable benefits or ticket issuance', async () => {
  const { loadBookingConfirmationBenefits } = await benefits;
  for (const patch of [{ status: 'disabled' }, { membership_status: 'pending' }]) {
    const { db, calls } = fixture({ members: [{ id: 'member-1', line_user_id: 'LINE-1', status: 'active', membership_status: 'active', ...patch }] });
    const result = await loadBookingConfirmationBenefits(db, { booking_id: 'booking-1', recipient: 'LINE-1' });
    assert.deepEqual([result.pointTickets, result.eventTickets, result.tierActivities], [[], [], []]);
    assert.equal(calls.some((call) => call.rpc === 'issue_eligible_point_tickets_for_member'), false);
  }
});

test('recipient mismatch and missing booking fail before reading entitlements', async () => {
  const { loadBookingConfirmationBenefits } = await benefits;
  const { db, calls } = fixture();
  await assert.rejects(loadBookingConfirmationBenefits(db, { booking_id: 'booking-1', recipient: 'OTHER' }), /RECIPIENT_MISMATCH/);
  await assert.rejects(loadBookingConfirmationBenefits(db, { booking_id: 'missing', recipient: 'LINE-1' }), /MEMBER_NOT_FOUND/);
  assert.equal(calls.some((call) => call.table === 'point_cards'), false);
});

test('booking notifications exclude expired cards, used claims and full linked activities', async () => {
  const { loadBookingConfirmationBenefits } = await benefits;
  const { db } = fixture({
    point_cards: [{ id: 'card-1', status: 'active', expiry_mode: 'date', expires_on: '2000-01-01' }],
    event_ticket_claims: [{ member_id: 'member-1', event_ticket_id: 'event-1', status: 'used' }],
    calendar_items: [{ id: 'calendar-1', title: '額滿活動', item_type: 'event', status: 'active', allowed_tier_keys: ['silver'], source_event_ticket_id: 'event-1' }],
  });
  const result = await loadBookingConfirmationBenefits(db, { booking_id: 'booking-1', recipient: 'LINE-1' });
  assert.deepEqual([result.pointTickets, result.eventTickets, result.tierActivities], [[], [], []]);
});

test('booking enrichment query failure stays observable for notification retry', async () => {
  const { loadBookingConfirmationBenefits } = await benefits;
  const { db } = fixture({}, 'calendar_items');
  await assert.rejects(loadBookingConfirmationBenefits(db, { booking_id: 'booking-1', recipient: 'LINE-1' }), /BENEFIT_QUERY_FAILED/);
});

test('booking catalog projects only member-facing activity and ticket descriptions', async () => {
  const { loadBookingBenefits } = await import(pathToFileURL(path.join(root, 'supabase/functions/_shared/booking-benefits.ts')));
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Taipei' });
  const active = { item_type:'event', status:'active', starts_on:today, ends_on:today };
  const admin_note = 'Private staff note';
  const { db, calls } = fixture({
    calendar_items: [
      { ...active, calendar_item_id:'CAL', title:'活動', allowed_tier_keys:[], description:' 公開活動說明 ', admin_note },
      { ...active, calendar_item_id:'CAL-HIGH', title:'高階活動', allowed_tier_keys:['platinum'], visibility_policy:'higher_preview', description:'本次不適用的活動說明' },
      { ...active, calendar_item_id:'CAL-LINKED', title:'票券鏡像', allowed_tier_keys:[], source_event_ticket_id:'event-1', description:'不要重複列出' },
    ],
    event_tickets: [{ id:'event-1', event_ticket_id:'EVT', title:'活動票券', status:'active', allowed_tier_keys:['silver'], description:' 公開票券說明 ', admin_note }],
    event_ticket_claims: [{ event_ticket_id:'event-1', member_id:'member-1', claim_id:'CLM', status:'claimed' }],
    point_cards: [{ id:'card-1', card_id:'CARD', title:'集點卡', status:'active', expiry_mode:'unlimited', description:'不是票券說明' }],
    point_card_rewards: [{ id:'reward-1', point_card_id:'card-1', threshold_stamps:5, ticket_template_id:'template-1' }],
    point_tickets: [
      { member_id:'member-1', status:'available', ticket_id:'POINT-TICKET', reward_id:'reward-1', point_card_id:'card-1', ticket_template_id:'template-1', threshold_stamps:5, ticket_description:' 已發放集點券說明 ', admin_note },
      { member_id:'another-member', status:'available', ticket_id:'A-OTHER', reward_id:'reward-1', point_card_id:'card-1', ticket_template_id:'template-1', threshold_stamps:5, ticket_description:'別的會員票券' },
    ],
    ticket_templates: [{ id:'template-1', title:'集點券', status:'active', description:'不改寫既有票券說明' }],
    point_balances: [{ member_id:'member-1', point_card_id:'card-1', stamps:10 }],
  });
  const result = await loadBookingBenefits(db, { id:'member-1' }, 'silver', today);
  const byKind = (kind) => result.items.find(item => item.kind === kind);
  assert.equal(byKind('event').description, '公開票券說明');
  assert.equal(byKind('points').description, '已發放集點券說明');
  assert.equal(byKind('points').selectionId, 'POINT-TICKET');
  assert.equal(byKind('calendar').description, '公開活動說明');
  assert.equal(byKind('calendar').selectable, false);
  assert.ok(result.items.some(item => item.id === 'CAL-HIGH'), 'preserve the existing title preview');
  assert.doesNotMatch(JSON.stringify(result), /Private staff note|本次不適用的活動說明|不要重複列出|別的會員票券|不改寫既有票券說明/);
  for (const [table, expectedColumn] of [['calendar_items','description'],['point_tickets','ticket_description']]) {
    const read = calls.find(call => call.table === table && call.columns);
    assert.ok(read.columns.split(',').includes(expectedColumn));
    assert.ok(!read.columns.includes('admin_note'));
  }
});

test('booking lists each valid administrator-issued claim without unlocking a same-template ordinary claim', async () => {
  const { loadBookingBenefits } = await import(pathToFileURL(path.join(root, 'supabase/functions/_shared/booking-benefits.ts')));
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Taipei' });
  const campaign = { id:'event-1', event_ticket_id:'EVT', title:'高階票券', status:'active', allowed_tier_keys:['platinum'], visibility_policy:'higher_preview' };
  const claim = { event_ticket_id:'event-1', member_id:'member-1', status:'claimed' };
  const {db} = fixture({
    event_tickets:[campaign],
    event_ticket_claims:[
      {...claim,claim_id:'ADMIN-1',administrator_issued:true},
      {...claim,claim_id:'ADMIN-2',administrator_issued:true},
      {...claim,claim_id:'ORDINARY'},
      {...claim,claim_id:'ADMIN-EXPIRED',administrator_issued:true,expires_at:'2000-01-01T00:00:00Z'},
      {...claim,claim_id:'ADMIN-OTHER',member_id:'different-member',administrator_issued:true},
    ],
  });
  const items=(await loadBookingBenefits(db,{id:'member-1'},'silver',today)).items.filter(item=>item.kind==='event');
  const byClaim=new Map(items.map(item=>[item.selectionId,item]));
  assert.deepEqual([...byClaim.keys()].sort(),['ADMIN-1','ADMIN-2','ORDINARY']);
  for (const id of ['ADMIN-1','ADMIN-2']) {
    assert.equal(byClaim.get(id).selectable,true);
    assert.equal(byClaim.get(id).sourceLabel,'管理員發放');
  }
  assert.equal(byClaim.get('ORDINARY').selectable,false);
  assert.equal(byClaim.get('ORDINARY').sourceLabel,undefined);
});

test('AC449 non-booking current offers use the Taipei day, preserve undated tickets and cannot be overridden by the caller', async()=>{
  const {stripTypeScriptTypes}=require('node:module');
  const source=require('node:fs').readFileSync(path.join(root,'supabase/functions/_shared/latest-available-offers.ts'),'utf8');
  const code=stripTypeScriptTypes(source).replace("import { usableDatesEnabled } from './offer-usable-dates.mjs';","const usableDatesEnabled=false;");
  const released=await offers;
  const legacy=await import('data:text/javascript;base64,'+Buffer.from(code).toString('base64'));
  const today=new Date().toLocaleDateString('en-CA',{timeZone:'Asia/Taipei'});
  const read=async(dates,mod=released)=>{
    const {db,calls}=fixture({event_tickets:[{id:'event-1',title:'活動券',status:'active',
      quota:0,allowed_tier_keys:['silver'],usable_dates:dates}]});
    const text=await mod.buildLatestAvailableOffersSection(db,'member-1','silver',{strict:true,today:'2099-01-01'});
    return {text,reads:calls.filter(c=>c.table==='event_tickets'&&c.columns)};
  };
  const baseline=await read(['2099-01-01'],legacy);
  assert.match(baseline.text,/活動券（已領取）/);
  assert.doesNotMatch(baseline.reads[0].columns,/usable_dates/);
  const later=await read(['2099-01-01']);
  assert.equal(later.text,'');
  assert.equal(later.reads.length,1);
  assert.match(later.reads[0].columns,/usable_dates/);
  assert.equal((await read(null)).text,baseline.text);
  assert.equal((await read([today])).text,baseline.text);
});

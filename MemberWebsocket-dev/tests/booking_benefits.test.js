const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('./helpers/edge-test-fs.cjs');
const path = require('node:path');
const vm = require('node:vm');
const { stripTypeScriptTypes } = require('node:module');
const { pathToFileURL } = require('node:url');
const root = path.resolve(__dirname, '..');
const modulePromise = import(pathToFileURL(path.join(root, 'supabase/functions/_shared/booking-benefits.ts')));
const { database, member, today } = require('./helpers/booking-benefits-db.cjs');

test('AC-002: booking benefits never query or expose disabled point, event and calendar modules',async()=>{
 const {loadBookingBenefits}=await modulePromise,db=database();
 db.businessFeatures={booking:true};
 const result=await loadBookingBenefits(db,member,'silver',today);
 assert.deepEqual(result.items,[]);
 assert.deepEqual(db.calls, [], 'old ticket, activity and balance fixtures are not read');
});

test('AC-002: events-only bookings retain existing event-ticket reservation locks',async()=>{
 const {loadBookingBenefits}=await modulePromise;
 const db=database({event_ticket_claims:[{claim_id:'EC-1',event_ticket_id:'event',member_id:member.id,status:'available'}],booking_benefit_selections:[{booking_id:'other',member_id:member.id,status:'pending',benefit_kind:'event',benefit_ref:'EC-1'}]});
 db.businessFeatures={booking:true,events:true};
 const result=await loadBookingBenefits(db,member,'silver',today);
 assert.equal(result.items.length,1);assert.equal(result.items[0].selectable,false);
 assert.match(result.items[0].disabledReason,/預約/);
});

test('AC-001: booking member activities show only independent calendar events, not ticket-backed copies', async () => {
  const { loadBookingBenefits } = await modulePromise;
  const base = { item_type: 'event', status: 'active', starts_on: today, ends_on: today, allowed_tier_keys: ['silver'] };
  const db = database({
    point_tickets: [],
    calendar_items: [
      { ...base, calendar_item_id: 'CAL-MANUAL', title: '營運日曆獨立活動' },
      { ...base, calendar_item_id: 'CAL-EXTERNAL', title: '外部資訊活動', link_url: 'https://example.org/activities' },
      { ...base, calendar_item_id: 'CAL-LINKED', title: '票券來源活動', source_event_ticket_id: 'event' },
      { ...base, calendar_item_id: 'CAL-LEGACY', title: '舊版票券連結', link_url: 'https://old.example/event/?source=event-ticket-calendar&eventTicketId=EVENT' },
      { ...base, calendar_item_id: 'CAL-LEGACY-ID', title: '沒有來源標記的舊票券連結', link_url: '/event/?eventTicketId=EVENT' },
    ],
  });
  const { items } = await loadBookingBenefits(db, member, 'silver', today);
  assert.deepEqual(items.filter(item => item.kind === 'calendar').map(item => item.id),
    ['CAL-MANUAL', 'CAL-EXTERNAL']);
  assert.equal(items.filter(item => item.kind === 'event').length, 1,
    'activity suppression must not remove the event ticket from its own section');
});

test('booking recommendations cover 0/1/N and return only display fields', async () => {
  const { loadBookingBenefits } = await modulePromise;
  for (const [overrides, count] of [[{}, 3], [{ point_tickets: [], calendar_items: [] }, 1], [{ point_tickets: [], calendar_items: [], event_tickets: [] }, 0]]) {
    const result = await loadBookingBenefits(database(overrides), member, 'silver', today);
    assert.equal(result.items.length, count);
    const serialized = JSON.stringify(result);
    assert.doesNotMatch(serialized, /member_id|line_user_id|allowed_tier|birthday|fixed_ticket_template|claim_id/);
    assert.ok(result.items.every(item => typeof item.conditionLabel === 'string' && item.conditionLabel.length > 0));
    assert.equal(result.eventTicketMaxPerDay, 2);
    assert.equal(result.pointTicketMaxPerRedemption, 2);
  }
});

test('expired/inactive/used/ineligible/future/full benefits are excluded', async () => {
  const { loadBookingBenefits } = await modulePromise;
  const patches = [
    { point_cards: [{ id: 'card', status: 'active', expiry_mode: 'date', expires_on: '2000-01-01' }], event_tickets: [], calendar_items: [] },
    { ticket_templates: [{ id: 'template', status: 'inactive' }], event_tickets: [], calendar_items: [] },
    { point_tickets: [{ member_id: member.id, status: 'used' }], event_tickets: [], calendar_items: [] },
    { point_tickets: [], event_tickets: [{ id: 'event', status: 'active', allowed_tier_keys: ['gold'] }], calendar_items: [] },
    { point_tickets: [], event_tickets: [{ id: 'event', status: 'active', allowed_tier_keys: ['silver'], starts_on: '9999-01-01' }], calendar_items: [] },
    { point_tickets: [], event_tickets: [{ id: 'event', status: 'active', allowed_tier_keys: ['silver'], ends_on: '2000-01-01' }], calendar_items: [] },
    { point_tickets: [], event_tickets: [{ id: 'event', status: 'active', allowed_tier_keys: ['silver'], quota: 1 }], event_ticket_claims: [{ member_id: 'other', event_ticket_id: 'event', status: 'claimed' }], calendar_items: [] },
    { point_tickets: [], event_ticket_claims: [{ member_id: member.id, event_ticket_id: 'event', status: 'used' }], calendar_items: [] },
    { point_tickets: [], event_tickets: [{ id: 'event', status: 'active', allowed_tier_keys: ['silver'], fixed_ticket_template_id: 'fixed' }], event_ticket_claims: [{ member_id: 'other', event_ticket_id: 'event', status: 'claimed' }], calendar_items: [] },
    { point_tickets: [], event_tickets: [], calendar_items: [{ calendar_item_id: 'CAL', item_type: 'event', status: 'active', starts_on: today, ends_on: today, allowed_tier_keys: ['gold'] }] },
  ];
  for (const patch of patches) assert.deepEqual((await loadBookingBenefits(database(patch), member, 'silver', today)).items, []);
});

test('point tickets expose current balance and disable unaffordable tickets', async () => {
  const { loadBookingBenefits } = await modulePromise;
  const affordable = await loadBookingBenefits(database(), member, 'silver', today);
  const point = affordable.items.find(item => item.kind === 'points');
  assert.ok(point);
  assert.equal(point.pointBalance, 10);
  assert.equal(point.pointCost, 5);
  assert.equal(point.selectable, true);
  assert.match(point.conditionLabel, /本卡可用 10 點/);

  const insufficient = await loadBookingBenefits(database({
    point_balances: [{ member_id: member.id, point_card_id: 'card', stamps: 4 }],
  }), member, 'silver', today);
  const blocked = insufficient.items.find(item => item.kind === 'points');
  assert.ok(blocked);
  assert.equal(blocked.selectable, false);
  assert.equal(blocked.statusLabel, '點數不足');
  assert.match(blocked.disabledReason, /目前可用 4 點/);
  assert.match(blocked.disabledReason, /需要 5 點/);
});

test('partial booking service selection keeps the concrete item label', async () => {
  const { loadBookingBenefits } = await modulePromise;
  const result = await loadBookingBenefits(database({
    point_card_rewards: [{
      id: 'reward',
      point_card_id: 'card',
      ticket_template_id: 'template',
      threshold_stamps: 5,
      required_service_ids: ['service-body-60'],
    }],
    booking_services: [
      { id: 'service-body-60', title: '身體60', is_active:true, service_type: '身體' },
      { id: 'service-body-120', title: '身體120', is_active:true, service_type: '身體' },
    ],
  }), member, 'silver', today);
  const point = result.items.find(item => item.kind === 'points');
  assert.ok(point);
  assert.deepEqual(point.requiredServiceIds, ['service-body-60']);
  assert.deepEqual(point.requiredServiceTitles, ['身體60']);
  assert.equal(point.requiredServiceRequirementLabel, '需預約「身體60」項目');
  assert.match(point.conditionLabel, /^預約：身體60 · 本卡可用/);
});

test('selecting every item in a service type displays the service type label', async () => {
  const { loadBookingBenefits } = await modulePromise;
  const result = await loadBookingBenefits(database({
    point_card_rewards: [{
      id: 'reward',
      point_card_id: 'card',
      ticket_template_id: 'template',
      threshold_stamps: 5,
      required_service_ids: ['service-body-60', 'service-body-120'],
    }],
    booking_services: [
      { id: 'service-body-60', title: '身體60', is_active:true, service_type: '身體' },
      { id: 'service-body-120', title: '身體120', is_active:true, service_type: '身體' },
      { id: 'service-foot-60', title: '腳底60', is_active:true, service_type: '腳底' },
      { id: 'service-foot-120', title: '腳底120', is_active:true, service_type: '腳底' },
    ],
  }), member, 'silver', today);
  const point = result.items.find(item => item.kind === 'points');
  assert.ok(point);
  assert.deepEqual(point.requiredServiceIds, ['service-body-60', 'service-body-120']);
  assert.deepEqual(point.requiredServiceTitles, ['身體60', '身體120']);
  assert.equal(point.requiredServiceRequirementLabel, '需預約「身體」項目類型');
  assert.match(point.conditionLabel, /^預約：身體 · 本卡可用/);
  assert.doesNotMatch(point.conditionLabel, /身體60、身體120/);
});

test('all-mode requires every selected service and labels a full service type accordingly', async () => {
  const { loadBookingBenefits } = await modulePromise;
  const result = await loadBookingBenefits(database({
    point_card_rewards: [{
      id: 'reward',
      point_card_id: 'card',
      ticket_template_id: 'template',
      threshold_stamps: 5,
      required_service_ids: ['service-body-60', 'service-body-120'],
      required_service_match_mode: 'all',
    }],
    booking_services: [
      { id: 'service-body-60', title: '身體60', is_active:true, service_type: '身體' },
      { id: 'service-body-120', title: '身體120', is_active:true, service_type: '身體' },
    ],
  }), member, 'silver', today);
  const point = result.items.find(item => item.kind === 'points');
  assert.ok(point);
  assert.equal(point.requiredServiceMatchMode, 'all');
  assert.equal(point.requiredServiceRequirementLabel, '需預約「身體」項目類型的所有項目');
  assert.match(point.conditionLabel, /需預約「身體」項目類型的所有項目/);
});

test('booking shows only already-issued event tickets as selectable; unissued tickets cannot be claimed', async () => {
  const { loadBookingBenefits } = await modulePromise;
  const unissued = await loadBookingBenefits(database({ event_ticket_claims: [] }), member, 'silver', today);
  assert.equal(unissued.items.some(item => item.kind === 'event'), false);
  const result = await loadBookingBenefits(database(), member, 'silver', today);
  const event = result.items.find(item => item.kind === 'event');
  assert.ok(event);
  assert.equal(event.selectable, true);
  assert.equal(event.claimRequired, false);
  assert.equal(event.selectionId, 'EC-AUTO');
  assert.match(event.subtitle, /已發放，尚未使用/);
  assert.match(event.conditionLabel, /每日最多使用 2 張/);
});

test('birthday activities and claimed inventory preserve existing eligibility rules', async () => {
  const { loadBookingBenefits } = await modulePromise;
  const birthdayActivity = { calendar_item_id: 'CAL', item_type: 'event', status: 'targeted', audience_type: 'birthday_month', audience_month: 1, starts_on: today, ends_on: today };
  const result = await loadBookingBenefits(database({ calendar_items: [birthdayActivity], event_tickets: [{ id: 'event', event_ticket_id: 'EVENT', status: 'active', allowed_tier_keys: ['silver'], quota: 1 }], event_ticket_claims: [{ claim_id: 'EC-001', member_id: member.id, event_ticket_id: 'event', status: 'claimed' }] }), member, 'silver', today);
  assert.equal(result.items.find(item => item.kind === 'event').statusLabel, '可使用');
  assert.equal(result.items.find(item => item.kind === 'event').selectionId, 'EC-001');
  assert.equal(result.items.find(item => item.kind === 'event').selectable, true);
  const activity = result.items.find(item => item.kind === 'calendar');
  assert.ok(activity);
  assert.equal(activity.selectable, false);
  assert.equal(activity.selectionId, '');
  assert.equal((await loadBookingBenefits(database({ calendar_items: [birthdayActivity], event_tickets: [], point_tickets: [] }), { ...member, birthday: '1990-02-01' }, 'silver', today)).items.length, 0);
});

test('reads are member-scoped, batched and strict on backend failure', async () => {
  const { loadBookingBenefits } = await modulePromise;
  const db = database();
  await loadBookingBenefits(db, member, 'silver', today);
  for (const table of ['point_tickets', 'point_balances', 'event_ticket_claims']) assert.ok(db.calls.some(call => call.table === table && call.key === 'member_id' && call.value === member.id));
  assert.equal(db.calls.filter(call => call.read).length, 16, 'one tier-scoped privilege read and one shared tier palette read, batched with existing reads');
  assert.ok(db.calls.some(call => call.table === 'membership_tier_settings' && call.select === 'tier_key,style_key'));
  assert.ok(db.calls.some(call => call.table === 'membership_tier_settings' && call.key === 'tier_key' && call.value === 'silver'));
  assert.ok(db.calls.some(call => call.table === 'membership_tier_settings' && call.select === 'point_tickets_per_use,event_tickets_per_day'));
  assert.ok(db.calls.some(call => call.table === 'event_ticket_transfers' && call.key === 'receiver_member_id' && call.value === member.id));
  for (const fail of ['point_tickets', 'point_balances', 'booking_benefit_selections', 'booking_receipts', 'event_ticket_claim_counts', 'event_ticket_used_counts', 'calendar_items', 'event_ticket_settings', 'point_card_settings', 'event_ticket_transfers', 'membership_tier_settings']) await assert.rejects(loadBookingBenefits(database({}, fail), member, 'silver', today));
});

test('API authorization resolves membership/tier from identity and rejects disabled/unjoined/stale-consent members', async () => {
  const { loadBookingBenefits } = await modulePromise;
  const source = fs.readFileSync(path.join(root, 'supabase/functions/api/index.ts'), 'utf8').replace(/^import .*\n/gm, '').replace(/^export default .*;\s*$/gm, '');
  for (const [patch, consent, code] of [[{}, true, ''], [{ status: 'disabled' }, true, 'MEMBER_DISABLED'], [{ membership_status: 'pending' }, true, 'MEMBERSHIP_REQUIRED'], [{}, false, 'TERMS_RECONSENT_REQUIRED']]) {
    const context = vm.createContext({ ...require('../supabase/functions/_shared/member-birthday.ts'), Deno: { env: { get: () => '' } }, Date, Intl, Set, Map, console, loadBookingBenefits, hasCurrentTermsConsent: async () => consent });
    vm.runInContext(stripTypeScriptTypes(source), context);
    const pending = context.handleAction(database({ members: [{ ...member, ...patch }] }), { lineUserId: member.line_user_id }, 'user.booking.benefits', { memberId: 'other', tierKey: 'platinum' });
    if (code) await assert.rejects(pending, error => error.code === code);
    else assert.equal((await pending).items.length, 3);
  }
});

 test('higher tier previews stay locked in both ticket and calendar recommendations',async()=>{
 const {loadBookingBenefits}=await modulePromise;
 const result=await loadBookingBenefits(database({event_ticket_settings:[{id:1,visibility_policy:'higher_preview'}],event_tickets:[{id:'event',title:'Gold',status:'active',allowed_tier_keys:['gold']}],calendar_items:[{calendar_item_id:'CAL',title:'Gold activity',status:'active',item_type:'event',starts_on:today,ends_on:today,allowed_tier_keys:['gold']}]}),member,'silver',today);
 for(const item of result.items.filter(x=>x.kind!=='points')){assert.equal(item.statusLabel,'需升級');assert.notEqual(item.selectable,true);assert.match(item.subtitle,/金級/);}
 const downgraded=await loadBookingBenefits(database({event_ticket_settings:[{id:1,visibility_policy:'eligible_only'}],event_tickets:[{id:'event',status:'active',allowed_tier_keys:['gold']}],calendar_items:[]}),member,'silver',today);assert.equal(downgraded.items.filter(x=>x.kind==='event').length,0);
 });

test('booking ticket metadata carries the global claimed count without exposing other owners', async () => {
  const { loadBookingBenefits } = await modulePromise;
  const result = await loadBookingBenefits(database({ event_ticket_claims: [
    { event_ticket_id: 'event', member_id: 'other', status: 'used' },
    { claim_id: 'EC-AUTO', event_ticket_id: 'event', member_id: member.id, status: 'claimed' },
  ] }), member, 'silver', today);
  const event = result.items.find(item => item.kind === 'event');
  assert.equal(event.quota, 2);
  assert.equal(event.claimedCount, 2);
  assert.equal(event.usedCount, 1);
  assert.equal(event.selectionId, 'EC-AUTO');
  assert.equal(JSON.stringify(event).includes('other'), false);
});

test('AC-001: one reward appears once regardless of funded physical ticket count', async () => {
  const { loadBookingBenefits } = await modulePromise;
  const tickets = ['PT-001', 'PT-002', 'PT-003', 'PT-004'].map(ticket_id => ({
    ticket_id, member_id: member.id, status: 'available', reward_id: 'reward',
    point_card_id: 'card', ticket_template_id: 'template', threshold_stamps: 5,
  }));
  const data = { point_tickets: tickets,
    point_balances: [{ member_id: member.id, point_card_id: 'card', stamps: 20 }],
    point_card_settings: [{ id: 1, max_tickets_per_redemption: 0 }],
    event_tickets: [], calendar_items: [] };
  const first = await loadBookingBenefits(database(data), member, 'silver', today);
  assert.equal(first.items.length, 1, 'a reward is never shown as four checkboxes');
  assert.equal(first.items[0].selectionId, 'PT-001');
  assert.equal(first.items[0].selectable, true);

  const held = [{ booking_id: 'booking-A', member_id: member.id, benefit_kind: 'points',
    benefit_ref: 'PT-001', status: 'pending' }];
  const another = await loadBookingBenefits(database({ ...data,
    booking_benefit_selections: held }), member, 'silver', today);
  assert.equal(another.items.length, 1);
  assert.equal(another.items[0].selectionId, 'PT-002',
    'booking B silently gets an unreserved redemption slot for the same reward');
  assert.equal(another.items[0].pointBalance, 15);
  assert.equal(another.items[0].selectable, true);

  const editing = await loadBookingBenefits(database({ ...data,
    booking_benefit_selections: held }), member, 'silver', today, 'booking-A');
  assert.equal(editing.items[0].selectionId, 'PT-001',
    'editing an existing booking must preserve its own held ticket');
  assert.equal(editing.items[0].reservedForCurrentBooking, true);
  assert.equal(editing.items[0].selectable, true);

  const threeHolds = ['PT-001', 'PT-002', 'PT-003'].map((benefit_ref, i) => ({
    booking_id: 'booking-' + i, member_id: member.id,
    benefit_kind: 'points', benefit_ref, status: 'pending',
  }));
  const fourth = await loadBookingBenefits(database({ ...data,
    booking_benefit_selections: threeHolds }), member, 'silver', today);
  assert.equal(fourth.items.length, 1);
  assert.equal(fourth.items[0].selectionId, 'PT-004');
  assert.equal(fourth.items[0].pointBalance, 5);
  assert.equal(fourth.items[0].selectable, true);

  const fifth = await loadBookingBenefits(database({ ...data,
    booking_benefit_selections: [...threeHolds, {
      booking_id: 'booking-3', member_id: member.id, benefit_kind: 'points',
      benefit_ref: 'PT-004', status: 'pending',
    }] }), member, 'silver', today);
  assert.equal(fifth.items.length, 1);
  assert.equal(fifth.items[0].selectable, false);
  assert.equal(fifth.items[0].statusLabel, '點數不足');

  const cancelled = await loadBookingBenefits(database({ ...data,
    booking_benefit_selections: threeHolds.slice(0, 2) }), member, 'silver', today);
  assert.equal(cancelled.items[0].selectionId, 'PT-003');
  assert.equal(cancelled.items[0].pointBalance, 10,
    'cancelling another booking releases its point hold');
});

test('AC-006: distinct rewards stay independently available instead of being collapsed together', async () => {
  const { loadBookingBenefits } = await modulePromise;
  const r = await loadBookingBenefits(database({
    point_card_rewards: [
      { id: 'reward', point_card_id: 'card', ticket_template_id: 'template', threshold_stamps: 5 },
      { id: 'reward-b', point_card_id: 'card', ticket_template_id: 'template-b', threshold_stamps: 10 },
    ],
    ticket_templates: [
      { id: 'template', title: '優惠 A', status: 'active' },
      { id: 'template-b', title: '優惠 B', status: 'active' },
    ],
    point_tickets: [
      { ticket_id: 'PT-A', member_id: member.id, status: 'available', reward_id: 'reward',
        point_card_id: 'card', ticket_template_id: 'template', threshold_stamps: 5 },
      { ticket_id: 'PT-B', member_id: member.id, status: 'available', reward_id: 'reward-b',
        point_card_id: 'card', ticket_template_id: 'template-b', threshold_stamps: 10 },
    ],
    point_balances: [{ member_id: member.id, point_card_id: 'card', stamps: 20 }],
    event_tickets: [], calendar_items: [],
  }), member, 'silver', today);
  assert.equal(r.items.length, 2);
  assert.deepEqual(r.items.map(item => item.selectionId), ['PT-A', 'PT-B']);
});

test('AC-SERVICE-GROUP-UI-001: both point and event offers query the actual booking groups and expose named OR-of-AND conditions', async () => {
  const { loadBookingBenefits } = await modulePromise;
  const groups = [['service-a', 'service-b'], ['service-a', 'service-c']];
  const source = database({
    booking_services: [
      { id: 'service-a', title: 'A 項目', is_active:true, service_type: '組合' },
      { id: 'service-b', title: 'B 項目', is_active:true, service_type: '組合' },
      { id: 'service-c', title: 'C 項目', is_active:true, service_type: '組合' },
    ],
    point_card_rewards: [{ id: 'reward', point_card_id: 'card', ticket_template_id: 'template', threshold_stamps: 5,
      required_service_ids: [], required_service_match_mode: 'any', required_service_groups: groups }],
    event_tickets: [{ id: 'event', event_ticket_id: 'EVENT', title: '組合活動票券', status: 'active',
      allowed_tier_keys: ['silver'], quota: 2, required_service_ids: [], required_service_match_mode: 'any', required_service_groups: groups }],
  });
  const { items } = await loadBookingBenefits(source, member, 'silver', today);
  for (const table of ['point_card_rewards', 'event_tickets']) {
    assert.ok(source.calls.some(call => call.table === table && typeof call.select === 'string'
      && call.select.split(',').includes('required_service_groups')),
      table + ' must SELECT group data from PostgREST, not just map an undefined property');
  }
  for (const kind of ['points', 'event']) {
    const item = items.find(value => value.kind === kind);
    assert.ok(item, kind + ' offer exists');
    assert.deepEqual(item.requiredServiceGroups, groups);
    assert.equal(item.requiredServiceRequirementLabel, 'A 項目＋B 項目 或 A 項目＋C 項目，符合其中一組即可');
    assert.match(item.conditionLabel, /預約項目限制：A 項目＋B 項目 或 A 項目＋C 項目，符合其中一組即可/);
  }
});

test('AC-GIFT-CATALOG: a gifted gold-only event is selectable by silver members in booking and snapshot catalogs',async()=>{
  const {loadBookingBenefits}=await modulePromise;
  const gold={id:'event',event_ticket_id:'EVENT',title:'金級票券',status:'active',allowed_tier_keys:['gold'],quota:2,requires_location:false};
  const claim={claim_id:'GOLD-GIFT',event_ticket_id:'event',member_id:member.id,status:'claimed'};
  const base={point_cards:[],point_tickets:[],point_card_rewards:[],calendar_items:[],event_tickets:[gold],event_ticket_claims:[claim]};
  const none=await loadBookingBenefits(database(base),member,'silver',today);
  assert.equal(none.items.filter(item=>item.kind==='event').length,0,'non-gifted gold claim remains tier-restricted');
  const db=database({...base,event_ticket_transfers:[{claim_id:'GOLD-GIFT',receiver_member_id:member.id}]});
  const result=await loadBookingBenefits(db,member,'silver',today);
  const gift=result.items.find(item=>item.kind==='event');
  assert.ok(gift,'eligible-only visibility must include received gifts');
  assert.equal(gift.receivedAsGift,true);
  assert.equal(gift.selectable,true);
  assert.equal(gift.locked,false);
  assert.equal(gift.claimRequired,false);
  assert.equal(gift.selectionId,'GOLD-GIFT');
  assert.match(gift.conditionLabel,/使用不限會員階級/);
  assert.ok(db.calls.some(call=>call.table==='event_ticket_transfers'&&call.key==='receiver_member_id'&&call.value===member.id));
});

test('AC-GIFT-CATALOG-NEGATIVE: a transfer to another member does not waive this member\'s tier',async()=>{
  const {loadBookingBenefits}=await modulePromise;
  const result=await loadBookingBenefits(database({
    point_cards:[],point_tickets:[],point_card_rewards:[],calendar_items:[],
    event_tickets:[{id:'event',event_ticket_id:'EVENT',title:'金級票券',status:'active',allowed_tier_keys:['gold'],quota:2}],
    event_ticket_claims:[{claim_id:'FOREIGN-GIFT',event_ticket_id:'event',member_id:member.id,status:'claimed'}],
    event_ticket_transfers:[{claim_id:'FOREIGN-GIFT',receiver_member_id:'another-member'}]
  }),member,'silver',today);
  assert.equal(result.items.filter(item=>item.kind==='event').length,0);
});

test('AC-BOOK-ISSUE-001: usage cap blocks reservation but does not revoke an issued event ticket', async () => {
  const { loadBookingBenefits } = await modulePromise;
  const result = await loadBookingBenefits(database({
    event_tickets: [{ id: 'event', event_ticket_id: 'EVENT', title: '限使用一次', status: 'active', allowed_tier_keys: ['silver'], quota: 1 }],
    event_ticket_claims: [
      { claim_id: 'EC-AUTO', event_ticket_id: 'event', member_id: member.id, status: 'claimed' },
      { claim_id: 'EC-USED', event_ticket_id: 'event', member_id: 'other', status: 'used' },
    ],
  }),member,'silver',today);
  const event = result.items.find(item => item.kind === 'event');
  assert.ok(event,'issued ticket stays visible');
  assert.equal(event.claimRequired,false);
  assert.equal(event.selectionId,'EC-AUTO');
  assert.equal(event.usedCount,1);
  assert.equal(event.selectable,false);
  assert.match(event.disabledReason,/使用名額已額滿/);
});


test('AC-TIER-BOOKING: activity and event cards inherit the lowest permitted tier, not the viewer tier', async () => {
  const { loadBookingBenefits } = await modulePromise;
  const db = database({
    membership_tier_settings: [
      { tier_key: 'general', style_key: 'forest' },
      { tier_key: 'silver', style_key: 'ocean' },
      { tier_key: 'gold', style_key: 'gold' },
      { tier_key: 'platinum', style_key: 'platinum' },
    ],
    event_tickets: [{ id: 'event', event_ticket_id: 'EVENT', title: '跨級票券', status: 'active', allowed_tier_keys: ['gold', 'silver', 'platinum'], quota: 2 }],
    calendar_items: [{ calendar_item_id: 'CAL', title: '跨級活動', item_type: 'event', status: 'active', starts_on: today, ends_on: today, allowed_tier_keys: ['silver', 'gold'] }],
  });
  const result = await loadBookingBenefits(db, member, 'platinum', today);
  assert.equal(result.items.find(item => item.kind === 'event').tierStyleKey, 'ocean');
  assert.equal(result.items.find(item => item.kind === 'calendar').tierStyleKey, 'ocean');
  assert.equal(result.items.find(item => item.kind === 'calendar').selectable, false);
  const invalid = await loadBookingBenefits(database({
    membership_tier_settings: [{ tier_key: 'silver', style_key: 'javascript:invalid' }],
  }), member, 'silver', today);
  assert.equal(invalid.items.find(item => item.kind === 'event').tierStyleKey, '');
});

test('booking catalog applies independent tier caps and uses the chosen day, excluding the edited booking', async () => {
 const {loadBookingBenefits}=await modulePromise;
 const date='2026-12-23', bookingId='existing-booking';
 const overrides={membership_tier_settings:[{tier_key:'silver',point_tickets_per_use:1,event_tickets_per_day:3}],
  event_ticket_settings:[{id:1,max_tickets_per_day:4}],point_card_settings:[{id:1,max_tickets_per_redemption:2}],eventDailyUsage:2};
 const db=database(overrides);
 const result=await loadBookingBenefits(db,member,'silver',today,bookingId,date);
 assert.equal(result.pointTicketMaxPerRedemption,1);
 assert.equal(result.eventTicketMaxPerDay,3);
 assert.equal(result.eventTicketRemaining,1);
 assert.equal(Object.hasOwn(result,'tierTicketLimit'),false);
 assert.deepEqual(db.calls.find(x=>x.rpc==='booking_event_ticket_daily_usage').args,{
  p_member_id:member.id,p_booking_date:date,p_exclude_booking_id:bookingId,
 });
 const off=database(overrides);off.businessEntitlements={membershipTierEnabled:false};
 const merchant=await loadBookingBenefits(off,member,'silver',today,'',date);
 assert.equal(merchant.pointTicketMaxPerRedemption,2);
 assert.equal(merchant.eventTicketRemaining,2);
 await assert.rejects(loadBookingBenefits(database(overrides,'booking_event_ticket_daily_usage'),member,'silver',today,'',date));
});

test('AC447-001: dated point allowance uses the same cap and tenant/member as the booking, independently of event tickets', async () => {
  const {loadBookingBenefits}=await modulePromise;
  const date='2026-12-26';
  const limits={membership_tier_settings:[{tier_key:'silver',point_tickets_per_use:2,event_tickets_per_day:1}],
    point_card_settings:[{id:1,max_tickets_per_redemption:4}],event_ticket_settings:[{id:1,max_tickets_per_day:3}],
    pointDailyUsage:1,eventDailyUsage:1};
  const db=database(limits);
  const catalog=await loadBookingBenefits(db,member,'silver',today,'current',date);
  assert.equal(catalog.pointTicketMaxPerRedemption,2);
  assert.equal(catalog.pointTicketRemaining,1);
  assert.equal(catalog.eventTicketRemaining,0);
  const rpc='booking_point_ticket_daily_usage';
  assert.deepEqual(db.calls.filter(x=>x.rpc===rpc).map(x=>x.args),[
    {p_member_id:member.id,p_booking_date:date,p_exclude_booking_id:'current'}]);
  for (const tierCap of [null,0,5]) {
    const shop=database({...limits,membership_tier_settings:[{tier_key:'silver',point_tickets_per_use:tierCap}]});
    const result=await loadBookingBenefits(shop,member,'silver',today,'',date);
    assert.equal(result.pointTicketRemaining,3);
  }
  const unlimited=database({...limits,membership_tier_settings:[],point_card_settings:[{id:1,max_tickets_per_redemption:0}]});
  assert.equal((await loadBookingBenefits(unlimited,member,'silver',today,'',date)).pointTicketRemaining,null);
  assert.equal(unlimited.calls.some(c=>c.rpc===rpc),false);
  const over=database({...limits,pointDailyUsage:5});
  assert.equal((await loadBookingBenefits(over,member,'silver',today,'',date)).pointTicketRemaining,0);
  await assert.rejects(loadBookingBenefits(database(limits,rpc),member,'silver',today,'',date),/fixture failure/);
  for(const invalid of [-1,'1',1.1,null]) {
    await assert.rejects(loadBookingBenefits(database({...limits,pointDailyUsage:invalid}),member,'silver',today,'',date),
      /BOOKING_POINT_DAILY_USAGE_INVALID/);
  }
});

test('AC448-CATALOG-01: alternatives compact only complete categories within each combination', async () => {
  const { loadBookingBenefits } = await modulePromise;
  const groups = [['press60','press90','foot40'], ['press60','foot60']];
  const rule = {required_service_groups:groups,required_service_match_mode:'groups'};
  const db = database({
    booking_services: [
      {id:'press60',title:'指壓 60 分',is_active:true, service_type:'指壓'},
      {id:'press90',title:'指壓 90 分',is_active:true, service_type:'指壓'},
      {id:'retired',title:'指壓 120 分',service_type:'指壓',deleted_at:today},
      {id:'foot40',title:'腳底 40 分',is_active:true, service_type:'腳底'},
      {id:'foot60',title:'腳底 60 分',is_active:true, service_type:'腳底'},
    ],
    point_card_rewards: [{id:'reward',point_card_id:'card',ticket_template_id:'template',threshold_stamps:5,...rule}],
    event_tickets: [{id:'event',event_ticket_id:'EVENT',title:'組合活動券',status:'active',allowed_tier_keys:['silver'],...rule}],
    calendar_items: [{calendar_item_id:'CAL',title:'合格活動',item_type:'event',status:'active',starts_on:today,ends_on:today,allowed_tier_keys:['silver'],...rule}],
  });
  const {items} = await loadBookingBenefits(db,member,'silver',today);
  assert.deepEqual(items.map(item=>item.kind),['points','event','calendar']);
  for (const item of items) {
    assert.equal(item.requiredServiceRequirementLabel, '指壓（所有項目）＋腳底 40 分 或 指壓 60 分＋腳底 60 分，符合其中一組即可');
    assert.deepEqual(item.requiredServiceGroups,groups);
    assert.ok(item.conditionLabel.includes(item.requiredServiceRequirementLabel));
    assert.equal(item.selectable,item.kind!=='calendar');
  }
  assert.equal(db.calls.filter(c=>c.table==='booking_services' && c.read).length,1);
});

test('AC448-CATALOG-02: a truncated catalogue is not a whole type and orphaned IDs never become labels', async () => {
  const {loadBookingBenefits} = await modulePromise;
  const services = [
    {id:'private-A',title:'腳底 40 分',is_active:true, service_type:'腳底'},
    {id:'private-B',title:'腳底 60 分',is_active:true, service_type:'腳底'},
    {id:'private-C',title:'腳底 90 分',is_active:true, service_type:'腳底'},
  ];
  const db = database({
    booking_services:services, servicePageSize:2,
    point_card_rewards:[{id:'reward',point_card_id:'card',ticket_template_id:'template',threshold_stamps:5,required_service_ids:['private-A','private-B','private-removed']}],
    event_tickets:[{id:'event',event_ticket_id:'EVENT',title:'限定券',status:'active',allowed_tier_keys:['silver'],required_service_groups:[['private-A','private-B'],['private-C','private-removed']]}],
  });
  const {items} = await loadBookingBenefits(db,member,'silver',today);
  assert.match(items[0].requiredServiceRequirementLabel,/腳底 40 分、腳底 60 分、項目名稱待確認/);
  assert.equal(items[1].requiredServiceRequirementLabel,'腳底 40 分＋腳底 60 分 或 腳底 90 分＋項目名稱待確認，符合其中一組即可');
  for (const item of items) assert.doesNotMatch(item.conditionLabel,/private-|所有項目|項目類型/);
  assert.equal(db.calls.filter(c=>c.table==='booking_services' && c.read).length,2,'one supplementary name lookup, not one per offer or item');
});

test('AC448-CATALOG-03: blank titles, inactive siblings and higher-tier previews do not invent a full category', async () => {
  const {loadBookingBenefits} = await modulePromise;
  const db = database({
    booking_services:[
      {id:'private-A',title:'腳底 40 分',is_active:true, service_type:'腳底'},
      {id:'private-B',title:'  ',service_type:'腳底',is_active:false},
    ],
    point_card_rewards:[{id:'reward',point_card_id:'card',ticket_template_id:'template',threshold_stamps:5,required_service_ids:['private-A']}],
    event_tickets:[{id:'event',event_ticket_id:'EVENT',title:'限定券',status:'active',allowed_tier_keys:['silver'],required_service_groups:[['private-B']]}],
    calendar_items:[{calendar_item_id:'CAL',title:'金級活動',status:'active',item_type:'event',starts_on:today,ends_on:today,allowed_tier_keys:['gold'],visibility_policy:'higher_preview',required_service_groups:[['private-A']]}],
  });
  const {items} = await loadBookingBenefits(db,member,'silver',today);
  assert.equal(items[0].requiredServiceRequirementLabel,'需預約「腳底 40 分」項目');
  assert.match(items[1].requiredServiceRequirementLabel,/項目名稱待確認/);
  assert.doesNotMatch(items[1].conditionLabel,/private-|所有項目|不限項目/);
  assert.equal(items[2].statusLabel,'需升級');
  assert.doesNotMatch(items[2].conditionLabel,/腳底|目前會員階級適用/);
});

test('AC448-CALENDAR-01: a higher-tier title preview omits service, amount and party details until eligible', async () => {
  const { loadBookingBenefits } = await modulePromise;
  const db = database({
    point_tickets:[], event_tickets:[],
    booking_services:[{id:'private-service',title:'足部 60 分',is_active:true, service_type:'足部'}],
    calendar_items:[{
      calendar_item_id:'CAL', title:'金級活動', description:'合格會員說明',
      status:'active', item_type:'event', starts_on:today, ends_on:today,
      allowed_tier_keys:['gold'], visibility_policy:'higher_preview',
      required_service_ids:['private-service'], required_service_groups:[['private-service']],
      min_booking_amount_mode:'selected_services', min_booking_service_ids:['private-service'],
      min_booking_amount:1500, min_booking_party_size:2, max_booking_party_size:2,
    }],
  });
  const [preview] = (await loadBookingBenefits(db,member,'silver',today)).items;
  assert.equal(preview.title, '金級活動');
  assert.equal(preview.locked, true);
  assert.equal(preview.statusLabel, '需升級');
  assert.match(preview.subtitle, /金級會員/);
  assert.equal(preview.selectable, false);
  assert.equal(preview.selectionId, '');
  assert.deepEqual(preview.requiredServiceIds, []);
  assert.deepEqual(preview.requiredServiceGroups, []);
  assert.equal(preview.minBookingAmountMode, 'none');
  assert.equal(preview.minBookingAmount, 0);
  assert.equal(preview.minBookingPartySize, 0);
  assert.equal(preview.maxBookingPartySize, 0);
  assert.doesNotMatch(JSON.stringify(preview), /private-service|足部|合格會員說明|1,?500/);
  assert.equal(db.calls.some(call => call.table === 'booking_services'), false);

  const [active] = (await loadBookingBenefits(db,member,'gold',today)).items;
  assert.deepEqual(Object.keys(active).sort(), Object.keys(preview).sort());
  assert.equal(active.locked, false);
  assert.equal(active.selectable, false);
  assert.equal(active.description, '合格會員說明');
  assert.deepEqual(active.requiredServiceGroups, [['private-service']]);
  assert.deepEqual(active.requiredServiceIds, ['private-service']);
  assert.equal(active.minBookingAmountMode, 'selected_services');
  assert.equal(active.minBookingAmount, 1500);
  assert.equal(active.minBookingPartySize, 2);
  assert.equal(active.maxBookingPartySize, 2);
  assert.match(active.conditionLabel, /足部（所有項目）.*剛好 2 位.*足部 60 分.*1,500/);
});

test('AC448-CALENDAR-02: eligible activities with no tier restriction never ask for an upgrade', async () => {
  const { loadBookingBenefits } = await modulePromise;
  const db = database({
    calendar_items:[{calendar_item_id:'CAL', title:'公開活動', description:'公開說明',
      status:'active', item_type:'event', starts_on:today, ends_on:today, allowed_tier_keys:[]}],
  });
  for (const enabled of [true,false]) {
    db.businessEntitlements = { membershipTierEnabled:enabled };
    const result = await loadBookingBenefits(db,member,'silver',today);
    const activity = result.items.find(item => item.kind === 'calendar');
    assert.equal(activity.locked, false);
    assert.equal(activity.selectable, false);
    assert.equal(activity.statusLabel, '活動進行中');
    assert.equal(activity.subtitle, enabled ? '適用於目前會員階級' : '會員活動');
    assert.equal(activity.description, '公開說明');
    assert.match(activity.conditionLabel, /活動資訊僅供預約參考/);
  }
});

test('AC449-BOOK-06 only the dated booking catalog narrows event claims to selected service days',async()=>{
  const {loadLatestEventOffers}=await import('../supabase/functions/_shared/latest-available-offers.ts');
  const day='2028-02-29', next='2028-03-01';
  const ticket={id:'event',event_ticket_id:'EVENT',title:'指定服務日',status:'active',allowed_tier_keys:['silver'],quota:2};
  const offers=async(dates,serviceDay)=>{
    const db=database({event_tickets:[{...ticket,usable_dates:dates}]});
    const rows=await loadLatestEventOffers(db,member.id,'silver',true,true,true,serviceDay);
    return {ids:rows.map(r=>r.claimId),reads:db.calls.map(call=>call.table||call.rpc)};
  };
  const original=await offers(null,day),matching=await offers([day],day);
  assert.deepEqual(original.ids,['EC-AUTO']);
  assert.deepEqual(matching,original);
  assert.deepEqual((await offers([next],day)).ids,[]);
  assert.deepEqual((await offers([day],next)).ids,[]);
  assert.deepEqual((await offers([next],next)).ids,['EC-AUTO']);
  assert.deepEqual((await offers([next],undefined)).ids,['EC-AUTO']);
  assert.deepEqual((await offers(day,day)).ids,[]);
});

test('AC449-BOOK-07 the same dated catalog filters independent activities and coupons without weakening tier eligibility or reintroducing mirrors',async()=>{
  // Compare the previous read projection with the actual enabled release module.
  const shared=path.join(root,'supabase/functions/_shared');
  const code=stripTypeScriptTypes(fs.readFileSync(path.join(shared,'booking-benefits.ts'),'utf8'))
    .replace("import { usableDatesEnabled } from './offer-usable-dates.mjs';","const usableDatesEnabled=false;")
    .replaceAll("from './","from '"+pathToFileURL(shared+'/').href)
    .replaceAll('from "./','from "'+pathToFileURL(shared+'/').href);
  const legacy=await import('data:text/javascript;base64,'+Buffer.from(code).toString('base64'));
  const {loadBookingBenefits}=await modulePromise;
  const dates=['2028-02-29'],summary=async (day,read=loadBookingBenefits)=>{
    const activity={item_type:'event',title:'測試活動',status:'active',starts_on:'2028-02-28',ends_on:'2028-03-01',
      allowed_tier_keys:['silver'],usable_dates:dates};
    const db=database({
      event_tickets:[{id:'event',event_ticket_id:'EVENT',title:'測試票券',status:'active',allowed_tier_keys:['silver'],usable_dates:dates}],
      calendar_items:[
        {...activity,calendar_item_id:'KEPT',usable_dates:null},
        {...activity,calendar_item_id:'PICKED'},
        {...activity,calendar_item_id:'MIRROR',source_event_ticket_id:'event'},
        {...activity,calendar_item_id:'LOCKED',allowed_tier_keys:['platinum'],visibility_policy:'eligible_only'},
      ],
    });
    const result=await read(db,member,'silver','2028-02-28','',day);
    return result.items.filter(item=>item.kind!=='points').map(item=>item.kind==='calendar'?item.id:item.kind).sort();
  };
  const old=await summary('2028-03-01',legacy.loadBookingBenefits);
  assert.deepEqual(old,['KEPT','PICKED','event']);
  assert.deepEqual(await summary('2028-02-29'),old);
  assert.deepEqual(await summary('2028-03-01'),['KEPT']);
});

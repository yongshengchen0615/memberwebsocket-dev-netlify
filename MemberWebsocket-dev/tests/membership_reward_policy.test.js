const { test, before } = require('node:test');
const assert = require('node:assert/strict');

let membershipRewardUpdate;
before(async () => {
  ({ membershipRewardUpdate } = await import('../supabase/functions/_shared/membership-reward-policy.mjs'));
});

const tenant = { id: 'shop-a', status: 'active', features: { membership: true, points: true } };
const row = { card_id: 'annual-2026', status: 'active', expiry_mode: 'date', expires_on: '2026-12-26' };
const scope = {
  tenant, authorizedTenantId: tenant.id, pointCard: { tenantId: tenant.id, row }, today: '2026-12-26',
};
const points = { cardId: row.card_id, amount: 7 };
const join = { source: 'membership_join', enabled: true, points: [points] };
const friend = { source: 'referral', enabled: true, serviceMinutes: 43 };
const invalid = { code: 'INVALID_MEMBERSHIP_REWARD', status: 400 };
const forbidden = { code: 'BUSINESS_FORBIDDEN', status: 403 };
const noCard = { code: 'MEMBERSHIP_REWARD_CARD_UNAVAILABLE', status: 409 };

test('AC449-01: one source and one whole reward per update, without booking or ticket data', () => {
  for (const source of ['membership_join', 'referral']) {
    assert.deepEqual(membershipRewardUpdate({ ...join, source }, scope),
      { source, enabled: true, reward: { points: [points] } });
    assert.deepEqual(membershipRewardUpdate({ ...friend, source }, { ...scope, pointCard: null }),
      { source, enabled: true, reward: { serviceMinutes: 43 } });
  }
  const input = structuredClone(join);
  const result = membershipRewardUpdate(input, scope);
  input.points[0].amount = 42;
  assert.equal(result.reward.points[0].amount, 7);
});

test('AC449-02: a pause retains the stored award, and re-enabling requires a valid explicit award', () => {
  for (const source of ['membership_join', 'referral']) {
    const pause = { source, enabled: false };
    assert.deepEqual(membershipRewardUpdate(pause, { ...scope, pointCard: null }), pause);
    assert.throws(() => membershipRewardUpdate({ source, enabled: true }, scope), invalid);
    assert.deepEqual(membershipRewardUpdate({ ...friend, ...pause }, scope),
      { ...pause, reward: { serviceMinutes: 43 } });
  }
});

test('AC449-03: reject changes to ordinary activities, tickets, tier percentages or issued history', () => {
  for (const source of ['event', 'birthday', 'coupon', 'friend_booking', 'membership_join ', null, ['referral']]) {
    assert.throws(() => membershipRewardUpdate({ ...friend, source }, scope), invalid);
  }
  for (const field of ['calendarItemId', 'eventTicketId', 'activityBonusPercent', 'percent', 'friendBookingBonusPercent',
    'usableDates', 'startsOn', 'bookingId', 'recalculate', 'history', 'issuedAt', 'tenantId', 'authorizedTenantId', 'pointCard']) {
    assert.throws(() => membershipRewardUpdate({ ...friend, [field]: 1 }, scope), invalid);
    assert.throws(() => membershipRewardUpdate({ source: 'membership_join', enabled: false, [field]: null }, scope), invalid);
  }
});

test('AC449-04: reject ambiguous, malformed and nonpositive values, without a guessed award cap', () => {
  for (const input of [null, [], {}, { ...friend, enabled: 'true' }, { ...friend, enabled: 1 },
    { ...friend, points: [points] }, { ...join, serviceMinutes: null }, { ...join, points: [] },
    { ...join, points: [points, points] }, { ...join, points: [null] }, { ...join, points: [{ ...points, percent: 1 }] },
    { ...join, points: [{ ...points, cardId: '' }] }, { ...join, points: [{ ...points, cardId: 12 }] }]) {
    assert.throws(() => membershipRewardUpdate(input, scope), invalid);
  }
  for (const amount of [null, undefined, 0, -1, true, '2', 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => membershipRewardUpdate({ ...join, points: [{ ...points, amount }] }, scope), invalid);
    assert.throws(() => membershipRewardUpdate({ ...friend, serviceMinutes: amount }, scope), invalid);
  }
  assert.equal(membershipRewardUpdate({ ...friend, serviceMinutes: 1441 }, scope).reward.serviceMinutes, 1441);
  assert.equal(membershipRewardUpdate({ ...join, points: [{ ...points, amount: 101 }] }, scope).reward.points[0].amount, 101);
});

test('AC449-05: require verified same-shop authority even for pause, and points access only for card changes', () => {
  for (const context of [undefined, {}, { ...scope, authorizedTenantId: 'shop-b' },
    { ...scope, tenant: { ...tenant, status: 'suspended' } },
    { ...scope, tenant: { ...tenant, expires_at: '2000-01-01T00:00:00Z' } },
    { ...scope, tenant: { ...tenant, features: { membership: false, points: true } } }]) {
    for (const input of [join, friend, { source: 'referral', enabled: false }]) {
      assert.throws(() => membershipRewardUpdate(input, context), forbidden);
    }
  }
  const withoutPoints = { ...scope, tenant: { ...tenant, features: { membership: true, points: false } } };
  assert.throws(() => membershipRewardUpdate(join, withoutPoints), forbidden);
  assert.equal(membershipRewardUpdate(friend, withoutPoints).reward.serviceMinutes, 43);
  assert.deepEqual(membershipRewardUpdate({ source: join.source, enabled: false }, withoutPoints),
    { source: join.source, enabled: false });
});

test('AC449-06: only an active matching card from this merchant qualifies through its Taipei expiry date', () => {
  const card = patch => ({ ...scope.pointCard, row: { ...row, ...patch } });
  for (const pointCard of [null, { row }, { tenantId: 'shop-b', row }, card({ card_id: 'different' }),
    card({ status: 'inactive' }), card({ expiry_mode: 'unknown' }), card({ expires_on: null }),
    card({ expires_on: '2026-12-25' }), card({ expires_on: '2027-02-31' })]) {
    assert.throws(() => membershipRewardUpdate(join, { ...scope, pointCard }), noCard);
  }
  for (const pointCard of [scope.pointCard, card({ expiry_mode: 'unlimited', expires_on: null })]) {
    assert.equal(membershipRewardUpdate(join, { ...scope, pointCard }).reward.points[0].cardId, row.card_id);
  }
});

test('AC449-07: a setting patch replaces the previous reward type without rewriting siblings or settled awards', () => {
  // Apply only the returned fields, as a single-source settings writer would.
  const settings = {
    event: { calendarItemId: 'existing-activity', activityBonusPercent: 15 },
    membership_join: { enabled: true, reward: { serviceMinutes: 25 } },
    referral: { enabled: false, reward: { points: [{ cardId: row.card_id, amount: 2 }] } },
  };
  const history = [{ source: 'membership_join', serviceMinutes: 25 }];
  const original = structuredClone({ settings, history });
  let historyReads = 0;
  function apply(input) {
    const { source, ...patch } = membershipRewardUpdate(input, {
      ...scope,
      get history() { historyReads++; return history; },
    });
    Object.assign(settings[source], patch);
  }
  apply(join);
  assert.deepEqual(settings.membership_join, { enabled: true, reward: { points: [points] } });
  assert.deepEqual(settings.referral, original.settings.referral);
  apply(friend);
  apply({ source: 'referral', enabled: false });
  assert.deepEqual(settings.referral, { enabled: false, reward: { serviceMinutes: 43 } });
  apply(friend);
  const after = structuredClone(settings);
  apply(friend);
  apply(join);
  assert.deepEqual(settings, after);
  assert.deepEqual(settings.event, original.settings.event);
  assert.equal(historyReads, 0);
  assert.deepEqual(history, original.history);
});

const first={id:'10000000-0000-4000-8000-000000000001',status:'active',membership_status:'active',is_test_account:false};
const second={...first,id:'20000000-0000-4000-8000-000000000002'};
const pair={member_a:first.id,member_b:second.id,requested_by:first.id,status:'accepted'};
const occurrence=async input=>(await import('../supabase/functions/_shared/membership-reward-policy.mjs')).membershipRewardOccurrence(input);
const joinProof={tenantId:tenant.id,recipientId:first.id,eventKey:'membership_join:'+first.id,
  action:'MEMBERSHIP_JOIN_CONSENT',auditId:'audit-1'};
const friendProof={tenantId:tenant.id,recipientId:first.id,eventKey:'referral:'+first.id+':'+second.id,
  action:'FRIEND_ACCEPT',auditId:'audit-2'};
const event={tenant,source:'referral',verifiedTenantId:tenant.id,member:second,requester:first,friendship:pair,
  previousStatus:'pending',firstProof:friendProof};

test('AC449-08: only actual first activation or friendship acceptance has a stable merchant-local identity',async()=>{
  const joinEvent={tenant,source:'membership_join',verifiedTenantId:tenant.id,member:first,previousStatus:'pending',firstProof:joinProof};
  const joined=await occurrence(joinEvent);
  assert.equal(joined.recipientId,first.id);
  assert.equal(joined.tenantId,tenant.id);
  assert.deepEqual(await occurrence(structuredClone(joinEvent)),joined);
  for(const patch of [{previouslyActive:true},{firstProof:undefined,previouslyActive:false},{previousStatus:'active'},
    {member:{...first,membership_status:'pending'}},{verifiedTenantId:'shop-b'}])
    assert.equal(await occurrence({...joinEvent,...patch}),null);
  const friendship=await occurrence(event);
  assert.equal(friendship.recipientId,first.id);
  assert.notEqual(friendship.eventKey,joined.eventKey);
  assert.deepEqual(await occurrence(structuredClone(event)),friendship);
  // Reversing who initiated a second request cannot create a new pair identity.
  assert.equal(await occurrence({...event,member:first,requester:second,friendship:{...pair,requested_by:second.id}}),null);
  const reverse={...event,firstProof:{...friendProof,recipientId:second.id,auditId:'audit-3'},requester:second,member:first,friendship:{...pair,requested_by:second.id}};
  assert.equal((await occurrence(reverse)).eventKey,friendship.eventKey);
  assert.equal(await occurrence({...reverse,previouslyAccepted:true}),null);
  assert.equal(await occurrence({...event,previousStatus:'accepted'}),null);
});

test('AC449-09: unknown history, invalid pair, pending request, mixed test identity or stale access never earns a reward',async()=>{
  for(const patch of [{firstProof:undefined,previouslyAccepted:false},{previouslyAccepted:true},{previousStatus:'removed'},
    {tenant:{...tenant,status:'suspended'}},{tenant:{...tenant,features:{membership:false}}},
    {tenant:{...tenant,expires_at:'2000-01-01T00:00:00Z'}},{verifiedTenantId:'other'},
    {requester:{...first,is_test_account:true}},{member:{...second,status:'suspended'}},{member:first},
    {friendship:{...pair,status:'pending'}},{friendship:{...pair,requested_by:second.id}},
    {friendship:{...pair,member_a:second.id}},{friendship:null},{source:'booking'}])
    assert.equal(await occurrence({...event,...patch}),null);
});

test('AC449-25: activation and referral need a matching server event, never an absence inferred from current bindings',async()=>{
  const join={tenant,verifiedTenantId:tenant.id,source:'membership_join',member:first,previousStatus:'pending',firstProof:joinProof};
  for(const input of [join,event]){
    const expected=await occurrence(input);
    assert.ok(expected);
    const proof=input.firstProof;
    assert.deepEqual(await occurrence({...input,member:{...input.member,line_user_id:'rebound'}}),expected);
    for(const firstProof of [null,undefined,false,[],{},Object.create(proof),
      {...proof,action:'UNRELATED'},{...proof,tenantId:'shop-b'},{...proof,recipientId:second.id},
      {...proof,eventKey:proof.eventKey+':other'},{...proof,auditId:'  '},{...proof,auditId:12},
      input===join?friendProof:joinProof]){
      assert.equal(await occurrence({...input,firstProof,previouslyActive:false,previouslyAccepted:false}),null);
    }
    const other={...input,tenant:{...tenant,id:'shop-b'},verifiedTenantId:'shop-b'};
    assert.equal(await occurrence(other),null);
    assert.deepEqual(await occurrence({...other,firstProof:{...proof,tenantId:'shop-b'}}),{...expected,tenantId:'shop-b'});
  }
});

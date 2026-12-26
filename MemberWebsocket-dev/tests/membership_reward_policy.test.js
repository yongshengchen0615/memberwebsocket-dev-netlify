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

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { deliverMembershipReward } = require('../supabase/functions/_shared/membership-reward-delivery.ts');
const { membershipRewardFlexForDelivery } = require('../supabase/functions/_shared/membership-reward-flex.ts');

const now = Date.UTC(2030, 0, 1);
const iso = offset => new Date(now + offset).toISOString();
const requestId = '60000000-0000-4000-8000-000000000006';
const acceptedId = '70000000-0000-4000-8000-000000000007';
const response = (status = 200, headers = { 'x-line-request-id': requestId }) =>
  new Response('synthetic-provider-body', { status, headers });
const claim = {
  tenantId: '10000000-0000-4000-8000-000000000001',
  memberId: '20000000-0000-4000-8000-000000000002',
  receipt: '30000000-0000-4000-8000-000000000003',
  lineUserId: 'U' + 'a'.repeat(32), channelId: '2010123456', attempt: 1,
};
const memberToken = 'synthetic-membership-token';
const customToken = 'synthetic-custom-token';
const otherChannel = '2010123457';

function proof(lease = claim) {
  const { tenantId, memberId, receipt, lineUserId, channelId, attempt } = lease;
  const key = 'MEMBERSHIP-REWARD-' + receipt;
  return {
    tenant: {
      id: tenantId, name: '合成商家', status: 'active', features: { membership: true, points: true },
      active_feature: 'membership', line_config: { messagingChannelId: otherChannel },
      module_line: { membership: { line: { messagingChannelId: channelId }, credentialsConfigured: true } },
      credentials: { channelAccessToken: memberToken }, notificationCredentials: { admin: 'unrelated-admin-token' },
    },
    member: { id: memberId, line_user_id: lineUserId, status: 'active', membership_status: 'active', is_test_account: false },
    job: { id: receipt, receipt, created_by: 'membership-reward-automation', attempt_count: attempt,
      status: 'sending', tenant_id: tenantId, member_id: memberId, line_user_id: lineUserId,
      request_id: key, schedule_id: key, message_text: 'ignored-queue-body' },
    grant: { tenant_id: tenantId, member_id: memberId, request_id: key, source: 'membership_join',
      points: 5, service_minutes: null, card_title: '新會員集點卡', friend_name: 'private-name' },
    leaseUntil: iso(60_000), retryUntil: iso(86_400_000),
  };
}

function custom(p) {
  p.tenant.module_line.membership.notifications = {
    member: { mode: 'custom', channelId: claim.channelId, verifiedAt: iso(-10_000) },
  };
  p.tenant.notificationCredentials.member = customToken;
}

function fixture(snapshot = proof()) {
  const reads = [], sends = [];
  let current = snapshot;
  const deps = {
    readCurrent: async lease => { reads.push(lease); return current; },
    fetchImpl: async (url, init) => { sends.push({ url, init }); return response(); },
    now: () => now,
  };
  return { reads, sends, deps, update: p => { current = p; },
    run: (lease = claim) => deliverMembershipReward(lease, deps) };
}

test('AC449-DELIVERY-01 one authorized proof results in one pinned request with the actual credited Flex', async () => {
  for (const route of ['module', 'tenant', 'custom']) {
    const p = proof();
    if (route === 'tenant') {
      delete p.tenant.module_line.membership;
      p.tenant.credentials_configured = true;
      p.tenant.line_config.messagingChannelId = claim.channelId;
    } else if (route === 'custom') {
      custom(p);
      p.tenant.module_line.membership.line.messagingChannelId = otherChannel;
      p.tenant.module_line.membership.credentialsConfigured = false;
      p.grant = { ...p.grant, source: 'referral', points: null, card_title: null, service_minutes: 30 };
    }
    const h = fixture(p);
    const reply = await h.run();
    assert.equal(reply, 'sent');
    assert.deepEqual(h.reads, [claim]);
    assert.equal(h.sends.length, 1);
    const { url, init } = h.sends[0];
    assert.equal(url, 'https://api.line.me/v2/bot/message/push');
    assert.equal(init.method, 'POST');
    assert.equal(init.redirect, 'error');
    assert.equal(init.credentials, 'omit');
    assert.equal(init.cache, 'no-store');
    assert.ok(init.signal instanceof AbortSignal);
    const headers = new Headers(init.headers);
    assert.equal(headers.get('authorization'), 'Bearer ' + (route === 'custom' ? customToken : memberToken));
    assert.equal(headers.get('content-type'), 'application/json');
    assert.equal(headers.get('x-line-retry-key'), claim.receipt);
    assert.deepEqual(JSON.parse(init.body), { to: claim.lineUserId, messages: [membershipRewardFlexForDelivery(p)] });
    for (const secret of ['ignored-queue-body', 'private-name', memberToken, customToken, claim.tenantId, claim.memberId]) {
      assert.ok(!init.body.includes(secret));
    }
  }
});

test('AC449-DELIVERY-02 no request for ineligible ledgers, changed bindings, disabled routes or unleased work', async () => {
  for (const mutate of [
    p => { p.tenant.active_feature = 'booking'; }, p => { p.tenant.status = 'suspended'; },
    p => { p.tenant.expires_at = iso(-1); }, p => { p.tenant.features.membership = false; },
    p => { p.tenant.features.points = false; }, p => { p.member.membership_status = 'pending'; },
    p => { p.member.is_test_account = true; }, p => { p.grant.points = 101; },
    p => { p.grant.tenant_id = claim.memberId; }, p => { p.job.attempt_count = 2; },
    p => { p.job.id = claim.memberId; }, p => { p.job.status = 'sent'; },
    p => { p.tenant.module_line.membership.notifications = { member: { mode: 'disabled' } }; },
    p => { p.tenant.module_line.membership.line.messagingChannelId = otherChannel; },
    p => { p.tenant.module_line.membership.credentialsConfigured = false; },
    p => { p.tenant.module_line.membership.line = {}; p.tenant.line_config.messagingChannelId = claim.channelId; },
    p => { p.tenant.notificationCredentials.member = customToken; },
    p => { custom(p); p.tenant.module_line.membership.notifications.member.channelId = otherChannel; },
    p => { custom(p); delete p.tenant.module_line.membership.notifications.member.verifiedAt; },
    p => { p.leaseUntil = iso(12_000); }, p => { p.leaseUntil = null; }, p => { p.leaseUntil = 'invalid'; },
  ]) {
    const p = proof();
    mutate(p);
    const h = fixture(p);
    assert.equal(await h.run(), 'cancelled', String(mutate));
    assert.equal(h.sends.length, 0);
  }
  for (const replacement of [{ tenantId: claim.memberId }, { memberId: claim.tenantId },
    { lineUserId: 'U' + 'b'.repeat(32) }, { receipt: claim.memberId }, { channelId: otherChannel }]) {
    const h = fixture(proof({ ...claim, ...replacement }));
    assert.equal(await h.run(), 'cancelled');
    assert.equal(h.sends.length, 0);
  }
  const h = fixture(null);
  assert.equal(await h.run(), 'cancelled');
  assert.equal(h.sends.length, 0);
});

test('AC449-DELIVERY-03 no downgrade to inherited or admin accounts when the selected credential is unavailable', async () => {
  for (const token of [undefined, '', 'bad header\r\nvalue', 'bad', 'x'.repeat(4001)]) {
    for (const selectCustom of [true, false]) {
      const p = proof();
      if (selectCustom) {
        custom(p);
        if (token === undefined) delete p.tenant.notificationCredentials.member;
        else p.tenant.notificationCredentials.member = token;
      } else p.tenant.credentials.channelAccessToken = token;
      const h = fixture(p);
      assert.equal(await h.run(), 'retry');
      p.job.attempt_count = 3;
      assert.equal(await h.run({ ...claim, attempt: 3 }), 'failed');
      assert.equal(h.sends.length, 0);
    }
  }
});

test('AC449-DELIVERY-04 only a valid LINE receipt for that HTTP status can confirm acceptance', async () => {
  const cases = [
    [200, { 'x-line-request-id': requestId }, 'sent'],
    [409, { 'x-line-accepted-request-id': acceptedId }, 'sent'],
    [409, { 'x-line-request-id': requestId, 'x-line-accepted-request-id': acceptedId }, 'sent'],
    [409, { 'x-line-request-id': requestId }, 'retry'],
    [200, { 'x-line-accepted-request-id': acceptedId }, 'retry'],
    [202, { 'x-line-request-id': requestId }, 'retry'],
    [408, {}, 'retry'], [429, {}, 'retry'], [503, {}, 'retry'],
    [400, {}, 'failed'], [401, {}, 'failed'], [403, {}, 'failed'], [404, {}, 'failed'],
  ];
  for (const id of ['', ' ', 'fake', requestId + ',' + acceptedId, '00000000-0000-0000-0000-000000000000']) {
    cases.push([200, { 'x-line-request-id': id }, 'retry'], [409, { 'x-line-accepted-request-id': id }, 'retry']);
  }
  for (const [status, headers, expected] of cases) {
    const h = fixture();
    const result = response(status, headers);
    h.deps.fetchImpl = async () => result;
    assert.equal(await h.run(), expected, String(status));
    assert.ok(result.bodyUsed);
  }
  for (const changed of [{ redirected: true }, { url: 'https://other.invalid/' }]) {
    const h = fixture();
    h.deps.fetchImpl = async () => Object.defineProperties(response(), Object.fromEntries(
      Object.entries(changed).map(([key, value]) => [key, { value }])));
    assert.equal(await h.run(), 'retry');
  }
});

test('AC449-DELIVERY-05 ambiguous sends reuse exactly one receipt, re-read on every attempt and stop at three', async () => {
  const h = fixture();
  const attempts = [];
  h.deps.fetchImpl = async (_url, init) => {
    attempts.push({ key: new Headers(init.headers).get('x-line-retry-key'), body: init.body });
    if (attempts.length === 1) throw Error('synthetic provider timeout');
    if (attempts.length === 2) return response(500, {});
    return response(409, {});
  };
  for (const attempt of [1, 2, 3]) {
    const lease = { ...claim, attempt };
    h.update(proof(lease));
    assert.equal(await h.run(lease), attempt < 3 ? 'retry' : 'uncertain');
    assert.equal(h.reads.length, attempt);
    assert.equal(attempts.length, attempt);
  }
  assert.equal(attempts[0].key, claim.receipt);
  assert.deepEqual(attempts, [attempts[0], attempts[0], attempts[0]]);
  for (const attempt of [0, 4, 1.5, '1']) assert.equal(await h.run({ ...claim, attempt }), 'cancelled');
  for (const bad of [{ tenantId: '' }, { memberId: 'bad' }, { lineUserId: 'invalid' },
    { receipt: 'not-a-uuid' }, { channelId: 'not-a-channel' }]) assert.equal(await h.run({ ...claim, ...bad }), 'cancelled');
  assert.equal(h.reads.length, 3);
  assert.equal(attempts.length, 3);
});

test('AC449-DELIVERY-06 stale or invalid retry windows never send outside the provider deduplication period', async () => {
  for (const retryUntil of [null, 'invalid', iso(-10), iso(12_000), iso(86_400_001)]) {
    const h = fixture({ ...proof(), retryUntil });
    assert.equal(await h.run(), 'uncertain');
    assert.equal(h.sends.length, 0);
  }
  const p = proof();
  p.retryUntil = iso(14_000);
  p.leaseUntil = '2030-01-01T08:01:00.123456+08:00';
  const h = fixture(p);
  let finished = false;
  h.deps.now = () => now + (finished ? 12_000 : 0);
  h.deps.fetchImpl = async () => { finished = true; throw Error('network failure'); };
  assert.equal(await h.run(), 'uncertain');
  assert.equal(finished, true);
});

test('AC449-DELIVERY-07 fresh proof is mandatory, preflight failure is bounded, no ambient fetch or error data', async t => {
  const network = t.mock.method(globalThis, 'fetch', () => { throw Error('ambient fetch forbidden'); });
  const h = fixture();
  h.deps.readCurrent = async () => { throw Error('private failure ' + memberToken); };
  assert.equal(await h.run(), 'retry');
  assert.equal(await h.run({ ...claim, attempt: 3 }), 'failed');
  assert.equal(h.sends.length, 0);
  const missing = fixture();
  delete missing.deps.fetchImpl;
  assert.equal(await missing.run(), 'cancelled');
  assert.equal(network.mock.callCount(), 0);
  const pending = fixture();
  let release;
  pending.deps.readCurrent = () => new Promise(resolve => { release = resolve; });
  const original = { ...claim };
  const run = pending.run(original);
  assert.equal(pending.sends.length, 0);
  original.lineUserId = 'U' + 'f'.repeat(32);
  release(proof(original));
  assert.equal(await run, 'cancelled');
  assert.equal(pending.sends.length, 0);
});

test('AC449-DELIVERY-08 recheck after timeout can accept the original receipt or cancel on subsequent revocation', async () => {
  for (const revoked of [false, true]) {
    const h = fixture();
    let tries = 0;
    h.deps.fetchImpl = async (_url, init) => {
      assert.equal(new Headers(init.headers).get('x-line-retry-key'), claim.receipt);
      if (++tries === 1) throw Error('synthetic response lost');
      return response(409, { 'x-line-accepted-request-id': acceptedId });
    };
    assert.equal(await h.run(), 'retry');
    const lease = { ...claim, attempt: 2 };
    const p = proof(lease);
    if (revoked) p.tenant.module_line.membership.notifications = { member: { mode: 'disabled' } };
    h.update(p);
    assert.equal(await h.run(lease), revoked ? 'cancelled' : 'sent');
    assert.equal(tries, revoked ? 1 : 2);
    assert.deepEqual(h.reads, [claim, lease]);
  }
  const lease = { ...claim, attempt: 3 };
  const h = fixture(proof(lease));
  h.deps.fetchImpl = async () => response(429, {});
  assert.equal(await h.run(lease), 'failed');
});

test('AC449-DELIVERY-09 explicit authorization loss and an unavailable clock never authorize a send', async () => {
  for (const reason of [{ status: 401 }, { status: 403 }, { code: 'BUSINESS_FORBIDDEN' }, { code: 'TENANT_NOT_STARTED' }, { code: 'TENANT_EXPIRED' },
    { code: 'FEATURE_DISABLED' }, { code: 'PLATFORM_FEATURE_DISABLED' }]) {
    const h = fixture();
    h.deps.readCurrent = async () => { throw Object.assign(Error('synthetic revocation'), reason); };
    assert.equal(await h.run(), 'cancelled');
    assert.equal(h.sends.length, 0);
  }
  for (const clock of [() => NaN, () => { throw Error('synthetic clock unavailable'); }]) {
    const h = fixture();
    h.deps.now = clock;
    assert.equal(await h.run(), 'cancelled');
    assert.equal(h.sends.length, 0);
  }
  const h = fixture();
  h.deps.fetchImpl = async () => {
    h.deps.now = () => { throw Error('clock changed'); };
    throw Error('timeout');
  };
  assert.equal(await h.run(), 'uncertain');
});

test('AC449-DELIVERY-10 malformed explicit routes cannot be mistaken for missing inherited settings', async () => {
  for (const value of [null, 'inherit', false, []]) {
    const badRoute = proof();
    badRoute.tenant.module_line.membership.notifications = { member: value };
    const badModule = proof();
    badModule.tenant.credentials_configured = true;
    badModule.tenant.line_config.messagingChannelId = claim.channelId;
    badModule.tenant.module_line.membership = value;
    for (const snapshot of [badRoute, badModule]) {
      const h = fixture(snapshot);
      assert.equal(await h.run(), 'cancelled');
      assert.equal(h.sends.length, 0);
    }
  }
  const inherited = proof();
  inherited.tenant.module_line.membership.notifications = { member: { mode: 'inherit', channelId: null, verifiedAt: null } };
  const h = fixture(inherited);
  assert.equal(await h.run(), 'sent');
  assert.equal(h.sends.length, 1);
});

test('AC449-DELIVERY-11 ambiguous settings never inherit the tenant channel', async () => {
  for (const notifications of [null, [], false, 'inherit', { member: {} },
    { member: { channelId: otherChannel } }, { member: { mode: 'inherit', channelId: otherChannel } }]) {
    const snapshot = proof();
    snapshot.tenant.module_line.membership.notifications = notifications;
    const h = fixture(snapshot);
    assert.equal(await h.run(), 'cancelled');
    assert.equal(h.sends.length, 0);
  }
});

test('AC449-DELIVERY-12 merchant access must outlive the entire dispatch margin', async () => {
  for (const duration of [1, 11_999, 12_000, 12_001]) {
    const snapshot = proof();
    snapshot.tenant.expires_at = iso(duration);
    const h = fixture(snapshot);
    assert.equal(await h.run(), duration > 12_000 ? 'sent' : 'cancelled');
    assert.equal(h.sends.length, Number(duration > 12_000));
  }
});

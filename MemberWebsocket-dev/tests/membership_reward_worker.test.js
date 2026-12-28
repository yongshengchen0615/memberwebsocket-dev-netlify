const { test } = require('node:test');
const assert = require('node:assert/strict');
const { dispatchMembershipRewardNotices } = require('../supabase/functions/_shared/membership-reward-worker.ts');

const claim = 'platform_claim_membership_reward_notices';
const read = 'platform_read_membership_reward_notice';
const finish = 'platform_finish_membership_reward_notice';
const now = Date.UTC(2030, 0, 1);
const iso = offset => new Date(now + offset).toISOString();
const id = n => String(n).padStart(8, '0') + '-0000-4000-8000-000000000001';
const tenantId = id(1);
const channelId = '2010111122';
const lineUserId = 'U' + 'a'.repeat(32);
const token = 'synthetic-member-only-token';
const summary = overrides => ({
  claimed: 0, sent: 0, retry: 0, uncertain: 0, cancelled: 0, failed: 0, claimErrors: 0, finishErrors: 0, ...overrides,
});
const lease = (n = 1, attempt = 1) => ({
  tenantId, receipt: id(100 + n), memberId: id(10 + n), lineUserId, channelId, attempt,
});

function proof({ tenantId, receipt, memberId, lineUserId, channelId, attempt }) {
  const requestId = 'MEMBERSHIP-REWARD-' + receipt;
  return {
    member: { id: memberId, tenant_id: tenantId, line_user_id: lineUserId, is_test_account: false,
      status: 'active', membership_status: 'active' },
    job: { id: receipt, receipt, attempt_count: attempt, tenant_id: tenantId, member_id: memberId, line_user_id: lineUserId,
      created_by: 'membership-reward-automation', status: 'sending', request_id: requestId, schedule_id: requestId },
    grant: { tenant_id: tenantId, member_id: memberId, request_id: requestId, source: 'referral',
      service_minutes: 45, points: null, card_title: null },
    leaseUntil: iso(90_000), retryUntil: iso(23 * 60 * 60 * 1000), channelId,
  };
}

function fixture(jobs = [lease()]) {
  const source = { id: tenantId, status: 'active', name: '合成商家', features: { membership: true, points: true } };
  const scoped = { ...source, active_feature: 'membership', credentials_configured: true,
    line_config: { messagingChannelId: channelId }, credentials: { channelAccessToken: token } };
  const snapshots = new Map(jobs.map(item => [item.receipt, proof(item)]));
  const leases = new Map(jobs.map(j => [j.receipt, { attempt: j.attempt, status: 'sending' }]));
  const h = { jobs, source, scoped, current: source, snapshots, leases, calls: [], sends: [], modules: [], order: [], commits: [] };
  const db = {
    async rpc(name, args) {
      h.calls.push({ name, args });
      if (name === claim) {
        h.order.push('claim');
        return h.onClaim ? h.onClaim() : { data: jobs, error: null };
      }
      if (name === read) {
        h.order.push('read');
        if (h.onRead) return h.onRead(args);
        return { data: snapshots.get(args.p_receipt), error: null };
      }
      if (name === finish) {
        h.order.push('finish');
        h.commits.push(args);
        if (h.onFinish) return h.onFinish(args);
        const held = leases.get(args.p_receipt);
        if (held?.status !== 'sending' || held.attempt !== args.p_attempt) return { data: null };
        const cutoff = Date.parse(snapshots.get(args.p_receipt)?.retryUntil);
        held.status = args.p_result === 'retry'
          ? (held.attempt === 3 || cutoff <= now + 72_000 ? 'uncertain' : 'pending')
          : args.p_result;
        return { data: held.status === 'pending' ? 'retry' : held.status, error: null };
      }
      throw Error('unexpected RPC');
    },
  };
  h.deps = {
    context: () => h.current,
    async withBusinessModule(feature, callback) {
      h.order.push('module');
      h.modules.push(feature);
      h.current = h.scoped;
      try {
        return await callback();
      } finally {
        h.current = h.source;
      }
    },
    fetchImpl: async (url, init) => {
      h.order.push('push');
      h.sends.push({ url, headers: new Headers(init.headers), body: JSON.parse(init.body), feature: h.current.active_feature });
      if (h.onPush) return h.onPush(h.sends.length);
      return new Response(null, { headers: { 'x-line-request-id': id(500) } });
    },
    now: () => now,
  };
  h.run = () => dispatchMembershipRewardNotices(db, h.deps);
  return h;
}

test('AC449-WORKER-01 a bounded private batch rereads and finishes each receipt in the verified membership scope', async () => {
  const jobs = [lease(1), lease(2, 2), lease(3), lease(4, 3)];
  const h = fixture(jobs);
  h.deps.tenantId = id(99);
  h.deps.limit = 88;
  for (const snapshot of h.snapshots.values()) snapshot.tenant = { ...h.scoped, credentials: { channelAccessToken: 'ignored-server-payload' } };
  h.onPush = count => {
    if (count === 1) return new Response(null, { headers: { 'x-line-request-id': id(501) } });
    if (count === 2) return new Response(null, { status: 409, headers: { 'x-line-accepted-request-id': id(502) } });
    if (count === 3) return new Response(null, { status: 429 });
    throw Error('synthetic timeout ' + token);
  };
  assert.deepEqual(await h.run(), summary({ claimed: 4, sent: 2, retry: 1, uncertain: 1 }));
  assert.deepEqual(h.modules, ['membership']);
  assert.deepEqual(h.order, ['claim', 'module', ...jobs.flatMap(() => ['read', 'push', 'finish'])]);
  assert.deepEqual(h.calls[0], { name: claim, args: { p_limit: 4 } });
  for (const [i, job] of jobs.entries()) {
    const args = { p_receipt: job.receipt, p_attempt: job.attempt };
    assert.deepEqual(h.calls[1 + 2 * i], { name: read, args });
    assert.deepEqual(h.calls[2 + 2 * i], { name: finish, args: { ...args, p_result: ['sent', 'sent', 'retry', 'uncertain'][i] } });
    const sent = h.sends[i];
    assert.equal(sent.feature, 'membership');
    assert.equal(sent.url, 'https://api.line.me/v2/bot/message/push');
    assert.equal(sent.headers.get('authorization'), 'Bearer ' + token);
    assert.equal(sent.headers.get('x-line-retry-key'), job.receipt);
    assert.equal(sent.body.to, job.lineUserId);
    assert.equal(sent.body.messages[0].type, 'flex');
    assert.match(sent.body.messages[0].altText, /45 分鐘/);
  }
});

test('AC449-WORKER-02 unscoped, expired and disabled merchants never claim or resolve credentials', async t => {
  const ambient = t.mock.method(globalThis, 'fetch', () => { throw Error('no ambient requests'); });
  for (const detail of [null, { id: 'invalid' }, { status: 'suspended' }, { expires_at: iso(-1) },
    { features: { membership: false } }, { features: {} }]) {
    const h = fixture();
    h.current = detail && { ...h.source, ...detail };
    assert.deepEqual(await h.run(), summary());
    assert.deepEqual(h.order, []);
  }
  const empty = fixture([]);
  assert.deepEqual(await empty.run(), summary());
  assert.deepEqual(empty.order, ['claim']);
  const missing = fixture();
  delete missing.deps.fetchImpl;
  assert.deepEqual(await missing.run(), summary());
  assert.deepEqual(missing.order, []);
  assert.equal(ambient.mock.callCount(), 0);
});

test('AC449-WORKER-03 duplicate, malformed, oversized and wrong-shop claims fail as a unit without touching their leases', async () => {
  for (const output of [
    { error: { message: token } }, { data: null }, { data: {} }, { data: [lease(), lease()] },
    { data: [1, 2, 3, 4, 5].map(n => lease(n)) },
    ...[{ tenantId: id(9) }, { receipt: 'bad' }, { attempt: 0 }, { attempt: 4 }, { attempt: 1.2 },
      { lineUserId: 'not-a-member' }, { memberId: 'bad' }, { channelId: 'invalid' }].map(change =>
      ({ data: [lease(), { ...lease(2), ...change }] })),
  ]) {
    const h = fixture();
    h.onClaim = () => output;
    assert.deepEqual(await h.run(), summary({ claimErrors: 1 }));
    assert.deepEqual(h.order, ['claim']);
  }
});

test('AC449-WORKER-04 live proof, bound channel, account and current member control sending, never claim text', async () => {
  const jobs = [lease(), lease(2), lease(3), lease(4)];
  const h = fixture(jobs);
  h.snapshots.set(jobs[0].receipt, null);
  h.snapshots.get(jobs[1].receipt).channelId = '2010999999';
  h.snapshots.get(jobs[2].receipt).member.is_test_account = true;
  h.snapshots.get(jobs[3].receipt).job.attempt_count = 2;
  assert.deepEqual(await h.run(), summary({ claimed: 4, cancelled: 4 }));
  assert.equal(h.sends.length, 0);
  assert.equal(h.commits.length, 4);
  assert.ok(h.commits.every(entry => entry.p_result === 'cancelled'));
  const disabled = fixture();
  disabled.scoped.module_line = { membership: { notifications: { member: { mode: 'disabled' } } } };
  assert.deepEqual(await disabled.run(), summary({ claimed: 1, cancelled: 1 }));
  assert.equal(disabled.sends.length, 0);
});

test('AC449-WORKER-05 read transport errors retain retry, terminal and explicit denial semantics, separate from null', async () => {
  const h = fixture([lease(1), lease(2, 3), lease(3), lease(4)]);
  const outcomes = [
    { error: { code: 'TEMPORARY' }, status: 503 },
    { error: { message: 'synthetic transient failure' } },
    { error: { code: 'BUSINESS_FORBIDDEN' } },
    { error: { message: 'synthetic unexpected status' }, status: 403 },
  ];
  h.onRead = () => outcomes.shift();
  assert.deepEqual(await h.run(), summary({ claimed: 4, retry: 1, failed: 1, cancelled: 2 }));
  assert.deepEqual(h.commits.map(c => c.p_result), ['retry', 'failed', 'cancelled', 'cancelled']);
  assert.equal(h.sends.length, 0);
  const malformed = fixture();
  malformed.onRead = () => ({ error: null });
  assert.deepEqual(await malformed.run(), summary({ claimed: 1, retry: 1 }));
  assert.equal(malformed.sends.length, 0);
});

test('AC449-WORKER-06 lost finish or stale attempt never resends, never counts success, and leaves other jobs runnable', async () => {
  const h = fixture([lease(1), lease(2), lease(3), lease(4)]);
  h.onFinish = () => {
    if (h.commits.length === 1) return { data: null };
    if (h.commits.length === 2) return { data: 'sent', error: { message: token } };
    if (h.commits.length === 3) throw Error('lost acknowledgement ' + lineUserId);
    return { data: 'sent' };
  };
  assert.deepEqual(await h.run(), summary({ claimed: 4, finishErrors: 3, sent: 1 }));
  assert.equal(h.sends.length, 4);
  assert.equal(new Set(h.sends.map(s => s.headers.get('x-line-retry-key'))).size, 4);
  assert.equal(h.commits.length, 4);
  assert.ok(h.commits.every(c => c.p_result === 'sent'));
});

test('AC449-WORKER-07 module errors preserve attempt limits and cannot accidentally reenter the batch', async () => {
  for (const denied of [true, false]) {
    const h = fixture([lease(1, 1), lease(2, 3)]);
    h.deps.withBusinessModule = async () => { throw Object.assign(Error('synthetic credential failure'), { status: denied ? 403 : 503 }); };
    assert.deepEqual(await h.run(), summary(denied ? { claimed: 2, cancelled: 2 } : { claimed: 2, retry: 1, failed: 1 }));
    assert.deepEqual(h.order, ['claim', 'finish', 'finish']);
  }
  const h = fixture();
  const scope = h.deps.withBusinessModule;
  h.deps.withBusinessModule = async (feature, fn) => {
    await scope(feature, fn);
    await scope(feature, fn);
    throw Error('after callback');
  };
  assert.deepEqual(await h.run(), summary({ claimed: 1, sent: 1 }));
  assert.equal(h.sends.length, 1);
  assert.equal(h.commits.length, 1);
});

test('AC449-WORKER-08 tenant drift while a read is in flight cannot send or finish against a different merchant', async () => {
  const h = fixture();
  h.onRead = () => {
    h.current = { ...h.scoped, id: id(99) };
    return { data: proof(lease()) };
  };
  assert.deepEqual(await h.run(), summary({ claimed: 1, finishErrors: 1 }));
  assert.deepEqual(h.order, ['claim', 'module', 'read']);
  const swapped = fixture();
  swapped.scoped.id = id(99);
  assert.deepEqual(await swapped.run(), summary({ claimed: 1, finishErrors: 1 }));
  assert.deepEqual(swapped.order, ['claim', 'module']);
});

test('AC449-WORKER-09 unavailable trusted context and clock never consume work or return exception details', async () => {
  for (const hook of ['context', 'now']) {
    const h = fixture();
    h.deps[hook] = () => { throw Error(token); };
    assert.deepEqual(await h.run(), summary({ claimErrors: 1 }));
    assert.deepEqual(h.calls, []);
  }
  const h = fixture();
  h.deps.now = () => NaN;
  assert.deepEqual(await h.run(), summary());
  assert.deepEqual(h.calls, []);
});

test('AC449-WORKER-10 a lost read response never confirms cancellation and later bindings stay immutable', async () => {
  const jobs = [lease(1), lease(2)];
  const second = { ...jobs[1] };
  const h = fixture(jobs);
  h.onRead = args => {
    if (args.p_receipt === jobs[0].receipt) {
      jobs[1].receipt = id(777);
      jobs[1].lineUserId = 'U' + 'b'.repeat(32);
      return { status: 0, error: null, data: null };
    }
    return { data: h.snapshots.get(args.p_receipt) };
  };
  assert.deepEqual(await h.run(), summary({ claimed: 2, retry: 1, sent: 1 }));
  assert.deepEqual(h.commits.map(entry => entry.p_result), ['retry', 'sent']);
  assert.equal(h.sends[0].body.to, second.lineUserId);
  assert.equal(h.sends[0].headers.get('x-line-retry-key'), second.receipt);
});

test('AC449-WORKER-11 a 60-second cutoff counts the actual uncertain finish, never an unavailable retry', async () => {
  const jobs = [lease(1), lease(2), lease(3), lease(4)];
  const h = fixture(jobs);
  const remaining = [60_000, 60_000, 72_000, 73_000];
  jobs.forEach((j, i) => { h.snapshots.get(j.receipt).retryUntil = iso(remaining[i]); });
  h.onPush = count => {
    if (count === 2) throw Error('lost response');
    return new Response(null, { status: 429 });
  };
  assert.deepEqual(await h.run(), summary({ claimed: 4, uncertain: 3, retry: 1 }));
  assert.deepEqual(h.commits.map(c => c.p_result), ['retry', 'retry', 'retry', 'retry']);
  assert.deepEqual(jobs.map(j => h.leases.get(j.receipt).status), ['uncertain', 'uncertain', 'uncertain', 'pending']);
  assert.equal(h.sends.length, 4);
});

test('AC449-WORKER-12 unconfirmed or incompatible finishes cannot report success or override the attempt', async () => {
  for (const [status, recorded] of [[429, 'sent'], [429, 'failed'], [200, 'retry'], [200, 'uncertain'],
    [200, 'pending'], [200, true], [200, false], [200, null], [200, {}], [403, 'sent']]) {
    const h = fixture();
    h.onPush = () => new Response(null, { status, headers: { 'x-line-request-id': id(501) } });
    h.onFinish = () => ({ data: recorded });
    assert.deepEqual(await h.run(), summary({ claimed: 1, finishErrors: 1 }));
    assert.equal(h.sends.length, 1);
    assert.equal(h.commits.length, 1);
  }
});

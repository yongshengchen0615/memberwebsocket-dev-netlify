const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '../admin/native-admin-workbench.js'), 'utf8');
const read = 'admin.booking.pending-confirmations';
const issue = 'admin.member-event-tickets.issue';
const business = 'sample-shop';
const config = {
  business, supabaseUrl: 'https://fixture.supabase.co', supabasePublishableKey: 'fixture',
  supabaseFunctionUrl: 'https://fixture.supabase.co/functions/v1/api',
};
const success = () => Response.json({ ok: true, data: { bookings: [] } });

async function fixture(fetch) {
  let now = Date.UTC(2026, 11, 13), serial = 0;
  const events = [];
  const selected = () => ({ business, surface: 'admin' });
  const window = {
    BusinessContext: { slug: business, generation: 1 },
    NativeMerchantWorkbench: {
      selected, discard() {},
      enter: async () => ({ ...selected(), session: String(++serial).repeat(64),
        sessionExpiresAt: new Date(now + 1000).toISOString() }),
    },
    dispatchEvent(event) { events.push(event.type); },
  };
  vm.runInNewContext(source, {
    URL, AbortSignal, CustomEvent, window, fetch, Date: class extends Date { static now() { return now; } },
    location: { href: 'https://fixture.test/admin/?business=' + business + '&platformWorkbench=1' },
  });
  const api = window.NativeAdminWorkbench;
  await api.start(config);
  return { api, events, context: window.BusinessContext, expire: () => { now += 1000; } };
}

test('native admin sends only the selected workbench identity to the configured origin', async () => {
  let sent;
  const { api } = await fixture(async (url, options) => { sent = { url, ...options }; return success(); });
  await api.request(read, { business: 'foreign', surface: 'member', workbenchSession: 'wrong', idToken: 'wrong' });
  assert.equal(sent.url, 'https://fixture.supabase.co/functions/v1/platform-api');
  assert.equal(sent.redirect, 'error');
  assert.equal(sent.credentials, 'omit');
  assert.equal(sent.cache, 'no-store');
  assert.deepEqual(JSON.parse(sent.body), { business, surface: 'admin', workbenchSession: '1'.repeat(64), action: read });
});

for (const status of [401, 403]) test('native admin retains the denial status for non-JSON HTTP ' + status, async () => {
  const { api, events } = await fixture(async () => new Response('denied', { status }));
  await assert.rejects(api.request(read, {}), { status });
  assert.equal(api.getSession() === null, status === 401);
  assert.deepEqual(events, status === 401 ? ['native-admin:access-ended'] : []);
});

test('native admin stops before sending a request after the selected merchant changes', async () => {
  let calls = 0;
  const { api, context } = await fixture(async () => { calls++; return success(); });
  context.slug = 'another-shop';
  await assert.rejects(api.request(read, {}), { code: 'WORKBENCH_SESSION_INVALID' });
  assert.equal(calls, 0);
  assert.equal(api.getSession(), null);
});

for (const cause of ['expiry', 'generation']) test('native admin discards a pending response at ' + cause, async () => {
  const { promise, resolve } = Promise.withResolvers();
  const { api, context, expire, events } = await fixture(() => promise);
  const result = api.request(read, {});
  if (cause === 'expiry') expire();
  else context.generation++;
  resolve(success());
  await assert.rejects(result, { code: 'WORKBENCH_SESSION_INVALID' });
  assert.equal(api.getSession(), null);
  assert.deepEqual(events, ['native-admin:access-ended']);
});

test('a late denial from an earlier session cannot clear a newly opened workbench', async () => {
  const { promise, resolve } = Promise.withResolvers();
  const { api, events } = await fixture(() => promise);
  const result = api.request(read, {});
  await api.start(config);
  resolve(Response.json({ ok: false, error: { code: 'UNAUTHORIZED' } }, { status: 401 }));
  await assert.rejects(result, { status: 401 });
  assert.ok(api.getSession());
  assert.deepEqual(events, []);
});

test('ambiguous writes retain the retry path while explicit ticket rejection is actionable', async () => {
  for (const status of [408, 502, 503, 504, 409]) {
    const code = 'PLATFORM_DIRECT_EVENT_TICKET_CLOSED';
    const { api } = await fixture(async () => Response.json({ ok: false, error: { code } }, { status }));
    await assert.rejects(api.request(issue, { requestId: 'original' }), {
      code: status === 409 ? code : 'API_RESPONSE_UNCERTAIN',
    });
  }
});

for (const cause of ['offline', 'HTTP 503']) test('native admin revokes expired access even when refresh fails ' + cause, async () => {
  const { promise, resolve, reject } = Promise.withResolvers();
  const { api, expire, events } = await fixture(() => promise);
  const result = api.request(read, {});
  expire();
  if (cause === 'offline') reject(new TypeError('offline'));
  else resolve(Response.json({ ok: false, error: { code: 'UNAVAILABLE' } }, { status: 503 }));
  await assert.rejects(result, { code: 'WORKBENCH_SESSION_INVALID' });
  assert.equal(api.getSession(), null);
  assert.deepEqual(events, ['native-admin:access-ended']);
});

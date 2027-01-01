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
  const deadlines = new Map();
  const listeners = new Map();
  const selected = () => ({ business, surface: 'admin' });
  const window = {
    BusinessContext: { slug: business, generation: 1 },
    addEventListener(name, fn) { listeners.set(name, fn); },
    setTimeout(callback, ms) {
      assert.ok(ms > 0);
      deadlines.set(callback, now + ms);
      return callback;
    },
    clearTimeout(callback) { deadlines.delete(callback); },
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
  const advance = ms => {
    now += ms;
    for (const [callback, at] of deadlines) if (at <= now) {
      deadlines.delete(callback);
      callback();
    }
  };
  return { api, events, deadlines, advance, listeners, context: window.BusinessContext, expire: () => { now += 1000; } };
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

test('native admin clears protected data at the server deadline without polling', async () => {
  let calls = 0;
  const { api, advance, events, deadlines } = await fixture(async () => { calls++; return success(); });
  advance(999);
  assert.ok(api.getSession());
  assert.deepEqual(events, []);
  advance(1);
  assert.deepEqual(events, ['native-admin:access-ended']);
  assert.equal(api.getSession(), null);
  assert.equal(deadlines.size, 0);
  assert.equal(calls, 0);
});

test('replacing or closing a workbench cancels its deadline, including an already queued callback', async () => {
  const { api, advance, deadlines, events } = await fixture(success);
  const [old] = deadlines.keys();
  advance(500);
  await api.start(config);
  assert.equal(deadlines.size, 1);
  advance(500);
  old();
  assert.ok(api.getSession());
  assert.deepEqual(events, []);
  api.clear();
  assert.equal(deadlines.size, 0);
  advance(500);
  assert.deepEqual(events, []);
});

test('a cached workbench cancels the timer and rechecks expiry before showing private data', async () => {
  const { api, advance, deadlines, listeners, events } = await fixture(success);
  listeners.get('pagehide')({ persisted: true });
  assert.equal(deadlines.size, 0);
  advance(500);
  listeners.get('pageshow')({ persisted: true });
  assert.equal(deadlines.size, 1);
  listeners.get('pagehide')({ persisted: true });
  advance(500);
  assert.equal(api.getSession(), null);
  listeners.get('pageshow')({ persisted: true });
  assert.deepEqual(events, ['native-admin:access-ended']);
  assert.equal(deadlines.size, 0);
});

test('native booking editor day read uses only the selected merchant and requested calendar date',async()=>{
 let sent;
 const {api}=await fixture(async (_url,options)=>{sent=JSON.parse(options.body);return success();});
 const action='admin.booking.participants.edit-list',date='2026-12-16';
 await api.request(action,{date,business:'other-shop',surface:'member',workbenchSession:'other',idToken:'other'});
 assert.deepEqual(sent,{action,date,business,surface:'admin',workbenchSession:'1'.repeat(64)});
});

test('native booking availability failures are read errors, not uncertain writes',async()=>{
 const {api}=await fixture(async()=>{throw new TypeError('offline');});
 await assert.rejects(api.request('admin.booking.phone.slots',{bookingDate:'2026-12-22'}),{code:'NETWORK_ERROR'});
});

test('native registration keeps the request ID and distinguishes a slot conflict from unknown outcome',async()=>{
 const action='admin.booking.phone.create',requestId='PHONE-00000000-0000-4000-8000-000000000001';
 for (const status of [408,502,409]) {
  const {api}=await fixture(async(url,options)=>{
   assert.equal(new URL(url).pathname,'/functions/v1/platform-api');
   assert.deepEqual(JSON.parse(options.body),{action,business,surface:'admin',workbenchSession:'1'.repeat(64),requestId});
   return Response.json({ok:false,error:{code:'PHONE_BOOKING_CONFLICT'}},{status});
  });
  await assert.rejects(api.request(action,{business:'another-shop',surface:'member',idToken:'untrusted',requestId}),{
   code:status===409?'PHONE_BOOKING_CONFLICT':'API_RESPONSE_UNCERTAIN',
  });
 }
});

test('native registration never shows a late success after the merchant changes',async()=>{
 const {promise,resolve}=Promise.withResolvers();
 const {api,context}=await fixture(()=>promise);
 const result=api.request('admin.booking.phone.create',{requestId:'PHONE-00000000-0000-4000-8000-000000000001'});
 context.generation++;
 resolve(Response.json({ok:true,data:{bookingId:'sample-id'}}));
 await assert.rejects(result,{code:'API_RESPONSE_UNCERTAIN'});
 assert.equal(api.getSession(),null);
});

test('native booking settlement never retries or mistakes a gateway timeout for a rejected write', async () => {
  const settle = 'admin.booking.status.complete';
  for (const status of [408, 502, 503, 504, 409]) {
    let sends = 0;
    const code = 'BOOKING_CONFLICT';
    const { api } = await fixture(async () => {
      sends++;
      return Response.json({ ok: false, error: { code } }, { status });
    });
    await assert.rejects(api.request(settle, {}), { code: status === 409 ? code : 'API_RESPONSE_UNCERTAIN' });
    assert.equal(sends, 1);
  }
});

for (const [action, label, ticket] of [
  ['admin.membership-rewards', '會員獎勵', '#449'],
  ['admin.member-join-technicians', '入會設定', 'AC518'],
]) {
  test(ticket + ' ' + label + ' native settings distinguish read failure from an ambiguous write', async () => {
    const calls = [];
    const { api } = await fixture(async (_url, { body }) => {
      calls.push(JSON.parse(body));
      if (calls.length === 1) throw new Error('Synthetic network loss');
      return Response.json({ ok: false, error: { code: 'GATEWAY' } }, { status: 503 });
    });
    await assert.rejects(api.request(action + '.get', {}), { code: 'NETWORK_ERROR' });
    await assert.rejects(api.request(action + '.save', { requestId: 'qa-id', business: 'other' }),
      { code: 'API_RESPONSE_UNCERTAIN' });
    assert.equal(calls.length, 2);
    assert.equal(calls[1].business, business);
    assert.equal(calls[1].requestId, 'qa-id');
  });
}

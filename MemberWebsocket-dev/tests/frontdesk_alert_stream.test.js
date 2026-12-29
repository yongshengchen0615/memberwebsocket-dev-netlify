const { test } = require('node:test');
const assert = require('node:assert/strict');

const settle = () => new Promise(resolve => setImmediate(resolve));
const row = { kind: 'new', key: 'a'.repeat(64), customer: 'private' };
function harness() {
 let callbacks, detachCount = 0, reads = 0;
 let read = () => Promise.resolve({ complete: true, rows: [] });
 const signal = new AbortController();
 return {
  signal,
  subscribe(c) { callbacks = c; return () => { detachCount++; }; },
  snapshot() { reads++; return read(); },
  readAs(fn) { read = fn; },
  counts: () => ({ detachCount, reads }),
  ready: () => callbacks.ready(),
  change: () => callbacks.change(),
  drop: () => callbacks.closed()
 };
}
const decode = x => JSON.parse(Buffer.from(x.value).toString('utf8'));
const open = async h => {
 const { frontdeskAlertStream } = await import('../supabase/functions/_shared/frontdesk-alert-stream.mjs');
 return frontdeskAlertStream({ subscribe: h.subscribe, snapshot: h.snapshot, signal: h.signal.signal }).getReader();
};

test('AC-FD-STREAM-001: host hints trigger serialized, sanitized reads and no idle polling', async () => {
 const h = harness(), reader = await open(h);
 assert.deepEqual(h.counts(), { detachCount: 0, reads: 0 });
 const initial = reader.read();
 h.ready();
 assert.deepEqual(decode(await initial), { type: 'snapshot', alertSnapshot: { complete: true, rows: [] } });
 await settle();
 assert.equal(h.counts().reads, 1);
 let release;
 h.readAs(() => new Promise(resolve => { release = resolve; }));
 const changed = reader.read();
 h.change();
 h.change();
 h.change();
 assert.equal(h.counts().reads, 2);
 h.readAs(async () => ({ complete: true, rows: [] }));
 release({ complete: true, rows: [row] });
 assert.deepEqual(decode(await changed), { type: 'snapshot', alertSnapshot: { complete: true, rows: [{ key: row.key, kind: 'new' }] } });
 assert.deepEqual(decode(await reader.read()), { type: 'snapshot', alertSnapshot: { complete: true, rows: [] } });
 assert.equal(h.counts().reads, 3);
 await reader.cancel();
 assert.deepEqual(h.counts(), { detachCount: 1, reads: 3 });
});

test('AC-FD-STREAM-002: per-read authorization denial closes without sending data or querying again', async () => {
 const h = harness(), reader = await open(h);
 const initial = reader.read();
 h.ready();
 await initial;
 h.readAs(async () => { throw Object.assign(Error('private account details'), { status: 403 }); });
 const denied = reader.read();
 h.change();
 assert.deepEqual(decode(await denied), { type: 'revoked', status: 403 });
 assert.equal((await reader.read()).done, true);
 h.change();
 assert.deepEqual(h.counts(), { detachCount: 1, reads: 2 });
});

test('AC-FD-STREAM-003: cancellation while a read is in flight discards late data and detaches the server listener', async () => {
 const h = harness(), reader = await open(h);
 let release;
 h.readAs(() => new Promise(resolve => { release = resolve; }));
 h.ready();
 const pending = reader.read();
 h.signal.abort();
 release({ complete: true, rows: [row] });
 assert.equal((await pending).done, true);
 assert.deepEqual(h.counts(), { detachCount: 1, reads: 1 });
});

test('AC-FD-STREAM-004: broadcaster failure never becomes a successful empty queue', async () => {
 const h = harness(), reader = await open(h);
 const result = reader.read();
 h.drop();
 assert.deepEqual(decode(await result), { type: 'retry' });
 assert.equal((await reader.read()).done, true);
 assert.deepEqual(h.counts(), { detachCount: 1, reads: 0 });
});

test('AC-FD-STREAM-005: server fans out by authorized topic with bounded resources and last-reader cleanup', async () => {
 const { createFrontdeskAlertFanout } = await import('../supabase/functions/_shared/frontdesk-alert-stream.mjs');
 const a = 'frontdesk-alert:' + 'a'.repeat(64), b = 'frontdesk-alert:' + 'b'.repeat(64), c = 'frontdesk-alert:' + 'c'.repeat(64);
 const connections = new Map(), closed = [], messages = [];
 const listen = createFrontdeskAlertFanout({
  open(topic, callbacks) { connections.set(topic, callbacks); return () => closed.push(topic); },
  maxTopics: 2, maxReaders: 3,
 });
 const handler = key => ({
  ready() { messages.push(key + ':ready'); },
  change() { messages.push(key + ':change'); },
  closed() { messages.push(key + ':closed'); },
 });
 const removeA1 = listen(a, handler('A1')), removeA2 = listen(a, handler('A2'));
 const removeB = listen(b, handler('B'));
 assert.equal(connections.size, 2);
 assert.throws(() => listen(c, handler('C')), /capacity/i);
 assert.throws(() => listen('public-channel', handler('X')), /topic/i);
 connections.get(a).ready();
 connections.get(b).ready();
 connections.get(a).change();
 assert.deepEqual(messages, ['A1:ready', 'A2:ready', 'B:ready', 'A1:change', 'A2:change']);
 removeA1();
 assert.deepEqual(closed, []);
 removeA2();
 assert.deepEqual(closed, [a]);
 connections.get(a).change();
 assert.equal(messages.length, 5);
 connections.get(b).closed();
 assert.equal(messages.at(-1), 'B:closed');
 removeB();
 assert.deepEqual(closed, [a, b]);
});

test('AC-FD-STREAM-006: emit the authorized baseline before subscribing, so first new arrivals during handshake alert', async () => {
 const { frontdeskAlertResponse } = await import('../supabase/functions/_shared/frontdesk-alert-stream.mjs');
 let subscription, reads = 0;
 const response = await frontdeskAlertResponse({
  request: new Request('https://test.invalid'), headers: {},
  mode: { listen: true }, expiresAtMs: Date.now() + 60000,
  listenAlert(_topic, callbacks) { subscription = callbacks; return () => {}; },
  async read() {
   return { topic: 'frontdesk-alert:' + 'a'.repeat(64), complete: true, rows: ++reads === 1 ? [] : [row] };
  },
  async recheckIdle() {},
 });
 const reader = response.body.getReader();
 assert.equal(reads, 1);
 subscription.ready();
 assert.deepEqual(decode(await reader.read()), frameFor([]));
 assert.deepEqual(decode(await reader.read()), frameFor([{ key: row.key, kind: 'new' }]));
 await reader.cancel();
});

function frameFor(rows) {
 return { type: 'snapshot', alertSnapshot: { complete: true, rows } };
}

test('AC-FD-STREAM-007: an idle denial forwards only the expected recovery codes', async () => {
 const codes=['FRONTDESK_IDLE_EXPIRED','PORTAL_IDLE_REQUIRED','PORTAL_IDLE_REVOKED','PORTAL_IDLE_EXPIRED'];
 for(const [status,code,expected] of [...codes.map(c=>[401,c,{type:'revoked',status:401,code:c}]),[401,'UNRELATED',{type:'revoked',status:401}],[401,'PORTAL_IDLE_INVALID',{type:'revoked',status:401}],[403,'PORTAL_IDLE_EXPIRED',{type:'revoked',status:403}]]){
  const h=harness(),r=await open(h);
  h.ready();await r.read();
  h.readAs(async()=>{throw Object.assign(Error('private account details'),{status,code});});
  h.change();
  assert.deepEqual(decode(await r.read()),expected);
  assert.equal((await r.read()).done,true);
 }
});

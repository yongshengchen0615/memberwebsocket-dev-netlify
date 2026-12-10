const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const settle = () => new Promise(resolve => setImmediate(resolve));
const encoder = new TextEncoder();
const streamType = 'application/x-ndjson; charset=utf-8';
const encode = object => encoder.encode(JSON.stringify(object) + '\n');
const row = (key, kind = 'new') => ({ key: key.repeat(64), kind });
const frame = rows => ({ type: 'snapshot', alertSnapshot: { complete: true, rows } });

function fixture() {
 const window = {};
 const context = { window, AbortController, TextDecoder, JSON, Uint8Array };
 for (const name of ['tab-alert.js', 'tab-alert-connection.js'])
  vm.runInNewContext(readFileSync(path.join(__dirname, '../frontdesk', name), 'utf8'), context);
 const document = { title: '櫃檯入口', visibilityState: 'hidden' };
 const status = { hidden: true, textContent: '' };
 const controller = window.FrontdeskTabAlert.create({
  document, status, reducedMotion: () => true, schedule() {}, cancel() {},
 });
 let n = 0;
 const timers = new Map(), attempts = [], denied = [];
 const connection = window.FrontdeskTabAlertConnection.create({
  alert: controller,
  schedule(fn, delay) { timers.set(++n, { fn, delay }); return n; },
  cancel(id) { timers.delete(id); },
  open(scope, signal) {
   let writer, cancels = 0;
   const body = new ReadableStream({ start(c) { writer = c; }, cancel() { cancels++; } });
   const attempt = { scope, signal, writer, cancels: () => cancels };
   attempt.frame = value => writer.enqueue(encode(value));
   attempts.push(attempt);
   return Promise.resolve(scope === 'denied'
    ? new Response(null, { status: 403 })
    : new Response(body, { headers: { 'Content-Type': streamType } }));
  },
  onDenied: (scope, status) => denied.push([scope, status]),
 });
 return { document, status, attempts, denied, connection, timers, retry() {
  const [id, { fn, delay }] = timers.entries().next().value;
  assert.ok(delay >= 1000); timers.delete(id); fn();
 }};
}

test('AC-FD-WATCH-001: split frames, same-grant refresh, reconnect and last approval', async () => {
 const f = fixture();
 f.connection.setScope('merchant-a');
 await settle();
 const initial = f.attempts[0];
 const encoded = encode(frame([row('a')]));
 initial.writer.enqueue(encoded.slice(0, 11));
 initial.writer.enqueue(encoded.slice(11));
 await settle();
 assert.equal(f.status.hidden, true);
 initial.frame(frame([row('a'), row('b', 'modification')]));
 await settle();
 assert.equal(f.document.title, '有新預約修改待處理');
 f.connection.setScope('merchant-a');
 assert.equal(f.attempts.length, 1);
 initial.writer.close();
 await settle();
 assert.equal(f.document.title, '有新預約修改待處理');
 f.retry();
 await settle();
 f.attempts[1].frame(frame([row('a')]));
 await settle();
 assert.equal(f.status.hidden, true);
 f.connection.clear();
});

test('AC-FD-WATCH-002: switching stores cancels read; offline/403 clear and reject late data', async () => {
 const f = fixture();
 f.connection.setScope('merchant-a');
 await settle();
 f.attempts[0].frame(frame([]));
 f.attempts[0].frame(frame([row('a')]));
 await settle();
 assert.equal(f.status.hidden, false);
 f.connection.setScope('merchant-b');
 await settle();
 assert.equal(f.attempts[0].signal.aborted, true);
 assert.equal(f.attempts[0].cancels(), 1);
 assert.equal(f.status.hidden, true);
 f.connection.setOnline(false);
 assert.equal(f.attempts[1].signal.aborted, true);
 f.connection.setScope('denied');
 assert.equal(f.attempts.length, 2);
 f.connection.setOnline(true);
 await settle();
 assert.deepEqual(f.denied, [['denied', 403]]);
 assert.equal(f.timers.size, 0);
});

test('AC-FD-WATCH-003: oversized bytes and missing end-of-frame do not clear a pending alert', async () => {
 const f = fixture();
 f.connection.setScope('merchant-a');
 await settle();
 f.attempts[0].frame(frame([]));
 f.attempts[0].frame(frame([row('a')]));
 await settle();
 f.attempts[0].writer.enqueue(new Uint8Array(65537).fill(65));
 await settle();
 assert.equal(f.document.title, '有新預約待處理');
 assert.equal(f.attempts[0].cancels(), 1);
 f.retry();
 await settle();
 f.attempts[1].writer.enqueue(encode(frame([])).slice(0, -1));
 f.attempts[1].writer.close();
 await settle();
 assert.equal(f.document.title, '有新預約待處理');
 f.connection.clear();
 assert.equal(f.timers.size, 0);
});

test('AC-FD-WATCH-004: short-lived baseline-only streams cannot keep retrying indefinitely', async () => {
 const f = fixture();
 f.connection.setScope('merchant-a');
 for (let i = 0; i < 6; i++) {
  await settle();
  f.attempts[i].frame(frame([]));
  f.attempts[i].frame({ type: 'retry' });
  await settle();
  if (i < 5) f.retry();
 }
 assert.equal(f.timers.size, 0);
 assert.equal(f.attempts.length, 6);
 f.connection.resume();
 await settle();
 assert.equal(f.attempts.length, 7, 'foreground may explicitly recover when backend is available');
 f.connection.clear();
});

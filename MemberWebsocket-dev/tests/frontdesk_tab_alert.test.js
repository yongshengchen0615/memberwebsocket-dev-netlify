const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

function fixture({ hidden = false, reduced = false } = {}) {
 const source = fs.readFileSync(path.join(__dirname, '../frontdesk/tab-alert.js'), 'utf8');
 const document = { title: '櫃檯入口', visibilityState: hidden ? 'hidden' : 'visible' };
 const status = { hidden: true, textContent: '' };
 const timers = new Map();
 let n = 0;
 const window = {};
 const clock = {
  schedule(fn) { timers.set(++n, fn); return n; },
  cancel(id) { timers.delete(id); }
 };
 vm.runInNewContext(source, { window });
 const controller = window.FrontdeskTabAlert.create({
  document, status, reducedMotion: () => reduced, ...clock
 });
 const tick = () => {
  const next = timers.entries().next().value;
  assert.ok(next, 'one flash phase must be scheduled');
  timers.delete(next[0]);
  next[1]();
 };
 const visibility = value => {
  document.visibilityState = value;
  controller.syncPresentation();
 };
 controller.setScope('fixture-scope');
 const snapshot = rows => controller.accept(controller.beginRead(), { complete: true, rows });
 return { document, status, timers, tick, visibility, controller, snapshot };
}
const row = (key, kind = 'new') => ({ key, kind });

test('AC-FD-TAB-001: baseline is quiet, background arrival flashes without showing customer data', () => {
 const f = fixture({ hidden: true });
 f.snapshot([row('old')]);
 assert.equal(f.document.title, '櫃檯入口');
 assert.equal(f.status.hidden, true);
 f.snapshot([row('old'), { ...row('two'), name: 'Private customer' }]);
 assert.equal(f.document.title, '有新預約待處理');
 assert.equal(f.status.textContent, '有新預約待處理');
 assert.equal(f.timers.size, 1);
 f.tick();
 assert.equal(f.document.title, '櫃檯入口');
 f.snapshot([row('old'), row('two')]); // Duplicates must not restart the phase.
 assert.equal(f.document.title, '櫃檯入口');
 assert.equal(f.timers.size, 1);
 f.tick();
 assert.equal(f.document.title, '有新預約待處理');
});

test('AC-FD-TAB-002: viewing suspends the flash, but pending work resumes in the background', () => {
 const f = fixture();
 f.snapshot([]);
 f.snapshot([row('new'), row('edit', 'modification')]);
 assert.equal(f.document.title, '櫃檯入口');
 assert.equal(f.status.textContent, '有新預約和修改待處理');
 f.visibility('hidden');
 assert.equal(f.document.title, '有新預約和修改待處理');
 f.visibility('visible');
 assert.equal(f.document.title, '櫃檯入口');
 assert.equal(f.timers.size, 0);
 assert.equal(f.status.hidden, false);
 f.visibility('hidden');
 assert.equal(f.document.title, '有新預約和修改待處理');
 f.snapshot([row('edit', 'modification')]);
 assert.equal(f.document.title, '有新預約修改待處理');
 f.snapshot([]);
 assert.equal(f.document.title, '櫃檯入口');
 assert.equal(f.status.hidden, true);
 assert.equal(f.timers.size, 0);
});

test('AC-FD-TAB-003: reduced motion, malformed snapshots and scope reset', () => {
 const f = fixture({ hidden: true, reduced: true });
 f.snapshot([row('same')]);
 f.snapshot([row('same', 'modification')]);
 assert.equal(f.document.title, '有新預約修改待處理');
 assert.equal(f.timers.size, 0);
 for (const invalid of [null, {}, [row('same', 'unknown')], [row('same'), row('same', 'modification')]]) {
  assert.equal(f.snapshot(invalid), false);
  assert.equal(f.document.title, '有新預約修改待處理');
 }
 f.controller.reset();
 assert.equal(f.document.title, '櫃檯入口');
 assert.equal(f.status.textContent, '');
 assert.equal(f.status.hidden, true);
 f.controller.setScope('other-fixture-scope');
 f.snapshot([row('shop-b-existing')]);
 assert.equal(f.document.title, '櫃檯入口');
});

test('AC-FD-TAB-004: a late request, old scope and partial response cannot clear a current alert', () => {
 const f = fixture({ hidden: true });
 const c = f.controller;
 c.setScope('approved-session:shop-a');
 assert.equal(c.accept(c.beginRead(), { complete: true, rows: [] }), true);
 const stale = c.beginRead();
 assert.equal(c.accept(c.beginRead(), { complete: true, rows: [row('one')] }), true);
 assert.equal(c.accept(stale, { complete: true, rows: [] }), false);
 assert.equal(c.accept(c.beginRead(), { complete: false, rows: [] }), false);
 assert.equal(f.document.title, '有新預約待處理');

 const oldScope = c.beginRead();
 c.setScope('approved-session:shop-b');
 assert.equal(f.document.title, '櫃檯入口');
 assert.equal(c.accept(oldScope, { complete: true, rows: [row('one')] }), false);
 assert.equal(c.accept(c.beginRead(), { complete: true, rows: [row('old-b')] }), true);
 assert.equal(f.status.hidden, true);
 c.setScope('approved-session:shop-b');
 assert.equal(c.accept(c.beginRead(), { complete: true, rows: [row('old-b'), row('new-b')] }), true);
 assert.equal(f.status.hidden, false, 'foreground scope refresh must not quiet an arrival');

 const afterRevocation = c.beginRead();
 c.reset();
 assert.equal(f.timers.size, 0);
 assert.equal(c.beginRead(), null);
 assert.equal(c.accept(afterRevocation, { complete: true, rows: [row('new-b')] }), false);
 assert.equal(f.status.hidden, true);
});

test('AC-FD-TAB-005: another revision of a baseline pending modification alerts once', () => {
 const f=fixture({hidden:true});
 f.snapshot([row('first-edit','modification')]);
 assert.equal(f.status.hidden,true);
 f.snapshot([row('second-edit','modification')]);
 assert.equal(f.document.title,'有新預約修改待處理');
 f.tick();
 f.snapshot([row('second-edit','modification')]);
 assert.equal(f.document.title,'櫃檯入口','redelivery of the same revision does not restart flashing');
 f.snapshot([]);
 assert.equal(f.status.hidden,true);
});

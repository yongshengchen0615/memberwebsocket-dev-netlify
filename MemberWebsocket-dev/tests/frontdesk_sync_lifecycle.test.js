const { test } = require('node:test'), assert = require('node:assert/strict');
const { frontdeskSyncHarness: harness } = require('./helpers/frontdesk-sync-harness.cjs');

for (const suspended of ['hidden', 'offline']) {
  test(`AC-004 frontdesk: definitive denial while ${suspended} still clears current private access`, async () => {
    const h = harness(); h.start(); await h.tick();
    if (suspended === 'hidden') { h.document.visibilityState = 'hidden'; h.emit('visibilitychange', true); }
    else { h.navigator.onLine = false; h.emit('offline'); }
    h.probes[0].reject({ code: 'FRONTDESK_AUTH_INVALID', denied: true }); await h.tick();
    assert.equal(h.failures.length, 1);
    assert.equal(h.alertClears.length, 1, 'background denial must also clear alerts');
    assert.equal(h.stateReads.length, 1);
    assert.equal(h.stateReads[0].options.syncLineName, false);
    h.document.visibilityState = 'visible'; h.navigator.onLine = true;
    h.emit('visibilitychange', true); h.emit('online'); await h.tick(60000);
    assert.equal(h.probes.length, 1); assert.equal(h.timers.size, 0);
  });
  test(`AC-004 frontdesk: ${suspended} invalidates a pending probe and recovery reads exactly once`, async () => {
    const h = harness(); h.start(); await h.tick();
    if (suspended === 'hidden') { h.document.visibilityState = 'hidden'; h.emit('visibilitychange', true); }
    else { h.navigator.onLine = false; h.emit('offline'); }
    await h.tick(60000); assert.equal(h.probes.length, 1);
    h.document.visibilityState = 'visible'; h.navigator.onLine = true;
    for (let i = 0; i < 20; i++) { h.emit('visibilitychange', true); h.emit('online'); h.emit('focus'); }
    await h.tick();
    h.probes[0].resolve({ revision: '1' }); await h.tick();
    assert.equal(h.loads.length, 0, 'pre-suspension authority must not repaint the current view');
    assert.equal(h.probes.length, 2, 'one fresh recovery must follow the stale request');
    h.probes[1].resolve({ revision: '2' }); await h.tick(); assert.equal(h.loads.length, 1);
    await h.tick(2999); assert.equal(h.probes.length, 2);
    await h.tick(1); assert.equal(h.probes.length, 3); h.stop();
  });
}

test('AC-004 frontdesk: a replaced credential cannot be revoked by an old probe denial', async () => {
  const h = harness(); h.start(); await h.tick();
  h.context.idToken = 'replacement-staff';
  h.probes[0].reject({ code: 'FRONTDESK_AUTH_INVALID', denied: true }); await h.tick();
  assert.equal(h.failures.length, 0); h.stop();
});

test('AC-004 frontdesk: foreground event bursts share a current probe without a trailing request', async () => {
  const h = harness(); h.start(); await h.tick();
  for (let i = 0; i < 100; i++) { h.emit('online'); h.emit('focus'); h.emit('visibilitychange', true); }
  h.probes[0].resolve({ revision: '1' }); await h.tick();
  assert.equal(h.probes.length, 1); assert.equal(h.loads.length, 1); h.stop();
});

test('AC-004 frontdesk: events during a slow full refresh retain one immediate trailing probe', async () => {
  const h = harness(); h.holdLoad(); h.start(); await h.tick();
  h.probes[0].resolve({ revision: '1' }); await h.tick();
  for (let i = 0; i < 20; i++) h.emit('focus');
  await h.tick(); await h.finishLoad(); await h.tick();
  assert.equal(h.probes.length, 2); h.stop();
});

test('AC-004 frontdesk: stop clears recovery; a delayed response cannot restart synchronization', async () => {
  const h = harness(); h.start(); await h.tick();
  h.navigator.onLine = false; h.emit('offline'); h.navigator.onLine = true; h.emit('online');
  h.stop(); assert.equal(h.alertClears.length, 1); h.probes[0].resolve({ revision: '1' }); await h.tick(60000);
  assert.equal(h.loads.length, 0); assert.equal(h.probes.length, 1); assert.equal(h.timers.size, 0);
});

test('AC-004 frontdesk: denied access stops recovery and a service failure retains bounded backoff', async () => {
  const denied = harness(); denied.start(); await denied.tick();
  denied.probes[0].reject({ code: 'FRONTDESK_REVIEW_REQUIRED', denied: true }); await denied.tick(60000);
  assert.equal(denied.probes.length, 1); assert.equal(denied.failures.length, 1);
  assert.equal(denied.stateReads.length, 1); assert.equal(denied.loads.length, 0);
  const unavailable = harness(); unavailable.start(); await unavailable.tick();
  unavailable.probes[0].reject({ code: 'SERVICE_UNAVAILABLE' }); await unavailable.tick(5999);
  assert.equal(unavailable.probes.length, 1); await unavailable.tick(1); assert.equal(unavailable.probes.length, 2); unavailable.stop();
});

test('AC-FD-VIEW-GRANTS-009: a scoped change does not depend on booking revision or add requests', async () => {
  const h=harness();h.start();await h.tick();
  h.probes[0].resolve({revision:'1'});await h.tick();
  assert.equal(h.loads.length,1);
  await h.tick(3000);
  const bookingViews={allowConfirmedBookings:false,allowModificationReview:true};
  h.probes[1].resolve({revision:'1',bookingViews});await h.tick();
  assert.deepEqual(h.viewChanges,[bookingViews]);
  assert.equal(h.loads.length,1,'the regular revision refresh is not duplicated');
  assert.equal(h.probes.length,2,'the existing fallback probe is sufficient');
  h.stop();
});

test('AC510: only a revision reload blocks the picker, and stopping while it runs keeps it disabled', async () => {
  const h = harness();
  h.holdLoad();
  assert.equal(h.context.viewPicker.disabled, true);
  h.start(); await h.tick();
  assert.equal(h.context.viewPicker.disabled, false);
  h.probes[0].resolve({ revision: '1' }); await h.tick();
  assert.equal(h.context.viewPicker.disabled, true);
  h.stop(); await h.finishLoad(); await h.tick();
  assert.equal(h.context.viewPicker.disabled, true);
  assert.equal(h.probes.length, 1);
  assert.equal(h.timers.size, 0);
});

test('AC519 restores only a current authorized code draft after a successful revision read', async () => {
  for (const change of ['same', 'staff', 'session', 'stop', 'disabled']) {
    const h = harness(), field = h.document.getElementById('frontdeskCodes');
    h.holdLoad(); h.start(); await h.tick();
    field.value = '0000000001 0000000002 0000000003';
    h.probes[0].resolve({ revision: '2' }); await h.tick();
    assert.equal(field.disabled, true);
    assert.equal(field.value, '');
    if (change === 'staff') h.context.verifiedStaffId = 'other';
    if (change === 'session') h.context.idToken = 'replacement';
    if (change === 'stop') h.stop();
    if (change === 'disabled') h.document.getElementById('frontdeskCodeSearch').hidden = true;
    await h.finishLoad();
    assert.equal(field.value, change === 'same' ? '0000000001 0000000002 0000000003' : '', change);
    assert.equal(h.probes.length, 1);
    assert.equal(h.loads.length, 1);
    h.stop();
  }
});

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { webcrypto } = require('node:crypto');
const { JSDOM, VirtualConsole } = require('jsdom');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '../..');
const script = fs.readFileSync(path.join(root, 'user-tour.js'), 'utf8');
const practiceScript = fs.readFileSync(path.join(root, 'user-practice.js'), 'utf8');
const styles = fs.readFileSync(path.join(root, 'user-tour.css'), 'utf8');
const memberApp = fs.readFileSync(path.join(root, 'member/app.js'), 'utf8');
const userQa = fs.readFileSync(path.join(root, 'user-test-control.js'), 'utf8');
const scenarioGraph = require(path.join(root, 'e2e-scenario-graph.js'));
const profile = (id = 'LINE_TEST_A') => ({ lineUserId: id, profileComplete: true, membershipRequired: false });
const tick = () => new Promise((resolve) => setTimeout(resolve, 40));

async function page({ surface = 'member', saved = {}, now = '2026-09-27T15:59:00Z', missing = '', testSession = false, query = 'qaPair=integration-tour', cryptoImpl = webcrypto.subtle, virtualConsole, nativeRelease=false } = {}) {
  const html = fs.readFileSync(path.join(root, surface, 'index.html'), 'utf8');
  const suffix = query ? `?${String(query).replace(/^\?/, '')}` : '';
  const dom = new JSDOM(html, { runScripts: 'outside-only', pretendToBeVisual: true, url: `https://example.test/${surface}/${suffix}`, virtualConsole });
  const w = dom.window;
  await new Promise((resolve) => w.addEventListener('load', resolve, { once: true }));
  Object.defineProperty(w.crypto, 'subtle', { value: cryptoImpl });
  w.TextEncoder = TextEncoder;
  w.Date = class extends Date {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return new Date(now).getTime(); }
  };
  if (testSession) w.TestModeClient = { getSessionToken: () => 'test-session' };
  w.HTMLElement.prototype.scrollIntoView = function () {};
  const view = w.document.querySelector('main[data-user-tour]');
  // This harness deliberately executes only the retired presentation modules.
  // Native release cases keep the marker and exercise actual adapters elsewhere.
  if(!nativeRelease)view.removeAttribute('data-native-tutorial');
  view.classList.remove('hidden');
  if (missing) w.document.querySelector(missing)?.remove();
  for (const [key, value] of Object.entries(saved)) w.localStorage.setItem(key, value);
  w.eval(practiceScript);
  w.eval(script);
  w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
  const ready = async (id = 'LINE_TEST_A') => {
    const eventName = surface === 'member' ? 'member-profile-ready' : 'user-tour:ready';
    w.dispatchEvent(new w.CustomEvent(eventName, { detail: { surface, profile: profile(id) } }));
    const hash = Buffer.from(await webcrypto.subtle.digest('SHA-256', new TextEncoder().encode(id))).toString('hex');
    const deadline = Date.now()+3000;
    while (!w.document.getElementById('memberTourDialog').dataset.storageKey?.endsWith(hash)) {
      if(Date.now()>deadline)throw new Error('Tutorial identity initialization timed out');
      await new Promise(resolve=>setTimeout(resolve,10));
    }
    await tick();
  };
  return { dom, w, ready, dialog: w.document.getElementById('memberTourDialog') };
}

test('AC-001/002: all five member surfaces stay hidden on regular entry and open only when requested', async () => {
  for (const surface of ['member', 'points', 'event', 'calendar', 'booking']) {
    const current = await page({ surface, query: '' });
    try {
      await current.ready();
      const { w, dialog } = current;
      const overlay = w.document.getElementById('memberTourOverlay');
      const app = w.document.getElementById('app') || w.document.querySelector('.app-shell');
      const launcher = w.document.getElementById('openMemberTour');
      assert.equal(dialog.classList.contains('hidden'), true, surface + ': no automatic dialog');
      assert.equal(overlay.classList.contains('hidden'), true, surface + ': no automatic mask');
      assert.notEqual(app.inert, true, surface + ': main UI remains interactive');
      assert.equal(w.localStorage.length, 0, surface + ': no implicit tutorial state');
      assert.ok(launcher, surface + ': manual tutorial entry remains present');
      launcher.click();
      assert.equal(dialog.classList.contains('hidden'), false, surface + ': manual open');
      assert.equal(app.inert, true, surface + ': modal focus protection');
      dialog.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      assert.equal(dialog.classList.contains('hidden'), true, surface + ': manual dismiss');
      assert.notEqual(app.inert, true, surface + ': dismiss restores interaction');
      assert.equal(w.localStorage.length, 0, surface + ': dismiss leaves state unchanged');
    } finally { current.dom.window.close(); }
  }
});

test('AC-001: older tutorial completion and skip state never forces a normal visit open', async () => {
  const hash = Buffer.from(await webcrypto.subtle.digest('SHA-256', new TextEncoder().encode('LINE_TEST_A'))).toString('hex');
  const key = `user-tour:booking:${hash}`;
  for (const persisted of [
    { version: 1, outcome: 'complete', completedAt: '2026-09-27T15:59:00Z' },
    { version: 1, outcome: 'skip', completedAt: '2026-09-27T15:59:00Z' },
    { version: 2, disabled: true, outcome: 'skip', source: 'explicit', skippedAt: '2026-09-27T15:59:00Z' }
  ]) {
    const current = await page({ surface: 'booking', query: '', saved: { [key]: JSON.stringify(persisted) } });
    try {
      await current.ready();
      assert.equal(current.dialog.classList.contains('hidden'), true);
      assert.notEqual((current.w.document.getElementById('app') || current.w.document.querySelector('.app-shell')).inert, true);
      current.w.document.getElementById('openMemberTour').click();
      assert.equal(current.dialog.classList.contains('hidden'), false);
      current.w.document.getElementById('memberTourDismiss').click();
      assert.equal(current.w.localStorage.getItem(key), JSON.stringify(persisted));
    } finally { current.dom.window.close(); }
  }
});

test('AC-001: incomplete profile also remains quiet until explicitly requested', async () => {
  const current = await page({ surface: 'member', query: '' });
  try {
    const { w, dialog } = current;
    w.document.querySelector('main[data-user-tour]').classList.add('hidden');
    w.document.getElementById('profileSetupView').classList.remove('hidden');
    w.dispatchEvent(new w.CustomEvent('member-profile-ready', {
      detail: { profile: { lineUserId: 'LINE_TEST_A', profileComplete: false, membershipRequired: true } }
    }));
    await tick();
    assert.equal(dialog.classList.contains('hidden'), true);
    assert.notEqual(w.document.getElementById('app').inert, true);
  } finally { current.dom.window.close(); }
});

test('permanent opt-out survives another day and manual replay, isolated by member', async () => {
 const first=await page();await first.ready();assert.equal(first.dialog.classList.contains('hidden'),false);
 assert.equal(first.w.document.getElementById('memberTourSkip').textContent,'不再顯示');
 first.w.document.getElementById('memberTourSkip').click();assert.equal(first.w.document.getElementById('app').inert,false);
 const saved=Object.fromEntries(Object.entries(first.w.localStorage));assert.equal(JSON.parse(Object.values(saved)[0]).disabled,true);first.dom.window.close();
 const tomorrow=await page({saved,now:'2026-10-03T16:00:00Z'});await tomorrow.ready();assert.equal(tomorrow.dialog.classList.contains('hidden'),true);
 tomorrow.w.document.getElementById('openMemberTour').click();assert.equal(tomorrow.dialog.classList.contains('hidden'),false);
 completePractice(tomorrow);
 assert.equal(JSON.parse(Object.values(Object.fromEntries(Object.entries(tomorrow.w.localStorage)))[0]).disabled,true);
 await tomorrow.ready('LINE_TEST_B');assert.equal(tomorrow.dialog.classList.contains('hidden'),false);
 tomorrow.dialog.dispatchEvent(new tomorrow.w.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));assert.equal(tomorrow.w.document.getElementById('app').inert,false);tomorrow.dom.window.close();
});

test('paired QA auto-start preserves legacy tour migration fixtures', async () => {
  const hash = Buffer.from(await webcrypto.subtle.digest('SHA-256', new TextEncoder().encode('LINE_TEST_A'))).toString('hex');
  const key = `member-tour:${hash}`;
  const completed = await page({ saved: { [key]: JSON.stringify({ version: 1, outcome: 'complete', completedAt: '2026-09-27T15:59:00Z' }) } });
  await completed.ready();
  assert.equal(completed.dialog.classList.contains('hidden'), false);
  completed.dom.window.close();

  const ambiguousOldSkip = { [key]: JSON.stringify({ version: 1, outcome: 'skip', completedAt: '2026-09-27T15:59:00Z' }) };
  const legacy = await page({ saved: ambiguousOldSkip });
  await legacy.ready();
  assert.equal(legacy.dialog.classList.contains('hidden'), false);
  legacy.dom.window.close();

  const explicitSkip = { [key]: JSON.stringify({ outcome: 'skip', source: 'explicit', skippedAt: '2026-09-27T15:59:00Z' }) };
  const today = await page({ saved: explicitSkip });
  await today.ready();
  assert.equal(today.dialog.classList.contains('hidden'), false, 'paired QA bypasses legacy daily skip');
  today.dom.window.close();

  const tomorrow = await page({ saved: explicitSkip, now: '2026-09-27T16:00:00Z' });
  await tomorrow.ready();
  assert.equal(tomorrow.dialog.classList.contains('hidden'), false);
  tomorrow.dom.window.close();
});

test('late identity digest cannot open a departed or detached tutorial page',async()=>{
  for(const detached of [false,true]) {
    let release;
    const cryptoImpl={digest(...args){const actual=webcrypto.subtle.digest(...args);return new Promise(resolve=>{release=async()=>resolve(await actual);});}};
    const current=await page({cryptoImpl});const {w,dialog}=current;
    w.dispatchEvent(new w.CustomEvent('member-profile-ready',{detail:{profile:profile()}}));
    assert.equal(typeof release,'function');
    if(detached)w.close();else w.dispatchEvent(new w.PageTransitionEvent('pagehide'));
    await release();await tick();
    assert.equal(dialog.classList.contains('hidden'),true);
    assert.equal(dialog.dataset.storageKey,undefined);
    if(!detached) {assert.notEqual(w.document.getElementById('app').inert,true);w.close();}
  }
});

test('spotlight dims only outside the selected UI and moves the dialog away from its target', async () => {
  assert.match(styles, /\.member-tour-overlay\s*\{[^}]*background:\s*transparent/);
  assert.match(styles, /\.member-tour-mask\s*\{[^}]*background:\s*var\(--theme-overlay,\s*rgba\(7,\s*18,\s*14,\s*\.48\)\)/);
  assert.doesNotMatch(styles, /200vmax/);
  assert.match(styles, /#memberTourSkip[^{]*\{[^}]*background:\s*transparent/);
  const { dom, w, ready, dialog } = await page();
  const target = w.document.getElementById('memberPass');
  let top = 600;
  target.getBoundingClientRect = () => ({ left: 700, right: 900, top, bottom: top + 100 });
  dialog.getBoundingClientRect = () => ({ left: 614, right: 1004, height: 280 });
  await ready();
  for (let attempt = 0; attempt < 8 && !dialog.classList.contains('member-tour-dialog-top'); attempt += 1) await tick();
  assert.equal(dialog.classList.contains('member-tour-dialog-top'), true);
  assert.equal(w.document.getElementById('memberTourFocus').style.left, '695px');
  const masks = Object.fromEntries(
    Array.from(w.document.querySelectorAll('[data-member-tour-mask]'))
      .map((mask) => [mask.dataset.memberTourMask, mask])
  );
  assert.deepEqual(Object.keys(masks).sort(), ['bottom', 'left', 'right', 'top']);
  assert.equal(masks.top.style.height, '585px');
  assert.equal(masks.bottom.style.top, '715px');
  assert.equal(masks.left.style.width, '685px');
  assert.equal(masks.left.style.height, '130px');
  assert.equal(masks.right.style.left, '915px');
  assert.equal(masks.right.style.height, '130px');
  top = 60;
  w.dispatchEvent(new w.Event('scroll'));
  await tick();
  assert.equal(dialog.classList.contains('member-tour-dialog-top'), false);
  assert.equal(masks.top.style.height, '45px');
  assert.equal(masks.bottom.style.top, '175px');
  dom.window.close();
});

test('tour advances when its current anchor disappears and releases the page if no anchors remain', async () => {
  const { dom, w, ready, dialog } = await page();
  try {
    await ready();
    w.document.querySelector('#memberPass').remove();
    await tick();
    assert.match(dialog.textContent, /查看升等進度/);
    for (const selector of ['#membershipProgress', '.profile-details']) {
      w.document.querySelector(selector)?.remove();
    }
    await tick();
    assert.equal(dialog.classList.contains('hidden'), true);
    assert.equal(w.document.getElementById('app').inert, false);
    assert.equal(w.localStorage.length, 0);
  } finally { dom.window.close(); }
});

test('tour restores interaction when its view becomes hidden during a realtime refresh', async () => {
  const { dom, w, ready, dialog } = await page();
  try {
    await ready();
    w.document.querySelector('main[data-user-tour]').classList.add('hidden');
    await tick();
    assert.equal(dialog.classList.contains('hidden'), true);
    assert.equal(w.document.getElementById('app').inert, false);
  } finally { dom.window.close(); }
});

test('tour batches scroll geometry and cancels pending layout work on close/pagehide', async () => {
  const { dom, w, ready, dialog } = await page();
  try {
    await ready();
    const callbacks = new Map();
    let frames = 0;
    w.requestAnimationFrame = (callback) => { callbacks.set(++frames, callback); return frames; };
    w.cancelAnimationFrame = (id) => callbacks.delete(id);
    for (let index = 0; index < 20; index++) w.dispatchEvent(new w.Event('scroll'));
    assert.equal(callbacks.size, 1);
    w.dispatchEvent(new w.PageTransitionEvent('pagehide'));
    assert.equal(callbacks.size, 0);
    assert.equal(dialog.classList.contains('hidden'), true);
    assert.equal(w.document.getElementById('app').inert, false);
    assert.equal(w.localStorage.length, 0);
  } finally { dom.window.close(); }
});

test('account isolation, missing anchor, keyboard escape and focus return', async () => {
  const { dom, w, ready, dialog } = await page({ missing: '#membershipProgress' });
  await ready();
  w.document.getElementById('memberTourNext').click();
  assert.match(dialog.textContent, /確認個人資料/);
  w.document.getElementById('memberTourOverlay').click();
  assert.equal(dialog.classList.contains('hidden'), false);
  assert.equal(w.localStorage.length, 0);
  const escape = new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  dialog.dispatchEvent(escape);
  assert.equal(dialog.classList.contains('hidden'), true);
  assert.equal(w.localStorage.length, 0);
  assert.equal(w.document.activeElement.id, 'openMemberTour');
  await ready('LINE_TEST_B');
  assert.equal(dialog.classList.contains('hidden'), false);
  assert.equal(Object.keys(w.localStorage).length, 0);
  const backwardsTab = new w.KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true });
  dialog.dispatchEvent(backwardsTab);
  assert.equal(w.document.activeElement.id, 'memberTourNext');
  w.document.getElementById('memberTourSkip').click();
  assert.equal(Object.keys(w.localStorage).length, 1);
  dom.window.close();
});

test('tour keeps waiting until the member view becomes visible, even after a slow login transition', async () => {
  const { dom, w, ready, dialog } = await page();
  w.document.querySelector('main[data-user-tour]').classList.add('hidden');
  await ready();
  await new Promise((resolve) => setTimeout(resolve, 700));
  assert.equal(dialog.classList.contains('hidden'), true);
  w.document.querySelector('main[data-user-tour]').classList.remove('hidden');
  await tick();
  assert.equal(dialog.classList.contains('hidden'), false);
  dom.window.close();
});

test('member onboarding tour starts before profile completion and hands off to the member-card tour', async () => {
  const current = await page({ surface: 'member' });
  const { w, dialog } = current;
  const memberView = w.document.querySelector('main[data-user-tour]');
  const setupView = w.document.getElementById('profileSetupView');

  memberView.classList.add('hidden');
  setupView.classList.remove('hidden');
  w.dispatchEvent(new w.CustomEvent('member-profile-ready', {
    detail: { profile: { lineUserId: 'LINE_TEST_A', profileComplete: false, membershipRequired: true } }
  }));
  await tick();

  assert.equal(dialog.classList.contains('hidden'), false);
  assert.match(dialog.textContent, /先完成會員資料/);
  assert.equal(w.document.getElementById('memberTourProgress').textContent, '使用教學 1 / 7');
  w.document.getElementById('memberTourNext').click();
  assert.match(dialog.textContent, /填寫姓氏/);
  w.document.getElementById('memberTourSkip').click();

  const setupKeys = Object.keys(w.localStorage);
  assert.equal(setupKeys.length, 1);
  assert.match(setupKeys[0], /^member-setup-tour:/);

  setupView.classList.add('hidden');
  memberView.classList.remove('hidden');
  w.dispatchEvent(new w.CustomEvent('member-profile-ready', {
    detail: { profile: profile('LINE_TEST_A') }
  }));
  await tick();

  assert.equal(dialog.classList.contains('hidden'), false);
  assert.match(dialog.textContent, /這是你的會員卡/);
  assert.equal(Object.keys(w.localStorage).length, 1, 'setup daily skip must not suppress the member-card tour');
  current.dom.window.close();
});

test('test-account onboarding uses the same server-resolved member identity as real accounts', async () => {
  const current = await page({ surface: 'member', testSession: true });
  const { w, dialog } = current;
  w.document.querySelector('main[data-user-tour]').classList.add('hidden');
  w.document.getElementById('profileSetupView').classList.remove('hidden');

  w.dispatchEvent(new w.CustomEvent('member-profile-ready', {
    detail: { profile: { lineUserId: 'LINE_TEST_A', profileComplete: false, membershipRequired: true } }
  }));
  await tick();

  assert.equal(dialog.classList.contains('hidden'), false);
  assert.match(dialog.textContent, /先完成會員資料/);
  w.document.getElementById('memberTourSkip').click();
  const keys = Object.keys(w.localStorage);
  assert.equal(keys.length, 1);
  assert.match(keys[0], /^member-setup-tour:/);
  assert.doesNotMatch(keys[0], /LINE_TEST_A|test-session/);
  current.dom.window.close();
});

test('member app announces tour readiness after setup and member views are shown', () => {
  assert.match(memberApp, /showStartupView\('profileSetup'\);\s*announceTourReady\(state\.profile\);\s*return;/);
  assert.match(memberApp, /showStartupView\('member'\);\s*announceTourReady\(state\.profile\);/);
  assert.match(memberApp, /renderProfile\(profile\);\s*setView\('member'\);\s*announceTourReady\(profile\);/);
  assert.match(memberApp, /function showStartupView\(view\) \{\s*setView\(view\);/);
  const renderProfileBody = memberApp.match(/function renderProfile\(profile\) \{([\s\S]*?)\n  \}/)?.[1] || '';
  assert.doesNotMatch(renderProfileBody, /member-profile-ready/);
});

test('refresh during the tour restarts safely, and absent anchors leave the page usable', async () => {
  const first = await page();
  await first.ready();
  first.w.document.getElementById('memberTourNext').click();
  assert.equal(first.w.localStorage.length, 0);
  first.dom.window.close();

  const refreshed = await page();
  await refreshed.ready();
  assert.match(refreshed.dialog.textContent, /這是你的會員卡/);
  refreshed.dom.window.close();

  const noAnchors = await page();
  for (const selector of ['#memberPass', '#membershipProgress', '.profile-details']) {
    noAnchors.w.document.querySelector(selector).remove();
  }
  await noAnchors.ready();
  assert.equal(noAnchors.dialog.classList.contains('hidden'), true);
  assert.notEqual(noAnchors.w.document.getElementById('app').inert, true);
  assert.equal(noAnchors.w.localStorage.length, 0);
  noAnchors.dom.window.close();
});

test('R2 auto-open observer cannot touch an already-closed member document', async () => {
  const errors=[], virtualConsole=new VirtualConsole();
  virtualConsole.on('jsdomError',error=>errors.push(error));
  const current=await page({virtualConsole});
  for(const selector of ['#memberPass','#membershipProgress','.profile-details'])current.w.document.querySelector(selector).remove();
  await current.ready();
  assert.equal(current.dialog.classList.contains('hidden'),true);
  current.dom.window.close();
  await tick();
  assert.deepEqual(errors.map(error=>error.message),[]);
});

test('every member client has a permanent opt-out and manual replay button', async () => {
  let saved = {};
  const titles = {
    member: '這是你的會員卡',
    points: '查看本月階級優惠',
    event: '查看本月階級優惠',
    calendar: '查看本月階級優惠',
    booking: '查看本月階級優惠',
  };
  for (const surface of Object.keys(titles)) {
    const current = await page({ surface, saved });
    await current.ready();
    assert.equal(current.dialog.classList.contains('hidden'), false, surface);
    assert.match(current.dialog.textContent, new RegExp(titles[surface]));
    assert.equal(current.w.document.getElementById('memberTourSkip').textContent, '不再顯示');
    assert.equal(current.w.document.getElementById('openMemberTour').getAttribute('aria-controls'), 'memberTourDialog');
    current.w.document.getElementById('memberTourSkip').click();
    assert.equal(current.dialog.classList.contains('hidden'), true);
    current.w.document.getElementById('openMemberTour').click();
    assert.equal(current.dialog.classList.contains('hidden'), false, `${surface} replay`);
    current.w.document.getElementById('memberTourSkip').click();
    saved = Object.fromEntries(Object.entries(current.w.localStorage));
    current.dom.window.close();
  }
  assert.equal(Object.keys(saved).length, 5);
  const sameDay = await page({ surface: 'booking', saved });
  await sameDay.ready();
  assert.equal(sameDay.dialog.classList.contains('hidden'), true);
  sameDay.dom.window.close();
  const nextDay = await page({ surface: 'booking', saved, now: '2026-09-27T16:00:00Z' });
  await nextDay.ready();
  assert.equal(nextDay.dialog.classList.contains('hidden'), true);
  nextDay.dom.window.close();
});

test('empty event data skips absent ticket targets, and an existing dialog is not covered', async () => {
  const current = await page({ surface: 'event' });
  current.w.document.getElementById('emptyView').classList.remove('hidden');
  await current.ready();
  current.w.document.getElementById('memberTourNext').click();
  current.w.document.getElementById('memberTourNext').click();
  assert.match(current.dialog.textContent, /尚無開放活動/);
  assert.equal(current.w.document.getElementById('memberTourProgress').textContent, '使用教學 3 / 3');
  current.w.document.getElementById('memberTourSkip').click();
  current.dom.window.close();

  const blocked = await page({ surface: 'event' });
  blocked.w.document.getElementById('ticketModal').classList.remove('hidden');
  await blocked.ready();
  assert.equal(blocked.dialog.classList.contains('hidden'), true);
  blocked.w.document.getElementById('ticketModal').classList.add('hidden');
  await tick();
  assert.equal(blocked.dialog.classList.contains('hidden'), false);
  blocked.dom.window.close();
});

test('test accounts auto-start the same tutorial as real members', async () => {
  const current = await page({ surface: 'booking', testSession: true });
  await current.ready();
  assert.equal(current.dialog.classList.contains('hidden'), false);
  assert.match(current.dialog.textContent, /查看本月階級優惠/);
  current.dom.window.close();
});

test('paired E2E always receives the tutorial so the runner can validate and dismiss it without persisting a skip', async () => {
  const hash = Buffer.from(await webcrypto.subtle.digest('SHA-256', new TextEncoder().encode('LINE_TEST_A'))).toString('hex');
  const key = `user-tour:booking:${hash}`;
  const current = await page({
    surface: 'booking',
    testSession: true,
    query: 'qaPair=run-1&e2eParticipant=1',
    saved: {
      [key]: JSON.stringify({ outcome: 'skip', source: 'explicit', skippedAt: '2026-09-27T15:59:00Z' })
    }
  });
  await current.ready();
  assert.equal(current.dialog.classList.contains('hidden'), false);
  current.dialog.dispatchEvent(new current.w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  await tick();
  assert.equal(current.dialog.classList.contains('hidden'), true);
  assert.equal(JSON.parse(current.w.localStorage.getItem(key)).source, 'explicit');
  current.dom.window.close();
});

test('paired E2E tutorial stays functional when a hidden tab stops animation frames', async () => {
  const current = await page({
    surface: 'event',
    testSession: true,
    query: 'qaPair=hidden-tab&e2eParticipant=1'
  });
  const { w, dialog } = current;
  Object.defineProperty(w.document, 'visibilityState', { configurable: true, value: 'hidden' });
  w.requestAnimationFrame = () => 1;
  w.cancelAnimationFrame = () => {};
  w.HTMLElement.prototype.getBoundingClientRect = function () {
    return this.id === 'memberTourDialog'
      ? { left: 10, right: 400, top: 600, bottom: 880, width: 390, height: 280 }
      : { left: 100, right: 300, top: 160, bottom: 240, width: 200, height: 80 };
  };

  await current.ready();
  assert.equal(dialog.classList.contains('hidden'), false, 'auto-start must not depend on requestAnimationFrame');
  const focus = w.document.getElementById('memberTourFocus');
  assert.equal(focus.classList.contains('hidden'), false, 'spotlight geometry must be available without requestAnimationFrame');
  assert.equal(focus.style.left, '95px');
  assert.equal(focus.style.width, '210px');

  dialog.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  assert.equal(w.document.getElementById('app').inert, false);
  current.dom.window.close();
});

test('the unified E2E runner completes the tutorial journey on all five client surfaces and restores daily state', async () => {
  const hash = Buffer.from(await webcrypto.subtle.digest('SHA-256', new TextEncoder().encode('LINE_TEST_A'))).toString('hex');
  const priorSkip = { [`user-tour:booking:${hash}`]: JSON.stringify({ outcome: 'skip', source: 'explicit', skippedAt: '2026-09-27T15:59:00Z' }) };
  const fixtures = ['member', 'points', 'event', 'calendar', 'booking'].map((surface) => ({ surface, saved: {} }));
  fixtures.push({ surface: 'booking', saved: priorSkip });
  fixtures.push({surface:'booking',saved:{},asyncSnapshot:true});
  for (const { surface, saved, asyncSnapshot=false } of fixtures) {
    const current = await page({ surface, saved, query: 'qaPair=tour-e2e' });
    const { w, dialog } = current;
    w.history.replaceState(null, '', `https://example.test/MemberWebsocket-dev/${surface}/?qaPair=tour-e2e`);
    const style = w.document.createElement('style');
    style.textContent = '.member-tour-overlay { background: transparent; } .member-tour-mask { background: rgba(7, 18, 14, .48); }';
    w.document.head.append(style);
    w.HTMLElement.prototype.getBoundingClientRect = function () {
      return this.id === 'memberTourDialog'
        ? { left: 10, right: 400, top: 600, bottom: 880, width: 390, height: 280 }
        : { left: 100, right: 300, top: 160, bottom: 240, width: 200, height: 80 };
    };
    w.MemberE2EScenarioGraph = scenarioGraph;
    const exposed = userQa.replace(/\}\)\(\);\s*$/, 'globalThis.__tourQa = { tourAutoStartCase, tourJourneyCase, buildCases };})();');
    assert.notEqual(exposed, userQa);
    w.eval(exposed);
    for (const suite of ['quick', 'full']) {
      const keys = Array.from(w.__tourQa.buildCases(suite), ({ key }) => key);
      assert.ok(keys.indexOf('COMMON_TOUR_AUTOSTART') >= 0, `${surface} ${suite}`);
      assert.ok(keys.indexOf('COMMON_TOUR_AUTOSTART') < keys.indexOf('COMMON_TOUR_JOURNEY'), `${surface} ${suite}`);
      assert.ok(keys.indexOf('COMMON_TOUR_JOURNEY') < keys.indexOf('COMMON_CONFIG'), `${surface} ${suite}`);
    }
    await current.ready();
    let snapshotReads=0;
    if(asyncSnapshot){const toggle=w.document.getElementById('bookingAccessibleToggle');toggle.hidden=false;toggle.disabled=false;toggle.classList.remove('hidden');w.BookingReceipts={getPracticeSnapshotLocationPolicy:()=>{snapshotReads++;return new Promise(resolve=>w.setTimeout(()=>resolve(true),15));}};}
    const auto = await w.__tourQa.tourAutoStartCase();
    assert.equal(auto.status, 'passed', `${surface}: ${auto.message}`);
    assert.equal(dialog.classList.contains('hidden'), true);
    const foreignKey = surface === 'member' ? 'member-tour:other-participant' : `user-tour:${surface}:other-participant`;
    w.localStorage.setItem(foreignKey,'before-concurrent-write');
    w.document.getElementById('memberTourSkip').addEventListener('click',()=>w.localStorage.setItem(foreignKey,'concurrent-write'));
    const journey = await w.__tourQa.tourJourneyCase();
    assert.equal(journey.status, 'passed', `${surface}: ${journey.message}`);
    if(asyncSnapshot){assert.equal(snapshotReads,2,'policy loaded on first practice and replay');assert.ok(journey.actual.steps.some(step=>step==='booking-snapshot-location'||step.id==='booking-snapshot-location'));}
    assert.ok(journey.actual.steps.length >= 2, surface);
    assert.equal(journey.actual.stateRestored, true, surface);
    assert.equal(w.localStorage.getItem(foreignKey),'concurrent-write',surface+' must preserve another participant state');
    w.localStorage.removeItem(foreignKey);
    assert.deepEqual(Object.fromEntries(Object.entries(w.localStorage)), saved, surface);
    current.dom.window.close();
  }
});

test('registration and renewed terms each expose a manual tutorial, without submitting a form',async()=>{
 for (const scenario of [{view:'profileSetupView',profile:{lineUserId:'LINE_TEST_A',profileComplete:false,membershipRequired:true}},{view:'termsRenewView',profile:profile()}]) {
  const current=await page({query:''});
  const {w,dialog}=current;const doc=w.document;
  try {
   doc.getElementById('memberView').classList.add('hidden');
   const view=doc.getElementById(scenario.view);view.classList.remove('hidden');
   let submits=0;view.addEventListener('submit',e=>{submits++;e.preventDefault()});
   w.dispatchEvent(new w.CustomEvent('member-profile-ready',{detail:{profile:scenario.profile}}));await tick();
   const launch=view.querySelector('[data-user-tour-open]');assert.ok(launch,scenario.view+' manual entry');
   assert.equal(dialog.classList.contains('hidden'),true);
   launch.click();assert.equal(dialog.classList.contains('hidden'),false);
   doc.getElementById('memberTourDismiss').click();
   assert.equal(doc.activeElement,launch);assert.equal(submits,0);
  }finally{current.dom.window.close()}
 }
});

test('same member switching merchants never keeps the earlier tutorial or opt-out key',async()=>{
 const current=await page({query:''});const {w,dialog}=current;const doc=w.document;
 let slug='alpha',generation=1;w.BusinessContext={get slug(){return slug},get generation(){return generation}};
 const ready=async()=>{
  const hash=Buffer.from(await webcrypto.subtle.digest('SHA-256',new TextEncoder().encode(`${slug}\u0000LINE_TEST_A`))).toString('hex');
  w.dispatchEvent(new w.CustomEvent('member-profile-ready',{detail:{profile:profile()}}));
  const deadline=Date.now()+3000;while(!dialog.dataset.storageKey?.endsWith(hash)){assert.ok(Date.now()<deadline,'merchant-specific digest ready');await tick()}
 };
 try{
  await ready();const first=dialog.dataset.storageKey;assert.ok(first);
  doc.getElementById('openMemberTour').click();doc.getElementById('memberTourSkip').click();assert.ok(w.localStorage.getItem(first));
  doc.getElementById('openMemberTour').click();assert.equal(dialog.classList.contains('hidden'),false);
  slug='beta';generation++;await ready();assert.equal(dialog.classList.contains('hidden'),true);
  const second=dialog.dataset.storageKey;assert.ok(second);assert.notEqual(second,first);assert.equal(w.localStorage.getItem(second),null);
  assert.doesNotMatch(second,/beta|LINE_TEST_A/);
  doc.getElementById('openMemberTour').click();assert.equal(dialog.classList.contains('hidden'),false);
 }finally{current.dom.window.close()}
});

test('feature-gated anchors are omitted and a grant change closes the active tutorial',async()=>{
 const current=await page({surface:'member',query:''});const {w,dialog}=current;const doc=w.document;
 try{
  await current.ready();const tier=doc.getElementById('membershipProgress');tier.removeAttribute('hidden');tier.dataset.memberAllowed='false';
  doc.getElementById('openMemberTour').click();assert.ok(!completePractice(current).includes('tier-progress'));doc.getElementById('openMemberTour').click();
  w.dispatchEvent(new w.CustomEvent('business:features-changed',{detail:{features:{membership:false}}}));
  assert.equal(dialog.classList.contains('hidden'),true);assert.equal(doc.getElementById('app').inert,false);
  assert.equal(w.localStorage.length,0);
 }finally{current.dom.window.close()}
});

test('tutorial follows a reduced visual viewport without forcing the document to scroll',async()=>{
 const current=await page({query:''});const {w,dialog}=current;const doc=w.document;
 try{
  await current.ready();const viewport=new w.EventTarget();Object.assign(viewport,{width:320,height:330,offsetLeft:0,offsetTop:24});
  Object.defineProperty(w,'visualViewport',{value:viewport,configurable:true});
  let forced=0;w.HTMLElement.prototype.scrollIntoView=()=>{forced++};
  dialog.getBoundingClientRect=()=>({width:280,height:220,left:0,right:280});
  doc.getElementById('openMemberTour').click();
  assert.ok(Number.parseFloat(dialog.style.top)>=24);assert.ok(Number.parseFloat(dialog.style.top)+220<=354);
  Object.assign(viewport,{height:290,offsetTop:40});w.dispatchEvent(new w.Event('resize'));await tick();
  assert.ok(Number.parseFloat(dialog.style.top)>=40);assert.ok(Number.parseFloat(dialog.style.top)+220<=330);assert.equal(forced,0);
  doc.getElementById('memberTourDismiss').click();
 }finally{current.dom.window.close()}
});


function completePractice(current,inspect=()=>{}){
 const {w,dialog}=current,d=w.document,panel=d.getElementById('memberPractice'),visited=[];
 for(let count=0;count<110&&!dialog.classList.contains('hidden');count++){
  const id=panel.dataset.step;assert.ok(id);if(visited.at(-1)!==id)visited.push(id);inspect(id,panel);
  for(const disclosure of panel.querySelectorAll('details'))disclosure.open=true;
  if(panel.querySelector('[data-field="otp"]'))panel.querySelector('.member-practice-body > button').click();
  for(const field of panel.querySelectorAll('[data-field]')){
    if(field.querySelector('[data-birthday-open]')){
      field.querySelector('[data-birthday-open]').click();
      for(const [part,value] of [['year','1990'],['month','06'],['day','15']]){const sel=field.querySelector('[data-date-part="'+part+'"]');sel.value=value;sel.dispatchEvent(new w.Event('change',{bubbles:true}));}
      field.querySelector('[data-birthday-confirm]').click();continue;
    }
    const input=field.querySelector('input');
    if(input){if(input.type==='checkbox')input.checked=true;else input.value={surname:'王',birthday:'1990-06-15',phone:'0912000000',reason:'練習確認修改',friendCode:'DEMO-002',amount:'2',otp:'123456',note:'練習'}[field.dataset.field]||'sample';input.dispatchEvent(new w.Event('input',{bubbles:true}));}
    else if(field.querySelector('select')){const sel=field.querySelector('select');sel.selectedIndex=1;sel.dispatchEvent(new w.Event('change',{bubbles:true}));}
    else field.querySelector('button:not([hidden]):not(:disabled)')?.click();
  }
  panel.querySelector('.member-practice-actions button:last-child').click();
 }
 assert.equal(dialog.classList.contains('hidden'),true,'journey must finish');return visited;
}
test('R2 all five pages open directly, complete locally, preserve drafts and never invoke real controls or APIs',async()=>{
 for(const surface of ['member','points','event','calendar','booking']){
  const current=await page({surface,query:''});const {w,dialog}=current,d=w.document;
  try{
   await current.ready();const app=d.getElementById('app')||d.querySelector('.app-shell');let writes=0;
   w.fetch=()=>{writes++;throw Error('network forbidden');};w.liff={sendMessages(){writes++;},shareTargetPicker(){writes++;}};
   Object.defineProperty(w.navigator,'mediaDevices',{value:{getUserMedia(){writes++;}}});Object.defineProperty(w.navigator,'geolocation',{value:{getCurrentPosition(){writes++;}}});
   app.addEventListener('submit',e=>{writes++;e.preventDefault();});app.addEventListener('click',e=>{if(e.target.id!=='openMemberTour')writes++;});
   const draft=d.querySelector('input:not([type=hidden]),textarea');if(draft)draft.value='draft';const original=draft?.value;
   const realButton=d.createElement('button');realButton.type='button';app.append(realButton);const realForm=d.createElement('form');app.append(realForm);
   d.getElementById('openMemberTour').click();assert.equal(dialog.getAttribute('role'),'dialog');assert.equal(app.inert,true);assert.equal(d.querySelector('#memberTourTopics'),null);assert.equal(dialog.querySelector('a[href]'),null);
   realButton.click();realForm.dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));
   assert.ok(completePractice(current).length>=3);assert.equal(writes,0,surface);assert.equal(draft?.value,original);assert.equal(app.inert,false);assert.equal(d.activeElement.id,'openMemberTour');assert.equal(w.localStorage.length,0);
   realButton.click();assert.equal(writes,1);
  }finally{current.dom.window.close();}
 }
});
test('R2 signup/reconsent requires synthetic data, confirmed birthday, correct OTP and explicit terms; no real forms',async()=>{
 for(const scenario of [{view:'profileSetupView',profile:{lineUserId:'LINE_TEST_A',profileComplete:false,membershipRequired:true}},{view:'termsRenewView',profile:profile()}]){
  const current=await page({query:''});const {w,dialog}=current,d=w.document;
  try{
   d.getElementById('memberView').classList.add('hidden');const view=d.getElementById(scenario.view);view.classList.remove('hidden');d.getElementById('profilePhoneVerification').classList.remove('hidden');
   let writes=0;view.addEventListener('submit',e=>{writes++;e.preventDefault();});w.fetch=()=>writes++;
   w.dispatchEvent(new w.CustomEvent('member-profile-ready',{detail:{profile:scenario.profile}}));await tick();
   const launch=view.querySelector('[data-user-tour-open]');launch.click();const panel=d.getElementById('memberPractice'),first=panel.dataset.step;
   panel.querySelector('.member-practice-actions button:last-child').click();assert.equal(panel.dataset.step,first);
   const visited=completePractice(current,(id,p)=>{
    if(id==='setup-profile'){const launch=p.querySelector('[data-birthday-open]');launch.click();const confirm=p.querySelector('[data-birthday-confirm]');assert.equal(confirm.disabled,true);p.querySelector('.member-practice-actions button:last-child').click();assert.equal(p.dataset.step,id);
      for(const [part,value] of [['year','2024'],['month','02']]){const sel=p.querySelector('[data-date-part="'+part+'"]');sel.value=value;sel.dispatchEvent(new w.Event('change',{bubbles:true}));}
      const day=p.querySelector('[data-date-part="day"]');assert.equal([...day.options].some(o=>o.value==='30'),false);day.value='29';day.dispatchEvent(new w.Event('change',{bubbles:true}));assert.equal(confirm.disabled,false);confirm.click();assert.equal(launch.textContent,'2024-02-29');launch.click();p.querySelector('[data-practice-birthday-picker] button:last-child').click();assert.equal(launch.textContent,'2024-02-29');
    }
   });assert.ok(visited.some(x=>x.endsWith('result')));if(scenario.view==='profileSetupView')assert.ok(visited.includes('setup-verify'));assert.equal(writes,0);assert.equal(d.activeElement,launch);
  }finally{current.dom.window.close()}
 }
});
test('R2 booking full workflow with enabled options and isolated real modal, mandatory selection and benefit review',async()=>{
 const current=await page({surface:'booking',query:''});const {w,dialog}=current,d=w.document;
 try{
  await current.ready();const toggle=d.getElementById('bookingAccessibleToggle');toggle.hidden=false;toggle.disabled=false;toggle.classList.remove('hidden');
  w.dispatchEvent(new w.CustomEvent('user-tour:ready',{detail:{surface:'booking',profile:profile(),practiceCapabilities:{groupBooking:true,modifyBooking:true,cancelBooking:true,reminder:true}}}));await tick();w.BookingReceipts={getPracticeSnapshotLocationPolicy:async()=>false};d.getElementById('openMemberTour').click();await tick();
  const visited=completePractice(current,(id,p)=>{if(id==='booking-person'){assert.equal(p.querySelector('[data-field="technician"]').hidden,true);p.querySelector('.member-practice-actions button:last-child').click();assert.equal(p.dataset.step,id);}if(id==='booking-edit-submit'){p.querySelector('.member-practice-actions button:last-child').click();assert.equal(p.dataset.step,id);}});
  for(const id of ['booking-date','booking-person','booking-companion','booking-time','booking-review','booking-benefits','booking-result','booking-history','booking-edit-review','booking-edit-submit','booking-cancel-submit','booking-snapshot-submit','booking-snapshot-withdraw-result','booking-done'])assert.ok(visited.includes(id),id);
  for(const id of ['appointmentPanel','bookingAccessiblePanel','bookingDayModal'])assert.equal(d.getElementById(id).classList.contains('hidden'),true);
 }finally{current.dom.window.close();}
});
test('AC505-practice: the same exclusive choices apply to creation and edits, with gender and companion constraints',async()=>{
 const current=await page({surface:'booking',query:''});
 try{
  await current.ready();
  const {w}=current,d=w.document;let requests=0;
  w.fetch=()=>{requests++;throw Error('Unexpected request during practice');};
  const settings={maxPartySize:2,primaryTechnicianId:'private-a',primaryTechnicianIds:['private-a','private-b'],requirePrimaryTechnician:true};
  w.dispatchEvent(new w.CustomEvent('booking:settings-updated',{detail:{settings,practiceCapabilities:{modifyBooking:true}}}));
  d.getElementById('openMemberTour').click();
  const visited=completePractice(current,(id,p)=>{
   const pick=(field,key)=>p.querySelector('[data-field="'+field+'"] [data-value="'+key+'"]');
   const tech=key=>pick('technician',key);
   if(id==='booking-person'||id==='booking-edit-person'){
    pick('gender','female').click();
    assert.equal(tech('onsite'),null,id);
    assert.match(tech('ten').textContent,/活動專屬技師10/);
    assert.match(tech('twelve').textContent,/活動專屬技師12/);
    assert.equal(tech('ten').getAttribute('aria-pressed'),'false');
    tech('twelve').click();pick('category','body').click();
    assert.equal(pick('service','female').hidden,false);
    pick('service','female').click();tech('ten').click();
    assert.equal(pick('service','female').hidden,true);
    assert.equal(pick('service','female').getAttribute('aria-pressed'),'false');
   }
   if(id==='booking-companion'){
    pick('gender','male').click();
    assert.equal(tech('ten').hidden,true,'the first participant already selected 10');
    assert.equal(tech('twelve').hidden,false);
    assert.equal(tech('onsite').hidden,false);
   }
   if(id==='booking-review'||id==='booking-edit-review'){
    assert.match(p.textContent,/活動專屬技師10/);
    assert.doesNotMatch(p.innerHTML,/private-[ab]/);
   }
  });
  assert.ok(visited.includes('booking-edit-review')&&visited.includes('booking-review'));
  assert.equal(requests,0);
 }finally{current.dom.window.close();}
});

test('AC505-practice: a single designation stays fixed, an individual exception and an explicit clear produce different examples',async()=>{
 const current=await page({surface:'booking',query:''});
 try{
  await current.ready();
  const {w,dialog}=current,d=w.document;
  const update=settings=>w.dispatchEvent(new w.CustomEvent('booking:settings-updated',{detail:{settings,practiceCapabilities:{modifyBooking:true}}}));
  const singleton={primaryTechnicianId:'private-a',requirePrimaryTechnician:true};
  update(singleton);
  d.getElementById('openMemberTour').click();
  completePractice(current,(id,p)=>{
   if(!['booking-person','booking-edit-person'].includes(id))return;
   p.querySelector('[data-field="gender"] [data-value="female"]').click();
   const buttons=p.querySelectorAll('[data-field="technician"] button');
   assert.equal(buttons.length,1);
   assert.equal(buttons[0].disabled,true);
   assert.equal(buttons[0].getAttribute('aria-pressed'),'true');
   assert.match(buttons[0].textContent,/活動專屬技師10/);
  });
  d.getElementById('openMemberTour').click();
  update({...singleton,primaryTechnicianIds:['private-a','private-b']});
  assert.equal(dialog.classList.contains('hidden'),true,'discard stale fixed choice when a second designation is added');
  const optional={...singleton,memberPrimaryOptional:true,requirePrimaryTechnician:false};
  update(optional);
  d.getElementById('openMemberTour').click();
  completePractice(current,(id,p)=>{
   if(!['booking-person','booking-edit-person'].includes(id))return;
   assert.ok(p.querySelector('[data-field="technician"] [data-value="onsite"]'));
   assert.match(p.textContent,/活動專屬技師10/);
   assert.doesNotMatch(p.textContent,/活動專屬技師12/);
  });
  d.getElementById('openMemberTour').click();
  update({...singleton,primaryTechnicianIds:[]});
  assert.equal(dialog.classList.contains('hidden'),true,'the old scalar cannot resurrect a cleared designation');
  d.getElementById('openMemberTour').click();
  completePractice(current,(id,p)=>{
   if(!['booking-person','booking-edit-person'].includes(id))return;
   assert.doesNotMatch(p.textContent,/活動專屬技師/);
   assert.ok(p.querySelector('[data-field="technician"] [data-value="onsite"]'));
  });
 }finally{current.dom.window.close();}
});

test('AC505-practice: edits validate female services and required choices even outside the rendered controls',()=>{
 const {buildPracticeJourney,validatePracticeStep}=require('../../user-practice.js');
 const journey=buildPracticeJourney('booking',key=>['groupBooking','modifyBooking','primaryRequired'].includes(key));
 const edit=journey.find(step=>step.id==='booking-edit-person');
 const draft={gender:'female',technician:'twelve',category:'body',service:'female'};
 assert.equal(validatePracticeStep(edit,draft),true);
 assert.equal(validatePracticeStep(edit,{...draft,technician:'onsite',service:'60'}),false);
 assert.equal(validatePracticeStep(edit,{...draft,technician:'ten'}),false);
 assert.equal(validatePracticeStep(edit,{...draft,gender:'male'}),false);
 const companion=journey.find(step=>step.id==='booking-companion');
 assert.equal(validatePracticeStep(companion,draft,'twelve'),false);
 assert.equal(validatePracticeStep(companion,draft,'ten'),true);
 assert.equal(validatePracticeStep(companion,{...draft,technician:'woman'},'woman'),true);
});

test('AC505-practice: the booking settings projection passes only rule flags to the initial and refreshed journey',async()=>{
 const current=await page({surface:'booking',query:''});
 try{
  await current.ready();
  const {w,dialog}=current,d=w.document;
  const project=w.MemberPractice.bookingTechnicianCapabilities;
  const settings={primaryTechnicianIds:['private-a','private-a',null,''],primaryTechnicianName:'Private Name'};
  const flags=project(settings);
  assert.deepEqual({...flags},{primaryConfigured:true,primarySingle:true,primaryRequired:true});
  assert.deepEqual({...project({...settings,memberPrimaryOptional:true})},{...flags,primaryRequired:false});
  assert.deepEqual({...project({primaryTechnicianIds:[],primaryTechnicianId:'private-a'})},
    {primaryConfigured:false,primarySingle:false,primaryRequired:false});
  w.dispatchEvent(new w.CustomEvent('user-tour:ready',{detail:{surface:'booking',profile:profile(),practiceCapabilities:{groupBooking:false,...flags}}}));
  d.getElementById('openMemberTour').click();
  assert.equal(dialog.classList.contains('hidden'),false);
  const refresh=next=>w.dispatchEvent(new w.CustomEvent('booking:settings-updated',{detail:{
   settings:next,practiceCapabilities:{groupBooking:false,...project(next)}
  }}));
  refresh(settings);
  assert.equal(dialog.classList.contains('hidden'),false,'same rule preserves the synthetic draft');
  refresh({...settings,memberPrimaryOptional:true});
  assert.equal(dialog.classList.contains('hidden'),true);
  assert.equal(d.getElementById('memberPractice').children.length,0);
 }finally{current.dom.window.close();}
});

test('R2 disabled features are not practiced and new real modal closes practice',async()=>{
 const current=await page({surface:'booking',query:''});const {w,dialog}=current,d=w.document;
 try{await current.ready();d.getElementById('openMemberTour').click();const visited=completePractice(current);for(const id of ['booking-companion','booking-edit-submit','booking-cancel-submit','booking-snapshot-submit'])assert.ok(!visited.includes(id),id);d.getElementById('openMemberTour').click();d.getElementById('bookingNoticeModal').classList.remove('hidden');await tick();assert.equal(dialog.classList.contains('hidden'),true);}
 finally{current.dom.window.close();}
});
test('R2 legacy cross-page handoff is consumed without opening a journey; paired point history remains observational',async()=>{
 const current=await page({surface:'booking',query:''});try{current.w.sessionStorage.setItem('member-tour:feature-handoff',JSON.stringify({destination:'booking'}));await current.ready();assert.equal(current.dialog.classList.contains('hidden'),true);assert.equal(current.w.sessionStorage.getItem('member-tour:feature-handoff'),null);}finally{current.dom.window.close();}
 const paired=await page({surface:'points'});try{await paired.ready();const d=paired.w.document,history=d.getElementById('ticketHistoryDisclosure');let seen=false;for(let i=0;i<8&&!paired.dialog.classList.contains('hidden');i++){if(d.getElementById('memberTourTitle').textContent==='查看使用紀錄'){seen=true;break;}d.getElementById('memberTourNext').click();}assert.equal(seen,true);assert.equal(history.open,false);}finally{paired.dom.window.close();}
});
test('R2 allowed profile edit and friend lifecycle reach mock outcomes, OTP and incomplete data cannot skip',async()=>{
 const current=await page({query:''});const {w,dialog}=current,d=w.document;
 try{await current.ready();w.dispatchEvent(new w.CustomEvent('member-profile-ready',{detail:{profile:{...profile(),phoneVerificationRequired:true}}}));await tick();d.getElementById('editAllProfileButton').disabled=false;const friends=d.createElement('button');friends.id='openMemberFriends';friends.type='button';d.querySelector('main[data-user-tour]').append(friends);let writes=0;
 d.getElementById('allProfileEditForm').addEventListener('submit',e=>{e.preventDefault();writes++});d.getElementById('friendAddForm').addEventListener('submit',e=>{e.preventDefault();writes++});w.fetch=()=>writes++;d.getElementById('openMemberTour').click();
 const visited=completePractice(current,(id,p)=>{if(['member-edit','member-verify','friend-lookup'].includes(id)){p.querySelector('.member-practice-actions button:last-child').click();assert.equal(p.dataset.step,id);}});
 for(const id of ['member-verify','member-edit-result','friend-result','friend-accept-result','friend-remove-result','friend-block-result','friend-unblock-result'])assert.ok(visited.includes(id),id);assert.equal(writes,0);assert.equal(d.getElementById('allProfileEditModal').classList.contains('hidden'),true);
 }finally{current.dom.window.close()}
});
test('R2 actual available transfer/GPS practice completes locally, access-ended clears all practice controls',async()=>{
 for(const surface of ['points','event']){
  const current=await page({surface,query:''});const {w,dialog}=current,d=w.document;
  try{await current.ready();if(surface==='points')d.getElementById('pointTransferButton').disabled=false;
  else{w.dispatchEvent(new w.CustomEvent('user-tour:ready',{detail:{surface,profile:profile(),practiceCapabilities:{ticketGps:true,ticketTransfer:true}}}));await tick();}
  let effects=0;w.fetch=()=>effects++;Object.defineProperty(w.navigator,'geolocation',{value:{getCurrentPosition:()=>effects++}});
  d.getElementById('openMemberTour').click();
  const visited=completePractice(current,(id,p)=>{
   if(id==='points-lookup'){const code=p.querySelector('[data-field="friendCode"] input');code.value='WRONG';code.dispatchEvent(new w.Event('input',{bubbles:true}));p.querySelector('.member-practice-actions button:last-child').click();assert.equal(p.dataset.step,id);p.querySelector('[data-recipient-choose]').click();const use=p.querySelector('[data-recipient-use]');assert.equal(use.disabled,true);const friend=p.querySelector('[data-recipient-friend]');friend.value='DEMO-002';friend.dispatchEvent(new w.Event('change',{bubbles:true}));use.click();assert.equal(code.value,'DEMO-002');}
   if(id==='points-transfer'){const amount=p.querySelector('[data-field="amount"] input');amount.value='7';amount.dispatchEvent(new w.Event('input',{bubbles:true}));p.querySelector('.member-practice-actions button:last-child').click();assert.equal(p.dataset.step,id);}
  });
  for(const id of surface==='points'?['points-transfer-result','points-use-result']:['event-location','event-use-result','event-transfer-result'])assert.ok(visited.includes(id),id);assert.equal(effects,0);
  d.getElementById('openMemberTour').click();w.dispatchEvent(new w.CustomEvent('member:access-ended',{detail:{code:'MEMBER_IDLE_EXPIRED'}}));assert.equal(dialog.classList.contains('hidden'),true);assert.equal(d.getElementById('memberPractice').children.length,0);
  d.body.setAttribute('data-member-idle-locked','');w.dispatchEvent(new w.CustomEvent('user-tour:ready',{detail:{surface,profile:profile()}}));d.getElementById('openMemberTour').click();assert.equal(dialog.classList.contains('hidden'),true,'expired page cannot replay after stale ready');
  }finally{current.dom.window.close()}
 }
});
test('R2 blocked booking omits new booking while real requestSubmit is blocked and current history remains',async()=>{
 const current=await page({surface:'booking',query:''});const {w,dialog}=current,d=w.document;try{await current.ready();const notice=d.getElementById('bookingPendingLimitNotice');notice.hidden=false;notice.classList.remove('hidden');let writes=0;d.getElementById('bookingForm').addEventListener('submit',e=>{writes++;e.preventDefault()});d.getElementById('openMemberTour').click();d.getElementById('bookingForm').requestSubmit();const visited=completePractice(current);assert.ok(visited.includes('booking-blocked')&&visited.includes('booking-history'));assert.ok(!visited.includes('booking-date'));assert.equal(writes,0);}finally{current.dom.window.close();}
});
test('R2 direct typed receiver is sufficient and changing an earlier field clears later OTP practice',async()=>{
 const current=await page({surface:'points',query:''});try{await current.ready();const d=current.w.document;d.getElementById('pointTransferButton').disabled=false;d.getElementById('openMemberTour').click();const visited=completePractice(current,(id,p)=>{if(id==='points-lookup')assert.equal(p.querySelector('[data-practice-recipient-picker]').hidden,true);});assert.ok(visited.includes('points-transfer-result'));}finally{current.dom.window.close();}
});
test('R2 no-show practice is conditional, permits only mock history view, and closes on updated policy',async()=>{
 const current=await page({surface:'booking',query:''}),{w,dialog}=current,d=w.document;
 try {
   await current.ready();
   const policy=d.createElement('section');policy.id='bookingNoShowPolicy';policy.textContent='爽約制度';
   const history=d.createElement('section');history.id='bookingNoShowHistory';history.textContent='爽約紀錄';
   d.querySelector('main[data-user-tour]').append(policy,history);
   let writes=0;w.fetch=()=>{writes++;throw Error('write forbidden');};history.addEventListener('click',()=>writes++);
   d.getElementById('openMemberTour').click();
   const visited=completePractice(current,(id,p)=>{
     if(id==='booking-no-show-history'){p.querySelector('.member-practice-actions button:last-child').click();assert.equal(p.dataset.step,id);}
   });
   assert.ok(visited.includes('booking-no-show-policy'));assert.ok(visited.includes('booking-no-show-history'));assert.ok(visited.includes('booking-no-show-record'));assert.equal(writes,0);
   d.getElementById('openMemberTour').click();policy.remove();await tick();
   assert.equal(dialog.classList.contains('hidden'),true);
   d.getElementById('openMemberTour').click();const onlyHistory=completePractice(current);
   assert.ok(!onlyHistory.includes('booking-no-show-policy'));assert.ok(onlyHistory.includes('booking-no-show-history'));
 }finally{current.dom.window.close();}
});
test('R2 snapshot practice obtains policy without starting snapshot, GPS, or media and rejects stale result',async()=>{
 const current=await page({surface:'booking',query:''}),{w,dialog}=current,d=w.document;
 try{
  await current.ready();const toggle=d.getElementById('bookingAccessibleToggle');toggle.hidden=false;toggle.disabled=false;toggle.classList.remove('hidden');
  const retry=d.getElementById('bookingSnapshotLocationRetry');retry.classList.add('hidden');
  let reads=0,writes=0;let resolve;w.BookingReceipts={getPracticeSnapshotLocationPolicy(){reads++;return Promise.resolve(true);},beginSnapshotMode(){writes++;}};
  w.fetch=()=>{writes++;throw Error('real write forbidden');};
  d.getElementById('openMemberTour').click();await tick();
  assert.equal(reads,1);assert.ok(completePractice(current).includes('booking-snapshot-location'));assert.equal(writes,0);
  w.BookingReceipts.getPracticeSnapshotLocationPolicy=async()=>false;
  d.getElementById('openMemberTour').click();await tick();let steps=completePractice(current);assert.ok(!steps.includes('booking-snapshot-location'));assert.ok(steps.includes('booking-snapshot-submit'));
  w.BookingReceipts.getPracticeSnapshotLocationPolicy=async()=>{throw Error('weak network');};
  d.getElementById('openMemberTour').click();await tick();steps=completePractice(current);assert.ok(steps.includes('booking-snapshot-policy-unknown'));assert.ok(!steps.includes('booking-snapshot-submit'));

  w.BookingReceipts.getPracticeSnapshotLocationPolicy=()=>new Promise(r=>{resolve=r;});
  d.getElementById('openMemberTour').click();await tick();d.getElementById('memberTourDismiss').click();resolve(true);await tick();
  assert.equal(dialog.classList.contains('hidden'),true);assert.equal(d.getElementById('memberPractice').children.length,0);
 }finally{current.dom.window.close();}
});
test('R2 event capability change discards active practice; subsequent journey follows new inventory',async()=>{
 const current=await page({surface:'event',query:''}),{w,dialog}=current,d=w.document;
 try{
  await current.ready();
  w.dispatchEvent(new w.CustomEvent('user-tour:capabilities',{detail:{surface:'event',practiceCapabilities:{ticketTransfer:true}}}));
  d.getElementById('openMemberTour').click();assert.equal(dialog.classList.contains('hidden'),false);
  w.dispatchEvent(new w.CustomEvent('user-tour:capabilities',{detail:{surface:'event',practiceCapabilities:{ticketTransfer:false,ticketBinding:true}}}));
  assert.equal(dialog.classList.contains('hidden'),true);
  d.getElementById('openMemberTour').click();const steps=completePractice(current);assert.ok(steps.includes('event-bind'));assert.ok(!steps.includes('event-transfer'));
 }finally{current.dom.window.close();}
});
test('R2 shared capture accepts native practice summary Tab toward next control',async()=>{
 const current=await page({query:''}),{w,dialog}=current,d=w.document;
 try{
  await current.ready();w.HTMLElement.prototype.getClientRects=function(){return this.closest('.hidden,[hidden],[inert]')?[]:[{}];};
  w.eval(fs.readFileSync(path.join(root,'dialog-accessibility.js'),'utf8'));
  d.getElementById('openMemberTour').click();await tick();
  const summary=dialog.querySelector('summary');assert.ok(summary);summary.focus();assert.equal(d.activeElement,summary);
  const e=new w.KeyboardEvent('keydown',{key:'Tab',bubbles:true,cancelable:true});summary.dispatchEvent(e);
  assert.equal(e.defaultPrevented,false,'common capture must allow Tab past the summary');
  assert.equal(d.activeElement,summary,'common capture must not return to close button');
 }finally{w.dispatchEvent(new w.Event('pagehide'));current.dom.window.close();}
});

test('R2 actual points transfer qualification changes invalidate practice in both directions without a transfer write',async()=>{
 const current=await page({surface:'points',query:''}),{w,dialog}=current,d=w.document;
 try{
  await current.ready();let balance=6,reads=0,writes=0;
  w.MemberSystem={getSession:()=>({config:{},idToken:'synthetic'}),request:async(_config,_surface,_token,op)=>{if(op!=='points.transfer.options'){writes++;throw Error('unexpected write');}reads++;return {cards:[{cardId:'demo-card',title:'練習卡',balance}]};}};
  w.fetch=()=>{writes++;throw Error('unexpected network');};
  w.eval(fs.readFileSync(path.join(root,'points/point-transfer.js'),'utf8'));
  w.dispatchEvent(new w.CustomEvent('user-tour:ready',{detail:{surface:'points',profile:{...profile(),memberCode:'DEMO-001'}}}));
  const change=async stamps=>{balance=stamps;w.dispatchEvent(new w.CustomEvent('pointcard:active-changed',{detail:{cardId:'demo-card',title:'練習卡',stamps,transferEligible:true}}));await tick();};
  const button=d.getElementById('pointTransferButton'),launcher=d.getElementById('openMemberTour'),practice=d.getElementById('memberPractice');
  await change(6);assert.equal(button.disabled,false,'real transfer is eligible');launcher.click();assert.equal(dialog.classList.contains('hidden'),false);
  await change(3);assert.equal(dialog.classList.contains('hidden'),false,'same capability keeps practice');
  await change(0);assert.equal(button.disabled,true,'real reserved balance blocks transfer');assert.equal(dialog.classList.contains('hidden'),true,'withdrawn eligibility clears existing practice');assert.equal(practice.children.length,0);
  launcher.click();assert.ok(!completePractice(current).includes('points-transfer-result'));
  launcher.click();assert.equal(dialog.classList.contains('hidden'),false);await change(4);assert.equal(button.disabled,false,'real newly funded transfer is eligible');assert.equal(dialog.classList.contains('hidden'),true,'newly available operation invalidates older practice');assert.equal(practice.children.length,0);
  const beforeReplay=reads;launcher.click();assert.ok(completePractice(current).includes('points-transfer-result'));assert.equal(reads,beforeReplay,'practice alone adds no real option reads');assert.equal(writes,0);assert.equal(d.getElementById('pointTransferModal').classList.contains('hidden'),true);
 }finally{current.dom.window.close();}
});

test('R3 release native anchor never opens retired imitation if the real adapter is unavailable',async()=>{
 const current=await page({surface:'booking',query:'',nativeRelease:true});
 try{await current.ready();let messages=[];current.w.alert=message=>messages.push(message);
 current.w.document.getElementById('openMemberTour').click();
 assert.equal(current.dialog.classList.contains('hidden'),true);
 assert.equal(current.w.document.getElementById('memberPractice').children.length,0);
 assert.match(messages[0],/尚未載入完成/);
 }finally{current.dom.window.close();}
});

async function lockedMemberTour(t) {
  const current = await page({query: '', nativeRelease: true});
  const {w} = current;
  t.after(() => w.close());
  const calls = [];
  w.MemberSystem = {
    getSession: () => ({config: {business: 'fixture-shop'}, idToken: 'fixture'}),
    request: async (_, client, token, action) => { calls.push(action); throw Error('Unexpected request'); }
  };
  for (const file of ['member-phone.js', 'profile-unified-edit.js', 'member-friends.js']) {
    w.eval(fs.readFileSync(path.join(root, 'member', file), 'utf8'));
  }
  w.dispatchEvent(new w.Event('DOMContentLoaded'));
  const get = id => w.document.getElementById(id);
  const update = (locked, id) => w.dispatchEvent(new w.CustomEvent('member-profile-ready', {
    detail: {profile: {...profile(id), profileNextEditableAt: locked ? '2026-10-01T00:00:00Z' : null}}
  }));
  update(true);
  get('openMemberTour').click();
  assert.equal(w.NativePagePractice.active(), true);
  assert.equal(get('editAllProfileButton').disabled, true);
  const steps = () => [...w.document.querySelectorAll('#nativePagePracticeNotice li')].map(el => el.textContent).join('\n');
  return {w, get, update, steps, calls};
}

test('AC-010 locked member omits profile instructions, keeps friends and cancels pending unlock on exit', async t => {
  const {w, get, update, steps, calls} = await lockedMemberTour(t);
  assert.doesNotMatch(steps(), /一次修改會員資料/);
  assert.match(steps(), /好友中心/);
  assert.equal(w.MemberNativeFriendsPractice.active(), true);
  assert.equal(get('openMemberFriends').hidden, false);
  update(false);
  get('nativePagePracticeNotice').querySelector('button').click();
  await Promise.resolve();
  assert.equal(get('nativePagePracticeNotice'), null);
  assert.equal(w.document.activeElement, get('openMemberTour'));
  assert.equal(w.MemberNativeProfilePractice.active(), false);
  assert.equal(w.MemberNativeFriendsPractice.active(), false);
  assert.deepEqual(calls, []);
});

test('AC-010 same member unlock opens the original practice editor on first click and relock removes its step', async t => {
  const {w, get, update, steps, calls} = await lockedMemberTour(t);
  const edit = get('editAllProfileButton');
  update(false);
  await new Promise(resolve => w.queueMicrotask(resolve));
  assert.equal(edit.disabled, false);
  edit.click();
  assert.equal(get('allProfileEditModal').classList.contains('hidden'), false);
  assert.equal(get('allProfileSurname').value, '示例');
  assert.match(steps(), /一次修改會員資料[\s\S]*好友中心/);
  update(true);
  await new Promise(resolve => w.queueMicrotask(resolve));
  assert.equal(edit.disabled, true);
  assert.equal(get('allProfileEditModal').classList.contains('hidden'), true);
  assert.doesNotMatch(steps(), /一次修改會員資料/);
  assert.equal(w.MemberNativeFriendsPractice.active(), true);
  update(false);
  update(false, 'LINE_TEST_B');
  await new Promise(resolve => w.queueMicrotask(resolve));
  assert.equal(get('nativePagePracticeNotice'), null);
  assert.equal(w.MemberNativeProfilePractice.active(), false);
  assert.equal(w.MemberNativeFriendsPractice.active(), false);
  assert.deepEqual(calls, []);
});

test('AC-010 focus after lock expiry restores a single edit step, but access loss prevents re-entry', async t => {
  const {w, get, steps, calls} = await lockedMemberTour(t);
  w.Date.now = () => Date.parse('2026-10-01T00:00:00Z');
  w.dispatchEvent(new w.Event('focus'));
  await new Promise(resolve => w.queueMicrotask(resolve));
  assert.equal(get('editAllProfileButton').disabled, false);
  assert.equal(w.MemberNativeProfilePractice.active(), true);
  assert.equal(steps().match(/一次修改會員資料/g)?.length, 1);
  w.dispatchEvent(new w.Event('member:access-ended'));
  w.dispatchEvent(new w.Event('focus'));
  get('openMemberTour').click();
  await new Promise(resolve => w.queueMicrotask(resolve));
  assert.equal(get('nativePagePracticeNotice'), null);
  assert.equal(w.MemberNativeProfilePractice.active(), false);
  assert.equal(w.MemberNativeFriendsPractice.active(), false);
  assert.deepEqual(calls, []);
});

test('R3 page-wide native lifetime re-arms closed child only in same verified scope and never after access ends',async()=>{
 const current=await page({surface:'points',query:'',nativeRelease:true});
 try{
  await current.ready();const {w}=current,d=w.document;let active=[false,false],starts=[0,0],stops=[0,0];
  function adapter(index){return {canEnter:()=>true,active:()=>active[index],start(valid){assert.equal(valid(),true);active[index]=true;starts[index]++;return true;},stop(){active[index]=false;stops[index]++;w.NativePagePractice.refresh();}};}
  w.NativePointTransferPractice=adapter(0);w.NativePointRedeemPractice=adapter(1);
  d.getElementById('openMemberTour').click();
  assert.equal(w.NativePagePractice.active(),true);assert.deepEqual(active,[true,true]);assert.equal(d.getElementById('memberPractice').children.length,0);
  w.NativePointTransferPractice.stop();await tick();assert.deepEqual(active,[true,true]);assert.deepEqual(starts,[2,1]);
  w.dispatchEvent(new w.CustomEvent('member:access-ended',{detail:{code:'MEMBER_IDLE_EXPIRED'}}));await tick();
  assert.equal(w.NativePagePractice.active(),false);assert.deepEqual(active,[false,false]);assert.deepEqual(starts,[2,1]);assert.equal(d.getElementById('nativePagePracticeNotice'),null);
  d.getElementById('openMemberTour').click();await tick();assert.deepEqual(starts,[2,1]);
 }finally{current.dom.window.close();}
});

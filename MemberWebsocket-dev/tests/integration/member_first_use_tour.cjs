const { test } = require('node:test');
const assert = require('node:assert/strict');
const { webcrypto } = require('node:crypto');
const { JSDOM } = require('jsdom');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '../..');
const script = fs.readFileSync(path.join(root, 'user-tour.js'), 'utf8');
const styles = fs.readFileSync(path.join(root, 'user-tour.css'), 'utf8');
const memberApp = fs.readFileSync(path.join(root, 'member/app.js'), 'utf8');
const userQa = fs.readFileSync(path.join(root, 'user-test-control.js'), 'utf8');
const scenarioGraph = require(path.join(root, 'e2e-scenario-graph.js'));
const profile = (id = 'LINE_TEST_A') => ({ lineUserId: id, profileComplete: true, membershipRequired: false });
const tick = () => new Promise((resolve) => setTimeout(resolve, 40));

async function page({ surface = 'member', saved = {}, now = '2026-09-27T15:59:00Z', missing = '', testSession = false, query = 'qaPair=integration-tour', cryptoImpl = webcrypto.subtle } = {}) {
  const html = fs.readFileSync(path.join(root, surface, 'index.html'), 'utf8');
  const suffix = query ? `?${String(query).replace(/^\?/, '')}` : '';
  const dom = new JSDOM(html, { runScripts: 'outside-only', pretendToBeVisual: true, url: `https://example.test/${surface}/${suffix}` });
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
  view.classList.remove('hidden');
  if (missing) w.document.querySelector(missing)?.remove();
  for (const [key, value] of Object.entries(saved)) w.localStorage.setItem(key, value);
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
 tomorrow.w.document.querySelector('#memberTourTopics button').click();
 for(let i=0;i<8&&!tomorrow.dialog.classList.contains('hidden');i++)tomorrow.w.document.getElementById('memberTourNext').click();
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
  for (const { surface, saved } of fixtures) {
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
    const auto = await w.__tourQa.tourAutoStartCase();
    assert.equal(auto.status, 'passed', `${surface}: ${auto.message}`);
    assert.equal(dialog.classList.contains('hidden'), true);
    const foreignKey = surface === 'member' ? 'member-tour:other-participant' : `user-tour:${surface}:other-participant`;
    w.localStorage.setItem(foreignKey,'before-concurrent-write');
    w.document.getElementById('memberTourSkip').addEventListener('click',()=>w.localStorage.setItem(foreignKey,'concurrent-write'));
    const journey = await w.__tourQa.tourJourneyCase();
    assert.equal(journey.status, 'passed', `${surface}: ${journey.message}`);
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

test('manual teaching starts at a topic picker, returns to topics without changing the underlying page',async()=>{
 const current=await page({query:''});const {w,dialog}=current;const doc=w.document;
 try{
  await current.ready();let scrolls=0;w.HTMLElement.prototype.scrollIntoView=()=>{scrolls++};
  doc.getElementById('openMemberTour').click();
  const topics=doc.getElementById('memberTourTopics');assert.ok(topics);assert.equal(topics.hidden,false);
  const choice=topics.querySelector('button');assert.ok(choice);assert.match(choice.textContent,/會員/);
  choice.click();assert.equal(topics.hidden,true);assert.match(dialog.textContent,/這是你的會員卡/);
  doc.getElementById('memberTourTopicsBack').click();assert.equal(topics.hidden,false);
  doc.getElementById('memberTourDismiss').click();assert.equal(doc.activeElement.id,'openMemberTour');assert.equal(scrolls,0);
  assert.equal(doc.getElementById('app').inert,false);
 }finally{current.dom.window.close()}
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
  doc.getElementById('openMemberTour').click();const topics=doc.getElementById('memberTourTopics');
  assert.equal(Array.from(topics.querySelectorAll('button')).some(b=>b.textContent.includes('階級與升等')),false);
  w.dispatchEvent(new w.CustomEvent('business:features-changed',{detail:{features:{membership:false}}}));
  assert.equal(dialog.classList.contains('hidden'),true);assert.equal(doc.getElementById('app').inert,false);
  assert.equal(w.localStorage.length,0);
 }finally{current.dom.window.close()}
});

test('every manual topic is read-only on all five member routes, including current tier offers',async()=>{
 for(const surface of ['member','points','event','calendar','booking']){
  const current=await page({surface,query:''});const {w,dialog}=current;const doc=w.document;
  try{
   await current.ready();let requests=0,forms=0,appClicks=0;const app=doc.getElementById('app')||doc.querySelector('.app-shell');assert.ok(app);
   w.fetch=async()=>{requests++;throw Error('tutorial must not request data')};
   app.addEventListener('submit',e=>{forms++;e.preventDefault()});
   const launcher=doc.getElementById('openMemberTour');launcher.click();
   const menu=doc.getElementById('memberTourTopics');const labels=()=>Array.from(menu.querySelectorAll('button')).map(b=>b.textContent);
   assert.ok(labels().includes('本月階級優惠'),surface+': visible current tier offer has tutorial');
   const widget=doc.querySelector('[data-member-monthly-tier-widget]');widget.hidden=true;await tick();
   assert.equal(labels().includes('本月階級優惠'),false,surface+': newly hidden tier offer disappears');
   widget.hidden=false;await tick();assert.ok(labels().includes('本月階級優惠'));
   app.addEventListener('click',()=>{appClicks++});
   const choices=labels();
   for(const label of choices){
    menu.querySelectorAll('button').forEach(button=>{if(button.textContent===label)button.click()});
    assert.equal(menu.hidden,true,surface+': '+label);
    const count=Number(doc.getElementById('memberTourProgress').textContent.match(/\/\s*(\d+)$/)?.[1]);
    assert.ok(count>=1&&count<=5,surface+': bounded topic steps');
    if(count>1){doc.getElementById('memberTourNext').click();assert.equal(dialog.classList.contains('hidden'),false);doc.getElementById('memberTourBack').click();}
    doc.getElementById('memberTourTopicsBack').click();assert.equal(menu.hidden,false);
   }
   doc.getElementById('memberTourDismiss').click();
   assert.deepEqual({requests,forms,appClicks},{requests:0,forms:0,appClicks:0});
   assert.equal(app.inert,false);assert.equal(w.localStorage.length,0);
  }finally{current.dom.window.close()}
 }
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
  doc.querySelector('#memberTourTopics button').click();
  Object.assign(viewport,{height:290,offsetTop:40});w.dispatchEvent(new w.Event('resize'));await tick();
  assert.ok(Number.parseFloat(dialog.style.top)>=40);assert.ok(Number.parseFloat(dialog.style.top)+220<=330);assert.equal(forced,0);
  doc.getElementById('memberTourDismiss').click();
 }finally{current.dom.window.close()}
});

test('booking history tutorial is reachable from the calendar before opening any day modal',async()=>{
 const current=await page({surface:'booking',query:''});const {w,dialog}=current;const doc=w.document;
 try{
  await current.ready();assert.ok(doc.getElementById('bookingDayModal').classList.contains('hidden'));
  doc.getElementById('openMemberTour').click();
  const menu=doc.getElementById('memberTourTopics');const history=[...menu.querySelectorAll('button')].find(b=>b.textContent==='我的預約');
  assert.ok(history,'history guidance is available before opening a date');
  history.click();assert.match(dialog.textContent,/查看我的預約/);
  for(const title of ['辨識預約狀態','修改或取消','拍攝收據']){
   doc.getElementById('memberTourNext').click();assert.match(dialog.textContent,new RegExp(title));
  }
  assert.ok(doc.getElementById('bookingDayModal').classList.contains('hidden'));
 }finally{current.dom.window.close()}
});

test('closed point history disclosure keeps its expand guidance in the manual and paired tours',async()=>{
 for(const query of ['', 'qaPair=integration-tour']){
  const current=await page({surface:'points',query});const {w,dialog}=current;const doc=w.document;
  try{
   const history=doc.getElementById('ticketHistoryDisclosure');assert.equal(history.open,false);
   await current.ready();
   if(!query){doc.getElementById('openMemberTour').click();[...doc.querySelectorAll('#memberTourTopics button')].find(b=>b.textContent==='票券與使用紀錄').click()}
   let seen=false;
   for(let i=0;i<8&&!dialog.classList.contains('hidden');i++){
    if(doc.getElementById('memberTourTitle').textContent==='查看使用紀錄'){seen=true;break}
    doc.getElementById('memberTourNext').click();
   }
   assert.equal(seen,true,query||'manual');
   assert.equal(history.open,false,'teaching does not expand history');
  }finally{current.dom.window.close()}
 }
});

test('AC-961-R1: manual booking topic permits the real date selection and follows the opened appointment form',async()=>{
 const current=await page({surface:'booking',query:''});const {w,dialog}=current;const doc=w.document;
 try{
  await current.ready();
  const calendar=doc.getElementById('calendarGrid'), appointment=doc.getElementById('appointmentPanel');
  const date=doc.createElement('button');date.type='button';date.dataset.date='2026-12-25';date.textContent='12/25';calendar.append(date);
  const selector=doc.getElementById('servicePicker');const item=doc.createElement('button');item.type='button';item.textContent='腳底40分鐘';selector.append(item);
  let dateClicks=0,serviceClicks=0,submits=0;
  date.addEventListener('click',()=>{dateClicks++;appointment.classList.remove('hidden');doc.getElementById('bookingDate').value='2026-12-25';});
  item.addEventListener('click',()=>{serviceClicks++;doc.getElementById('selectionSummary').classList.remove('hidden');});
  doc.getElementById('bookingForm').addEventListener('submit',e=>{submits++;e.preventDefault()});
  doc.getElementById('openMemberTour').click();
  Array.from(doc.querySelectorAll('#memberTourTopics button')).find(b=>b.textContent==='我要預約').click();
  assert.notEqual(doc.querySelector('.app-shell').inert,true,'actual booking form must be interactive');
  assert.equal(dialog.getAttribute('role'),'region','step must not trap real feature controls');assert.equal(dialog.hasAttribute('aria-modal'),false);
  // Read notice then select a real date; guide must follow the actual modal, not repeat the calendar anchor.
  doc.getElementById('memberTourNext').click();
  date.click();await tick();
  assert.equal(dateClicks,1);assert.match(dialog.textContent,/預約人|項目/);
  assert.equal(appointment.contains(dialog),true,'the guide must stay reachable inside the real active dialog');
  item.click();await tick();assert.equal(serviceClicks,1);assert.equal(submits,0);
  doc.getElementById('memberTourDismiss').click();assert.equal(appointment.classList.contains('hidden'),false,'dismiss guide not the original booking form');
  assert.notEqual(doc.querySelector('.app-shell').inert,true);
 }finally{current.dom.window.close()}
});

test('AC-961-R1: friend topic follows the native dialog and leaves actual input usable without inviting',async()=>{
 const current=await page({query:''});const {w,dialog}=current;const doc=w.document;
 try{
  await current.ready();const trigger=doc.createElement('button');trigger.id='openMemberFriends';trigger.type='button';trigger.textContent='好友中心';doc.querySelector('main[data-user-tour]').append(trigger);
  const modal=doc.getElementById('memberFriendsModal');let write=0;
  trigger.addEventListener('click',()=>modal.setAttribute('open',''));
  doc.getElementById('confirmFriendRequest').addEventListener('click',()=>write++);
  doc.getElementById('openMemberTour').click();Array.from(doc.querySelectorAll('#memberTourTopics button')).find(b=>b.textContent==='好友中心').click();
  trigger.click();await tick();
  assert.equal(modal.contains(dialog),true);assert.match(dialog.textContent,/查找好友|好友的會員編號/);
  doc.getElementById('friendLookupCode').value='EXAMPLE';doc.getElementById('friendLookupCode').dispatchEvent(new w.Event('input',{bubbles:true}));
  assert.equal(write,0);doc.getElementById('memberTourDismiss').click();assert.equal(modal.hasAttribute('open'),true);assert.equal(write,0);
 }finally{current.dom.window.close()}
});

async function tenantReady(current,slug='alpha',id='LINE_TEST_A',grants=['membership','booking']){
 const {w,dialog}=current;w.BusinessContext={slug,generation:1,allows:feature=>grants.includes(feature)};
 const s=w.document.querySelector('main[data-user-tour]').dataset.userTour;
 const hash=Buffer.from(await webcrypto.subtle.digest('SHA-256',new TextEncoder().encode(`${slug}\u0000${id}`))).toString('hex');
 w.dispatchEvent(new w.CustomEvent(s==='member'?'member-profile-ready':'user-tour:ready',{detail:{surface:s,profile:profile(id)}}));
 const deadline=Date.now()+3000;while(!dialog.dataset.storageKey?.endsWith(hash)){assert.ok(Date.now()<deadline);await tick()}
 await tick();return hash;
}

test('AC-961-R1: an explicitly selected authorized cross-page topic enters live feature once, bound to the same member and merchant',async()=>{
 const first=await page({query:''});let saved;
 try{
  const hash=await tenantReady(first);const d=first.w.document;d.getElementById('openMemberTour').click();
  const target=d.querySelector('#memberTourTopics a[data-tour-destination="booking"]');
  assert.ok(target,'authorized booking topic should directly link to the existing feature');
  assert.equal(new URL(target.href).pathname,'/booking/');assert.equal(new URL(target.href).searchParams.get('business'),'alpha');
  assert.equal(d.querySelector('#memberTourTopics a[data-tour-destination="points"]'),null,'disabled feature omitted');
  target.addEventListener('click',e=>e.preventDefault());target.click();
  saved=Object.fromEntries(Object.entries(first.w.sessionStorage));assert.ok(Object.keys(saved).length);assert.match(JSON.stringify(saved),new RegExp(hash));assert.doesNotMatch(JSON.stringify(saved),/LINE_TEST_A/);
 }finally{first.dom.window.close()}
 for(const scenario of [{slug:'alpha',id:'LINE_TEST_A',grants:['membership','booking'],open:true},{slug:'beta',id:'LINE_TEST_A',grants:['membership','booking'],open:false},{slug:'alpha',id:'LINE_TEST_B',grants:['membership','booking'],open:false},{slug:'alpha',id:'LINE_TEST_A',grants:['membership'],open:false}]){
  const next=await page({surface:'booking',query:''});try{
   for(const [k,v] of Object.entries(saved))next.w.sessionStorage.setItem(k,v);
   await tenantReady(next,scenario.slug,scenario.id,scenario.grants);
   assert.equal(!next.dialog.classList.contains('hidden'),scenario.open,JSON.stringify(scenario));
   assert.equal(next.w.sessionStorage.length,0,'handoff is consumed even when authorization fails');
   if(scenario.open){assert.equal(next.dialog.getAttribute('role'),'region');assert.equal(next.dialog.hasAttribute('aria-modal'),false);assert.notEqual(next.w.document.querySelector('.app-shell').inert,true);assert.match(next.dialog.textContent,/預約/);}
  }finally{next.dom.window.close()}
 }
});

test('AC-961-R1: activity details use their actual modal and never trigger ticket redemption',async()=>{
 const current=await page({surface:'event',query:''});const {w,dialog}=current;const d=w.document;
 try{
  await current.ready();const list=d.getElementById('eventList');const item=d.createElement('article');item.className='event-ticket';const view=d.createElement('button');view.type='button';view.textContent='查看並使用';item.append(view);list.append(item);
  const modal=d.getElementById('ticketModal');let redeemed=0;view.addEventListener('click',()=>modal.classList.remove('hidden'));d.getElementById('ticketModalAction').addEventListener('click',()=>redeemed++);
  d.getElementById('openMemberTour').click();Array.from(d.querySelectorAll('#memberTourTopics button')).find(b=>b.textContent==='活動與票券').click();
  // User may go straight to the real feature while the tutorial is active.
  view.click();await tick();assert.equal(modal.contains(dialog),true);assert.match(dialog.textContent,/票券詳情|使用條件/);assert.equal(redeemed,0);
  d.getElementById('memberTourDismiss').click();assert.equal(modal.classList.contains('hidden'),false);assert.equal(modal.contains(d.activeElement),true,'dismissing guide must keep focus in the opened ticket dialog');assert.equal(redeemed,0);
 }finally{current.dom.window.close()}
});

test('AC-961-R1: snapshot mode is an actual toggled feature, no camera or uploads are invoked',async()=>{
 const current=await page({surface:'booking',query:''});const {w,dialog}=current;const d=w.document;
 try{
  await current.ready();const toggle=d.getElementById('bookingAccessibleToggle'),panel=d.getElementById('bookingAccessiblePanel');toggle.hidden=false;toggle.disabled=false;toggle.classList.remove('hidden');let uploads=0;
  toggle.addEventListener('click',()=>{toggle.setAttribute('aria-pressed','true');panel.classList.remove('hidden');d.getElementById('bookingDateList').classList.add('hidden');});
  d.getElementById('bookingAccessibleUpload').addEventListener('click',()=>uploads++);
  d.getElementById('openMemberTour').click();Array.from(d.querySelectorAll('#memberTourTopics button')).find(b=>b.textContent==='快照預約').click();toggle.click();await tick();
  assert.equal(panel.classList.contains('hidden'),false);assert.match(dialog.textContent,/快照|收據/);assert.ok(d.getElementById('memberTourFocus').dataset.targetSelector?.includes('bookingAccessiblePanel'),'actual open panel is the target, not the mode toggle');assert.equal(uploads,0);
 }finally{current.dom.window.close()}
});

test('AC-961-R1: point-card selection by the member moves the tutorial to the real card and no points are consumed',async()=>{
 const current=await page({surface:'points',query:''});const {w,dialog}=current;const d=w.document;
 try{
  await current.ready();const tabs=d.getElementById('cardTabs'),view=d.getElementById('activeCardView');const first=d.createElement('button');first.type='button';first.textContent='身體卡';const b=d.createElement('button');b.type='button';b.textContent='腳底卡';tabs.append(first,b);let selected=0,firstSelected=0;first.addEventListener('click',()=>firstSelected++);
  b.addEventListener('click',()=>{selected++;view.classList.remove('hidden');});
  d.getElementById('openMemberTour').click();Array.from(d.querySelectorAll('#memberTourTopics button')).find(x=>x.textContent==='集點卡與點數').click();assert.match(dialog.textContent,/切換集點卡/);
  b.click();await tick();assert.equal(selected,1);assert.equal(firstSelected,0);assert.match(dialog.textContent,/查看集點進度/);assert.equal(view.classList.contains('hidden'),false);
 }finally{current.dom.window.close()}
});

test('AC-961-R1: unrelated real dialog temporarily owns focus, and a feature revocation closes only the guide',async()=>{
 const current=await page({surface:'booking',query:''});const {w,dialog}=current;const d=w.document;
 try{
  await current.ready();d.getElementById('openMemberTour').click();Array.from(d.querySelectorAll('#memberTourTopics button')).find(x=>x.textContent==='我要預約').click();
  const notice=d.getElementById('bookingNoticeModal');notice.classList.remove('hidden');await tick();
  assert.equal(dialog.classList.contains('member-tour-practice-suspended'),true,'unrelated real alert must not be covered');
  assert.ok(dialog.hidden||dialog.classList.contains('hidden'),'calendar Escape guard must not see suspended guide as a visible dialog');
  notice.classList.add('hidden');await tick();assert.equal(dialog.classList.contains('member-tour-practice-suspended'),false);assert.equal(dialog.hidden,false,'guide resumes after actual alert closes');
  w.dispatchEvent(new w.CustomEvent('business:features-changed',{detail:{features:{booking:false}}}));
  assert.equal(dialog.classList.contains('hidden'),true);assert.equal(dialog.classList.contains('member-tour-practice-suspended'),false);
 }finally{current.dom.window.close()}
});

test('AC-961-R1 review: interactive booking guide is not a competing dialog for the original Escape guard',async()=>{
 const current=await page({surface:'booking',query:''});const {w,dialog}=current;const d=w.document;
 try{
  await current.ready();const date=d.createElement('button');date.type='button';d.getElementById('calendarGrid').append(date);
  const appointment=d.getElementById('appointmentPanel');date.addEventListener('click',()=>appointment.classList.remove('hidden'));
  d.getElementById('openMemberTour').click();[...d.querySelectorAll('#memberTourTopics button')].find(b=>b.textContent==='我要預約').click();
  d.getElementById('memberTourNext').click();date.click();await tick();
  assert.equal(appointment.contains(dialog),true);
  assert.equal(dialog.matches('[role=dialog],[role=alertdialog]'),false,'existing Escape guard must not consider the active teaching panel an extra dialog');
  assert.equal(dialog.getAttribute('role'),'region');
 }finally{current.dom.window.close()}
});

test('AC-961-R1 review: member profile tutorial follows the enabled unified editor',async()=>{
 const current=await page({query:''});const {w,dialog}=current;const d=w.document;
 try{
  await current.ready();const trigger=d.getElementById('editAllProfileButton'),modal=d.getElementById('allProfileEditModal');
  trigger.disabled=false;trigger.addEventListener('click',()=>modal.classList.remove('hidden'));
  d.getElementById('openMemberTour').click();[...d.querySelectorAll('#memberTourTopics button')].find(b=>b.textContent==='會員卡與個人資料').click();
  for(let i=0;i<2;i++)d.getElementById('memberTourNext').click();
  assert.match(d.getElementById('memberTourTitle').textContent,/修改會員資料/);
  trigger.click();await tick();assert.equal(modal.contains(dialog),true);assert.match(d.getElementById('memberTourTitle').textContent,/查看修改欄位/);assert.equal(dialog.hidden,false);
 }finally{current.dom.window.close()}
});

test('AC-961-R1 review: actual history open change advances after deferred native default action',async()=>{
 const current=await page({surface:'points',query:''});const {w,dialog}=current;const d=w.document;
 try{
  await current.ready();const history=d.getElementById('ticketHistoryDisclosure');
  d.getElementById('openMemberTour').click();[...d.querySelectorAll('#memberTourTopics button')].find(b=>b.textContent==='票券與使用紀錄').click();
  for(let i=0;i<2;i++)d.getElementById('memberTourNext').click();
  assert.match(d.getElementById('memberTourTitle').textContent,/查看使用紀錄/);
  // Simulate a default action taking place after the captured click microtask.
  history.querySelector('summary').addEventListener('click',e=>e.preventDefault(),{once:true});
  history.querySelector('summary').click();await tick();assert.equal(history.open,false);
  history.open=true;await tick();
  assert.match(d.getElementById('memberTourTitle').textContent,/核對紀錄/);
 }finally{current.dom.window.close()}
});

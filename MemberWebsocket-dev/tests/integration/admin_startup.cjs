const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM, VirtualConsole } = require('jsdom');

const root = path.join(__dirname, '../..');

test('AC-CONFIG-001: admin reads folder-based public config independently of a business lookup error', async () => {
  const dom = new JSDOM('<!doctype html><title>Admin</title>', {
    url: 'https://example.test/admin/?business=deleted-merchant', runScripts: 'outside-only',
  });
  const w = dom.window;
  const requests = [], lookups = [];
  const example = { productizedAdmin: true, adminLiffId: '2010791619-vhevCvvD' };
  w.BusinessContext = {
    slug: 'deleted-merchant',
    configure: async (config) => {
      lookups.push(config);
      throw Object.assign(new Error('找不到商家入口。'), { code: 'BUSINESS_NOT_FOUND' });
    },
  };
  w.fetch = async (url, init) => {
    requests.push({ url, cache: init.cache });
    return new Response(JSON.stringify(example), { status: 200 });
  };
  try {
    w.eval(fs.readFileSync(path.join(root, 'member-system.js'), 'utf8'));
    await assert.rejects(w.MemberSystem.loadConfig(), (error) =>
      error.code === 'BUSINESS_NOT_FOUND' && error.message === '找不到商家入口。'
    );
    assert.deepEqual(requests, [{ url: '/config/config.json', cache: 'no-store' }]);
    assert.equal(lookups.length, 1, 'do not retry non-network business discovery');
    assert.equal(lookups[0].productizedAdmin, true);
  } finally { dom.window.close(); }
});

test('AC-CONFIG-002: unrelated public config transport errors stay fail-closed', async () => {
  const dom = new JSDOM('<!doctype html>', { url: 'https://example.test/admin/', runScripts: 'outside-only' });
  const w = dom.window;
  let calls = 0;
  w.fetch = async () => { calls++; throw new TypeError('fetch failed'); };
  try {
    w.eval(fs.readFileSync(path.join(root, 'member-system.js'), 'utf8'));
    await assert.rejects(w.MemberSystem.loadConfig(), (error) =>
      error.code === 'CONFIG_ERROR' && /無法讀取公開設定/.test(error.message)
    );
    assert.equal(calls, 2);
  } finally { dom.window.close(); }
});

// Run in a separate process: an observer loop starves even in-process test timers.
if (!process.argv.includes('--fixture')) {
  for (const mode of ['early', 'late', 'forbidden', 'merchant-identity', 'stale-business', 'stale-background-business', 'grant-drafts']) {
    test(`admin startup and fixed-ticket observers settle (${mode})`, () => {
      const result = spawnSync(process.execPath, [__filename, '--fixture', mode], {
        encoding: 'utf8', timeout: 5000,
      });
      assert.equal(result.error, undefined, 'Admin event loop must not starve timers');
      assert.equal(result.status, 0, result.stderr || result.stdout);
    });
  }
} else {
  runFixture(process.argv.at(-1)).catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}

async function runFixture(mode) {
  const navigationAttempts = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', (error) => {
    // JSDOM cannot navigate; observe reload attempts at its browser boundary.
    if (/Not implemented: navigation/.test(error.message)) navigationAttempts.push(error.message);
    else throw error;
  });
  const dom = new JSDOM(fs.readFileSync(path.join(root, 'admin/index.html'), 'utf8'), {
    runScripts: 'outside-only', url: mode === 'merchant-identity' ? 'https://example.test/admin/?business=own-merchant' : mode.startsWith('stale-')
      ? 'https://example.test/admin/?business=missing-merchant&feature=membership' +
        (mode === 'stale-background-business' ? '&e2eBackgroundRunner=1&e2eRunId=BG-missing' : '')
      : 'https://example.test/MemberWebsocket-dev/admin/', virtualConsole,
  });
  const w = dom.window;
  const observers=[],Observer=w.MutationObserver;
  if(mode==='grant-drafts')w.MutationObserver=class extends Observer{constructor(callback){super(callback);observers.push(this);}};
  const el = (id) => w.document.getElementById(id);
  const tick = () => new Promise((resolve) => w.setTimeout(resolve, 20));
  const calls = [];
  const errors = [];
  let subscriptions = 0;
  let stoppedSubscriptions = 0;
  let adminRequests = 0, realtimeUpdate;
  let features={membership:true,points:true,events:true,calendar:true,booking:true};
  w.addEventListener('error', (event) => errors.push(event.message));
  w.Request = Request;
  w.fetch = async (url, init) => {
    calls.push({ url, init });
    return new Response(JSON.stringify({ ok: true, data: { templates: [] } }));
  };
  if (mode.startsWith('stale-')) w.BusinessContext = { slug: 'missing-merchant' };
  if (mode === 'merchant-identity') w.BusinessContext = { slug: 'own-merchant' };
  if (mode === 'stale-background-business') {
    w.opener = { closed: false, MemberAdminE2EControl: {
      provideBackgroundSession: (runId) => ({ runId, idToken: 'fixture-token',
        config: { supabaseUrl: 'https://fixture.supabase.co', business: 'missing-merchant' } }),
    } };
  }
  w.liff = { getIDToken: () => 'fixture-token' };
  w.MemberSystem = {
    bindDialogKeyboard() {},
    loadConfig: async () => {
      if (mode === 'stale-business') throw Object.assign(new Error('找不到商家入口。'), { code: 'BUSINESS_NOT_FOUND' });
      return { supabaseUrl: 'https://fixture.supabase.co', ...(mode==='merchant-identity'?{productizedAdmin:true,business:'own-merchant',adminLiffId:'2010791619-fixtureAdmin'}:{}) };
    },
    signIn: async () => 'fixture-token',
    request: async () => {
      adminRequests += 1;
      if (mode === 'stale-background-business') {
        throw Object.assign(new Error('找不到商家入口。'), { code: 'BUSINESS_NOT_FOUND' });
      }
      if (mode === 'forbidden') throw Object.assign(new Error('Access denied'), { code: 'ADMIN_FORBIDDEN' });
      if (mode === 'merchant-identity') throw Object.assign(new Error('你沒有此商家的管理權限。'), { code:'BUSINESS_ADMIN_REQUIRED',status:403 });
      return {
        profile: { displayName: 'Fixture Admin' }, role: 'Admin',
        ...(mode==='grant-drafts'?{features,business:{name:'Fixture',slug:'fixture'}}:{}),
        memberPage: { page: 1, pageSize: 100, total: 0, totalPages: 1 },
        members: [], tierSettings: [], cards: [], tickets: [], eventTickets: [],
        calendarItems: [], messagePresets: [], stats: {},
      };
    },
    subscribeRealtime(config,client,callback) { realtimeUpdate=callback; subscriptions += 1; return () => { stoppedSubscriptions += 1; }; },
  };
  const load = (name) => w.eval(fs.readFileSync(path.join(root, 'admin', name), 'utf8'));
  try {
    load('admin-session.js');
    load('coupon-location-editor.js');
    // This lane isolates bootstrap/editor preservation. The full workspace and
    // grant observers run in feature_dependencies.cjs and real Chromium; do not
    // mount their unrelated LINE/DOM rebuilds inside the startup watchdog.
    load('app.js');
    if (mode === 'late') await tick();
    load('fixed-ticket-admin-integration.js');
    load('fixed-ticket-calendar-option.js');
    load('fixed-ticket-admin.js');
    await tick();
    await tick();

    assert.deepEqual(errors, []);
    if (mode === 'stale-background-business') {
      assert.equal(navigationAttempts.length, 0, 'background failure must retain its merchant scope');
      assert.equal(adminRequests, 1, 'do not retry bootstrap against an unscoped data plane');
      assert.equal(subscriptions, 0);
      assert.equal(w.document.documentElement.dataset.memberAdminReady, undefined);
      assert.equal(el('adminView').classList.contains('hidden'), true);
      assert.equal(el('errorView').classList.contains('hidden'), false);
      assert.match(el('errorMessage').textContent, /找不到商家入口/);
      return;
    }
    if (mode === 'stale-business') {
      assert.equal(navigationAttempts.length, 1, 'missing business navigates once to clean admin entry');
      assert.equal(adminRequests, 0, 'missing business must not access the shared admin data plane');
      assert.equal(subscriptions, 0);
      assert.equal(el('adminView').classList.contains('hidden'), true);
      assert.equal(el('errorView').classList.contains('hidden'), true);
      return;
    }
    assert.equal(el('loadingView').classList.contains('hidden'), true);
    assert.equal(el('app').getAttribute('aria-busy'), 'false');
    if (mode === 'merchant-identity') {
      assert.equal(subscriptions,0);assert.equal(w.document.documentElement.dataset.memberAdminReady,undefined);
      assert.equal(el('adminView').classList.contains('hidden'),true);
      const recovery=el('errorView').querySelector('[data-admin-login-recovery]');
      assert.ok(recovery,'identity mismatch must expose the original login recovery entry');
      assert.equal(recovery.getAttribute('href'),'/admin/?business=own-merchant&legacyAdminLogin=1');
      const operatorRequest=el('errorView').querySelector('[data-admin-operator-request]');
      assert.ok(operatorRequest,'identity mismatch must offer a safe operator application');
      assert.equal(operatorRequest.getAttribute('href'),
        '/admin/merchant-admin-request.html?business=own-merchant&liffId=2010791619-fixtureAdmin');
      assert.equal(el('errorView').querySelector('[data-admin-settings-recovery]'),null,
        'merchant operators cannot edit root-owned LIFF/notification configuration');
      return;
    }
    if (mode === 'forbidden') {
      assert.equal(el('adminView').classList.contains('hidden'), true);
      assert.equal(el('errorView').classList.contains('hidden'), false);
      assert.equal(el('errorTitle').textContent, '沒有管理端權限');
      assert.equal(subscriptions, 0);
      return;
    }
    assert.equal(el('adminView').classList.contains('hidden'), false);
    assert.equal(el('errorView').classList.contains('hidden'), true);
    assert.equal(subscriptions, 1);
    if(mode==='grant-drafts'){
      for(const [tab,button,input,modal]of [['cards','newCardButton','cardTitle','cardEditorModal'],['cards','newTicketButton','ticketTitle','ticketEditorModal'],['events','newEventTicketButton','eventTicketTitle','eventTicketEditorModal'],['calendar','newCalendarItemButton','calendarItemTitle','calendarEditorModal']]){
        features={membership:true,points:true,events:true,calendar:true,booking:true};
        await realtimeUpdate({eventTypes:[],reasons:['revision-changed']});
        el(tab+'Tab').click();el(button).click();el(input).value='未儲存草稿 '+input;
        features={...features,booking:false};await realtimeUpdate({eventTypes:[],reasons:['revision-changed']});
        assert.equal(el(input).value,'未儲存草稿 '+input,'unrelated grant refresh must preserve '+input);
        assert.equal(el(modal).classList.contains('hidden'),false);
        el(modal).querySelector('.close-button').click();
      }
      await tick();await tick();assert.deepEqual(errors,[]);return;
    }
    el('eventsTab').click();
    el('newEventTicketButton').click();
    await tick();
    assert.equal(el('eventTicketEditorModal').classList.contains('hidden'), false);

    const help = el('eventTicketAllowedTiers').querySelector('p');
    const originalHelp = help.textContent;
    el('eventTicketType').value = 'fixed';
    el('eventTicketType').dispatchEvent(new w.Event('change', { bubbles: true }));
    await tick();
    assert.match(help.textContent, /符合所選會員等級才會自動取得並可使用/);
    assert.match(help.textContent, /日曆呈現依「會員階級顯示規則」/);
    assert.match(help.textContent, /鎖定預覽不可領取或使用/);
    assert.equal(w.document.querySelectorAll('#fixedTicketCalendarEnabled').length, 1);

    // Unrelated form mutations must settle without rewriting unchanged help.
    let helpChanges = 0;
    const observer = new w.MutationObserver((records) => { helpChanges += records.length; });
    observer.observe(help, { childList: true, subtree: true });
    el('eventTicketFormMessage').textContent = 'Fixture update';
    await tick();
    assert.equal(helpChanges, 0);
    observer.disconnect();

    const endpoint = 'https://fixture.supabase.co/functions/v1/fixed-ticket-automation';
    for (const enabled of [true, false]) {
      el('fixedTicketCalendarEnabled').checked = enabled;
      el('fixedTicketCalendarEnabled').dispatchEvent(new w.Event('change'));
      await tick();
      await w.fetch(endpoint, {
        method: 'POST', body: JSON.stringify({ action: 'admin.fixed-tickets.save',
          idToken: 'fixture-token', expectedUpdatedAt: 'fixture-version', template: { title: 'Fixture' } }),
      });
      const sent = JSON.parse(calls.at(-1).init.body);
      assert.equal(sent.template.calendarEnabled, enabled);
      assert.equal(sent.template.title, 'Fixture');
      assert.equal(sent.idToken, 'fixture-token');
      assert.equal(sent.expectedUpdatedAt, 'fixture-version');
    }
    const otherInit = { method: 'POST', body: 'unchanged' };
    await w.fetch('https://example.test/other', otherInit);
    assert.equal(calls.at(-1).init, otherInit);

    el('eventTicketType').value = 'coupon';
    el('eventTicketType').dispatchEvent(new w.Event('change', { bubbles: true }));
    await tick();
    assert.equal(help.textContent, originalHelp);

    // System-managed birthday calendar entries must remain protected.
    el('calendarItemStatus').value = 'targeted';
    el('calendarItemEditorStatus').textContent = '壽星限定';
    await tick();
    assert.equal(el('saveCalendarItemButton').disabled, true);
    assert.equal(el('deleteCalendarItemButton').disabled, true);
    const submit = new w.Event('submit', { bubbles: true, cancelable: true });
    el('calendarItemForm').dispatchEvent(submit);
    assert.equal(submit.defaultPrevented, true);
    el('calendarItemStatus').value = 'active';
    el('calendarItemId').value = 'fixture-calendar-id';
    el('calendarItemEditorStatus').textContent = '啟用中';
    await tick();
    assert.equal(el('saveCalendarItemButton').disabled, false);
    assert.equal(el('deleteCalendarItemButton').disabled, false);
    assert.deepEqual(errors, []);

    w.dispatchEvent(new w.PageTransitionEvent('pageshow', { persisted: false }));
    assert.equal(navigationAttempts.length, 0);
    w.dispatchEvent(new w.PageTransitionEvent('pagehide', { persisted: true }));
    assert.equal(el('adminView').classList.contains('hidden'), true);
    assert.equal(el('eventTicketEditorModal').classList.contains('hidden'), true);
    assert.equal(stoppedSubscriptions, 1);
    const requestsBeforeResume = adminRequests;
    w.dispatchEvent(new w.PageTransitionEvent('pageshow', { persisted: true }));
    await tick();
    await tick();
    assert.equal(navigationAttempts.length, 0, 'Back/Forward cache restore must not hard reload');
    assert.ok(adminRequests > requestsBeforeResume, 'Back/Forward cache restore must revalidate through the server');
    assert.equal(el('adminView').classList.contains('hidden'), false);
    assert.equal(el('errorView').classList.contains('hidden'), true);
    assert.equal(subscriptions, 2, 'Realtime must be re-established only after BFCache revalidation');
  } finally {
    observers.forEach(observer=>observer.disconnect());
    w.close();
  }
}

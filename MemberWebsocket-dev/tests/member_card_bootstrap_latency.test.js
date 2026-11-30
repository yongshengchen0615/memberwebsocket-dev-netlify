'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const memberApp = fs.readFileSync(path.join(__dirname, '../member/app.js'), 'utf8');

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function setup({ profileRequest, lineProfileRequest }) {
  const elements = new Map();
  let onReady;
  let configLoads = 0;
  let logins = 0;
  let bootstraps = 0;
  let reloads = 0;
  let lineProfileCalls = 0;
  const classList = () => {
    const values = new Set(['hidden']);
    return {
      add: (...items) => items.forEach(item => values.add(item)),
      remove: (...items) => items.forEach(item => values.delete(item)),
      contains: item => values.has(item),
      toggle(item, force) {
        const enabled = force === undefined ? !values.has(item) : Boolean(force);
        if (enabled) values.add(item);
        else values.delete(item);
        return enabled;
      },
    };
  };
  function element(id) {
    if (!elements.has(id)) {
      const handlers = new Map();
      elements.set(id, {
        classList: classList(), style: {}, dataset: {}, value: '', textContent: '',
        checked: false, hidden: false, disabled: false, parentElement: { classList: classList() },
        addEventListener: (event, handler) => handlers.set(event, handler),
        fire: event => handlers.get(event)?.({ target: elements.get(id) }),
        replaceChildren() {}, setAttribute() {}, focus() {}, append() {}, prepend() {},
      });
    }
    return elements.get(id);
  }
  const config = { business: '', grantedFeatures: { membership: true } };
  const window = {
    addEventListener(event, handler) { if (event === 'DOMContentLoaded') onReady = handler; },
    setInterval() { return 1; }, clearInterval() {},
    location: { reload() { reloads += 1; } },
    dispatchEvent() {},
    MemberSystem: {
      bindDialogKeyboard() {},
      async loadConfig() { configLoads += 1; return config; },
      async signIn() { logins += 1; return 'synthetic-id-token'; },
      request(_config, _surface, _token, action) {
        if (action === 'user.member.bootstrap') {
          bootstraps += 1;
          return profileRequest(bootstraps);
        }
        return Promise.resolve({ recorded: true });
      },
      subscribeRealtime() {}, formatDate() { return '2026-01-01'; }, initials() { return '測'; },
    },
    MembershipProgress: { render() {} },
    liff: {
      getDecodedIDToken: () => ({ name: '預設暱稱', picture: '' }),
      getProfile: (...args) => { lineProfileCalls += 1; return lineProfileRequest(...args); },
    },
  };
  const document = {
    getElementById: element, addEventListener() {}, querySelector() { return null; },
    visibilityState: 'visible',
  };
  const context = vm.createContext({
    window, document, URL, Date, CustomEvent, console,
    Option: class { constructor(label, value) { this.label = label; this.value = value; } },
    Image: class {},
  });
  vm.runInContext(memberApp, context, { filename: 'member/app.js' });
  assert.equal(typeof onReady, 'function');
  onReady();
  return {
    element, get counts() { return { configLoads, logins, bootstraps, reloads }; },
    get lineProfileCalls() { return lineProfileCalls; },
  };
}

async function settle() {
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
}

const member = {
  displayName: '後端會員', profileComplete: true, membershipRequired: false,
  status: 'active', tierStyleKey: 'forest', tier: '銅級會員',
};

test('AC-001: slow LINE getProfile must not block successful member bootstrap', async () => {
  const line = deferred();
  const app = setup({
    profileRequest: () => Promise.resolve({ profile: member, terms: { title: '會員條款', version: '1' } }),
    lineProfileRequest: () => line.promise,
  });
  await settle();
  assert.equal(app.counts.bootstraps, 1);
  assert.equal(app.element('memberView').classList.contains('hidden'), false,
    'member card should render without waiting for optional LINE profile');
  assert.equal(app.element('errorView').classList.contains('hidden'), true);
});

test('AC-002: a read timeout retries bootstrap in place without restarting LINE login', async () => {
  const line = deferred();
  const timeout = Object.assign(new Error('資料服務回應時間較長'), { code: 'SERVICE_TIMEOUT' });
  const app = setup({
    profileRequest: call => call === 1
      ? Promise.reject(timeout)
      : Promise.resolve({ profile: member, terms: { title: '會員條款', version: '1' } }),
    lineProfileRequest: () => line.promise,
  });
  await settle();
  assert.equal(app.element('errorView').classList.contains('hidden'), false);
  app.element('retryButton').fire('click');
  await settle();
  assert.equal(app.element('memberView').classList.contains('hidden'), false);
  assert.deepEqual(app.counts, { configLoads: 1, logins: 1, bootstraps: 2, reloads: 0 });
});

test('AC-003: bootstrap fetches tier progress and consent concurrently after identity validation', async () => {
  const { stripTypeScriptTypes } = require('node:module');
  const source = fs.readFileSync(
    path.join(__dirname, '../supabase/functions/member-profile-api/index.ts'), 'utf8'
  ).replace(/^import .*\n/gm, '');
  const profileGate = deferred();
  const termsGate = deferred();
  const events = [];
  let endpoint;
  const context = vm.createContext({
    events, profileGate: profileGate.promise, termsGate: termsGate.promise,
    businessEnv: () => '', businessContext: () => null,
    serveBusiness: (_name, handler) => { endpoint = handler; },
    createClient: () => ({}), readJsonObject: request => request.json(),
    resolveUserTestIdentity: async () => null,
    TestModeAuthError: class extends Error {},
    verifyLineIdTokenContract: async () => ({ lineUserId: 'synthetic-user', displayName: '會員' }),
    memberOaGuidance: () => ({ required: false }),
    InvitationError: class extends Error {}, crypto: require('node:crypto').webcrypto,
    TextEncoder, Date, Request, Response, Headers, URL, URLSearchParams, AbortSignal, console,
  });
  vm.runInContext(stripTypeScriptTypes(source), context);
  vm.runInContext(`
    dbClient = () => ({});
    consumeRateLimit = async () => {};
    verifyLineIdToken = async () => ({ lineUserId: 'synthetic-user', displayName: '會員' });
    ensureMember = async () => ({ id: 'synthetic-member', status: 'active', membership_status: 'active' });
    profileFor = async () => {
      events.push('profile-started');
      await profileGate;
      return { displayName: '會員', profileComplete: true };
    };
    termsForMember = async () => {
      events.push('terms-started');
      await termsGate;
      return { terms: { id: 'terms-1' }, consentRequired: false };
    };
  `, context);
  const responsePromise = endpoint(new Request('https://example.invalid', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'user.member.bootstrap', clientType: 'member', idToken: 'synthetic-token' }),
  }));
  await settle();
  assert.deepEqual(events, ['profile-started', 'terms-started'],
    'both independent reads should begin before either resolves');
  profileGate.resolve();
  termsGate.resolve();
  const response = await responsePromise;
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.ok, true);
  assert.equal(payload.data.profile.displayName, '會員');
  assert.equal(payload.data.terms.id, 'terms-1');
});

test('AC-004: revoked authentication never reuses the token on a retry click', async () => {
  const line = deferred();
  const revoked = Object.assign(new Error('登入工作階段已撤銷'), { code: 'SESSION_REVOKED' });
  const app = setup({
    profileRequest: () => Promise.reject(revoked),
    lineProfileRequest: () => line.promise,
  });
  await settle();
  assert.equal(app.element('errorView').classList.contains('hidden'), false);
  app.element('retryButton').fire('click');
  await settle();
  assert.deepEqual(app.counts, { configLoads: 1, logins: 1, bootstraps: 1, reloads: 1 });
});

test('AC-005: malformed configuration failure retries with a fresh page, not stale in-memory config', async () => {
  const line = deferred();
  const invalid = Object.assign(new Error('設定錯誤'), { code: 'CONFIG_ERROR' });
  const app = setup({
    profileRequest: () => Promise.reject(invalid),
    lineProfileRequest: () => line.promise,
  });
  await settle();
  app.element('retryButton').fire('click');
  await settle();
  assert.deepEqual(app.counts, { configLoads: 1, logins: 1, bootstraps: 1, reloads: 1 });
});

test('AC-006: retrying a slow bootstrap does not duplicate an already pending LINE profile request', async () => {
  const line = deferred();
  const timeout = Object.assign(new Error('資料服務逾時'), { code: 'SERVICE_TIMEOUT' });
  const app = setup({
    profileRequest: call => call === 1 ? Promise.reject(timeout) : Promise.resolve({ profile: member, terms: { title: '條款', version: '1' } }),
    lineProfileRequest: () => line.promise,
  });
  await settle();
  assert.equal(app.lineProfileCalls, 1);
  app.element('retryButton').fire('click');
  await settle();
  assert.equal(app.lineProfileCalls, 1, 'pending optional LINE profile must be shared during in-place retries');
  assert.equal(app.element('memberView').classList.contains('hidden'), false);
});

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
      getProfile: lineProfileRequest,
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

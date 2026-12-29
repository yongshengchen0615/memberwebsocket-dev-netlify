const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');

const source = readFileSync(join(__dirname, '../member/profile-birthday-edit.js'), 'utf8')
  + readFileSync(join(__dirname, '../member/app.js'), 'utf8');
const turns = () => new Promise(resolve => setImmediate(resolve));

function start({ profile, consentRequired = false, failure, decoded = { name: '初始名稱', picture: 'https://example.test/old.png' } } = {}) {
  let resolveLine, rejectLine;
  const optional = new Promise((resolve, reject) => { resolveLine = resolve; rejectLine = reject; });
  const elements = new Map(), requests = [], images = [];
  const element = id => {
    if (!elements.has(id)) {
      const classes = new Set(['hidden']);
      const classList = {
        add: key => classes.add(key), remove: key => classes.delete(key), contains: key => classes.has(key),
        toggle: (key, on) => on ? classes.add(key) : classes.delete(key),
      };
      elements.set(id, { style: {}, dataset: {}, classList, parentElement: { classList }, setAttribute() {} });
    }
    return elements.get(id);
  };
  const window = {
    addEventListener() {}, dispatchEvent() {}, setInterval: () => 1, clearInterval() {},
    liff: { getDecodedIDToken: () => decoded, getProfile: () => optional },
    MembershipProgress: { render() {} },
    MemberSystem: {
      loadConfig: async () => ({}), signIn: async () => 'fixture-token', subscribeRealtime() {},
      initials: name => name.slice(0, 1), formatDate: () => '2026-12-03',
      async request(config, surface, token, action) {
        requests.push(action);
        if (action === 'user.member.bootstrap' && failure) throw failure;
        return { profile: profile ?? { profileComplete: true }, consentRequired };
      },
    },
  };
  const document = { getElementById: element, querySelector: () => null };
  class Image { constructor() { images.push(this); } }
  vm.runInNewContext(source.replace(/\}\)\(\);\s*$/, 'window.start = () => { return boot(); }; })();')
    .replace('const els = {};', 'const els = new Proxy({}, {get: (_, key) => document.getElementById(key)});'),
  { window, document, Image, URL, CustomEvent: class {} });
  const done = window.start();
  const visible = id => !element(id).classList.contains('hidden');
  return { done, visible, element, requests, images, resolveLine, rejectLine };
}

test('shows the authorized member card before the separate LINE profile request finishes', async () => {
  const result = start({ profile: { profileComplete: true, displayName: '會員姓名' } });
  await turns();
  assert.equal(result.visible('memberView'), true);
  assert.equal(result.element('displayName').textContent, '會員姓名');
  assert.deepEqual(result.requests, ['user.member.bootstrap', 'user.member.card.open']);
  assert.equal(result.images[0].src, 'https://example.test/old.png');
  result.resolveLine({ displayName: 'LINE 新名稱', pictureUrl: 'https://example.test/new.png' });
  await result.done;
  await turns();
  assert.equal(result.element('displayName').textContent, '會員姓名');
  assert.equal(result.images[1].src, 'https://example.test/new.png');
  result.images[1].onload();
  result.images[0].onload();
  assert.match(result.element('memberInitial').style.backgroundImage, /new\.png/);
  assert.deepEqual(result.requests, ['user.member.bootstrap', 'user.member.card.open']);
});

test('required profile and terms screens do not wait for LINE enrichment', async () => {
  for (const [options, view] of [
    [{ profile: { profileComplete: false } }, 'profileSetupView'],
    [{ consentRequired: true }, 'termsRenewView'],
  ]) {
    const result = start(options);
    await turns();
    assert.equal(result.visible(view), true);
    assert.equal(result.visible('memberView'), false);
    assert.deepEqual(result.requests, ['user.member.bootstrap']);
    result.resolveLine(null);
    await result.done;
    assert.equal(result.visible(view), true);
  }
});

test('LINE enrichment failure leaves the card usable; member bootstrap failure still blocks access', async () => {
  const result = start();
  await turns();
  assert.equal(result.visible('memberView'), true);
  result.rejectLine(new Error('LINE offline'));
  await result.done;
  await turns();
  assert.equal(result.element('displayName').textContent, '初始名稱');
  const denied = start({ failure: new Error('會員資料無法讀取') });
  await denied.done;
  assert.equal(denied.visible('errorView'), true);
  assert.equal(denied.visible('memberView'), false);
  assert.deepEqual(denied.requests, ['user.member.bootstrap']);
});

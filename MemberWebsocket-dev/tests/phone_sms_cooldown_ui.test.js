const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const code = fs.readFileSync(path.join(__dirname, '../member/member-phone.js'), 'utf8');
const signup = fs.readFileSync(path.join(__dirname, '../member/app.js'), 'utf8');
const edit = fs.readFileSync(path.join(__dirname, '../member/profile-extension.js'), 'utf8');

test('AC-SMS-006: 120s countdown disables the button and reaches 00:00 without extra requests', () => {
  let now = 100000;
  let nextTimer = 0;
  const timers = new Map();
  const listeners = {};
  const window = {
    setTimeout(callback, delay) {
      const id = ++nextTimer;
      timers.set(id, { callback, delay });
      return id;
    },
    clearTimeout(id) { timers.delete(id); },
    addEventListener(type, callback) { listeners[type] = callback; },
  };
  vm.runInNewContext(code, { window, Date: { now: () => now } });
  const helper = window.MemberPhone;
  const button = { disabled: false, textContent: '' };
  helper.rememberSmsCooldown(120);
  helper.renderSmsCooldownButton(button, '發送簡訊驗證碼');
  assert.equal(button.disabled, true);
  assert.equal(button.textContent, '重新發送（02:00）');
  assert.equal(helper.smsCooldownRemaining(), 120);
  assert.equal(timers.size, 1);

  now += 60_000;
  const first = timers.values().next().value;
  first.callback();
  assert.equal(button.textContent, '重新發送（01:00）');
  assert.equal(button.disabled, true);
  assert.equal(timers.size, 1, 'one timer per button, not one timer per resend');

  now += 60_000;
  timers.values().next().value.callback();
  assert.equal(button.disabled, false);
  assert.equal(button.textContent, '發送簡訊驗證碼');
  assert.equal(timers.size, 0);
  listeners.pagehide();
});

test('AC-SMS-007: repeated server cooldown values never shorten the active deadline', () => {
  let now = 0;
  const window = {
    setTimeout: () => 1, clearTimeout: () => {},
    addEventListener() {},
  };
  vm.runInNewContext(code, { window, Date: { now: () => now } });
  window.MemberPhone.rememberSmsCooldown(240);
  now += 1000;
  window.MemberPhone.rememberSmsCooldown(120);
  assert.equal(window.MemberPhone.smsCooldownRemaining(), 239);
  window.MemberPhone.rememberSmsCooldown(999999);
  assert.equal(window.MemberPhone.smsCooldownRemaining(), 239, 'reject untrusted large duration');
});

test('AC-SMS-008: join and change-phone flows both consume 429 retryAfterSeconds', () => {
  assert.match(signup, /rememberSmsCooldown\?\.\(result\.retryAfterSeconds\)/);
  assert.match(signup, /rememberSmsCooldown\?\.\(error\?\.details\?\.retryAfterSeconds\)/);
  assert.match(edit, /rememberSmsCooldown\?\.\(result\.retryAfterSeconds\)/);
  assert.match(edit, /rememberSmsCooldown\?\.\(error\?\.details\?\.retryAfterSeconds\)/);
  assert.match(signup, /smsCooldownRemaining\?\.\(\) > 0/);
  assert.match(edit, /smsCooldownRemaining\?\.\(\) > 0/);
});
